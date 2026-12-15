#!/usr/bin/env python3
"""One-shot PPTX finalize & QA pipeline.

Runs every required finalization and QA step in strict order, stopping immediately on the first
failure and naming the failing step clearly:
  1. apply_theme (when --theme is passed)
  2. embed_chart_fallbacks (300 DPI chart rasterization for universal preview compatibility)
  3. validate (OOXML schema, relationships, palette, and chart compliance)
  4. soffice PDF conversion
  5. pdftoppm 150+ DPI per-slide JPEG rendering
  6. thumbnail whole-deck color overview grid
  7. slide_text content extraction

Prints all generated slide image paths and overview image paths at the end so the caller can
inspect every slide in parallel with read_file.

Usage:
    python scripts/finalize.py deck.pptx [--theme theme.json] [--out-dir DIR]
                               [--original template.pptx] [--keep-native-charts]
                               [--skip-palette-check] [--dpi 150] [--cols 3]
"""

from __future__ import annotations

import argparse
import re
import subprocess
import sys
from pathlib import Path

SCRIPT_DIR = Path(__file__).resolve().parent
OFFICE_DIR = SCRIPT_DIR / "office"
MAX_INLINE_TEXT_CHARS = 8000


def _natural_key(path: Path) -> list[int | str]:
    return [int(tok) if tok.isdigit() else tok.lower() for tok in re.split(r"(\d+)", path.name)]


def _run_step(step_num: int, step_name: str, cmd: list[str], *, cwd: Path | None = None, timeout: int = 120) -> str:
    try:
        proc = subprocess.run(
            cmd,
            cwd=str(cwd) if cwd else None,
            capture_output=True,
            text=True,
            timeout=timeout,
        )
    except subprocess.TimeoutExpired:
        print(f"[finalize] FAILED at step {step_num} ({step_name}): timed out after {timeout}s", file=sys.stderr)
        sys.exit(1)
    except OSError as exc:
        print(f"[finalize] FAILED at step {step_num} ({step_name}): {exc}", file=sys.stderr)
        sys.exit(1)

    if proc.returncode != 0:
        detail = "\n".join(part for part in (proc.stdout.strip(), proc.stderr.strip()) if part)
        print(f"[finalize] FAILED at step {step_num} ({step_name}) (exit {proc.returncode}):", file=sys.stderr)
        if detail:
            print(detail[-3000:], file=sys.stderr)
        sys.exit(proc.returncode or 1)
    return proc.stdout


def main() -> None:
    parser = argparse.ArgumentParser(description="Run full PPTX finalize + 150 DPI visual/content QA pipeline.")
    parser.add_argument("deck", help="Path to .pptx file")
    parser.add_argument("--theme", help="Optional theme.json to apply via apply_theme.js before chart rasterization")
    parser.add_argument("--out-dir", help="Output directory for PDF, 150 DPI slide images, overview grid, and slide_text.md")
    parser.add_argument("--original", help="Optional original template .pptx passed to validate.py --original")
    parser.add_argument("--keep-native-charts", action="store_true", help="Keep native PowerPoint charts (opt-in only)")
    parser.add_argument("--skip-palette-check", action="store_true", help="Skip chart palette check (e.g. template-derived decks)")
    parser.add_argument("--dpi", type=int, default=150, help="Per-slide visual QA DPI (minimum 150, default 150)")
    parser.add_argument("--cols", type=int, default=3, help="Thumbnail overview grid columns (default 3)")
    args = parser.parse_args()

    if args.dpi < 150:
        print("[finalize] FAILED at step 0 (args): --dpi must be >= 150 for mandatory full-resolution slide QA", file=sys.stderr)
        sys.exit(2)

    deck_path = Path(args.deck).resolve()
    if not deck_path.is_file():
        print(f"[finalize] FAILED at step 0 (args): deck not found: {deck_path}", file=sys.stderr)
        sys.exit(2)

    out_dir = (Path(args.out_dir) if args.out_dir else (deck_path.parent / f".qa-{deck_path.stem}")).resolve()
    out_dir.mkdir(parents=True, exist_ok=True)
    py = sys.executable

    completed_steps: list[str] = []

    # Step 1: apply_theme (when --theme is provided)
    if args.theme:
        theme_path = Path(args.theme).resolve()
        if not theme_path.is_file():
            print(f"[finalize] FAILED at step 1 (apply_theme): theme file not found: {theme_path}", file=sys.stderr)
            sys.exit(2)
        _run_step(1, "apply_theme", ["node", str(SCRIPT_DIR / "apply_theme.js"), str(deck_path), str(theme_path)])
        completed_steps.append("apply_theme")

    # Step 2: embed_chart_fallbacks (300 DPI chart rasterization for new decks).
    # When editing an existing/template deck (--original), do NOT touch existing editable <c:chart>
    # elements or rewrite the deck in place.
    if not args.original:
        chart_cmd = [py, str(SCRIPT_DIR / "embed_chart_fallbacks.py"), str(deck_path)]
        if args.keep_native_charts:
            chart_cmd.extend(["--keep-native-charts", "--refresh"])
        if args.skip_palette_check:
            chart_cmd.append("--skip-palette-check")
        _run_step(2, "embed_chart_fallbacks", chart_cmd, timeout=180)
        completed_steps.append("embed_chart_fallbacks")

    # Step 3: validate
    val_cmd = [py, str(OFFICE_DIR / "validate.py"), str(deck_path)]
    if args.original:
        val_cmd.extend(["--original", str(Path(args.original).resolve())])
    if args.keep_native_charts:
        val_cmd.append("--allow-native-charts")
    _run_step(3, "validate", val_cmd, timeout=120)
    completed_steps.append("validate")

    # Step 4: convert to PDF via sandbox-safe soffice.py
    pdf_path = out_dir / f"{deck_path.stem}.pdf"
    if pdf_path.exists():
        pdf_path.unlink()
    _run_step(
        4,
        "convert_pdf",
        [py, str(OFFICE_DIR / "soffice.py"), "--headless", "--convert-to", "pdf", "--outdir", str(out_dir), str(deck_path)],
        timeout=120,
    )
    if not pdf_path.is_file():
        print(f"[finalize] FAILED at step 4 (convert_pdf): expected PDF not created at {pdf_path}", file=sys.stderr)
        sys.exit(1)
    completed_steps.append("convert_pdf")

    # Step 5: render 150+ DPI per-slide JPEGs
    for stale in out_dir.glob("slide-*.jpg"):
        stale.unlink()
    _run_step(
        5,
        "render_slides",
        ["pdftoppm", "-jpeg", "-r", str(args.dpi), str(pdf_path), str(out_dir / "slide")],
        timeout=120,
    )
    slide_images = sorted(out_dir.glob("slide-*.jpg"), key=_natural_key)
    if not slide_images:
        print(f"[finalize] FAILED at step 5 (render_slides): no slide-*.jpg created in {out_dir}", file=sys.stderr)
        sys.exit(1)
    completed_steps.append("render_slides")

    # Step 6: whole-deck color overview thumbnail grid
    for stale in out_dir.glob("qa-overview*.jpg"):
        stale.unlink()
    _run_step(
        6,
        "thumbnail",
        [py, str(SCRIPT_DIR / "thumbnail.py"), str(deck_path), str(out_dir / "qa-overview"), "--cols", str(args.cols)],
        timeout=120,
    )
    overview_images = sorted(out_dir.glob("qa-overview*.jpg"), key=_natural_key)
    if not overview_images:
        print(f"[finalize] FAILED at step 6 (thumbnail): no qa-overview*.jpg created in {out_dir}", file=sys.stderr)
        sys.exit(1)
    completed_steps.append("thumbnail")

    # Step 7: extract slide text
    slide_text = _run_step(7, "slide_text", [py, str(SCRIPT_DIR / "slide_text.py"), str(deck_path)], timeout=60)
    text_path = out_dir / "slide_text.md"
    text_path.write_text(slide_text, encoding="utf-8")
    completed_steps.append("slide_text")

    print(f"[finalize] PASSED ({' -> '.join(completed_steps)}) | slides={len(slide_images)} | dpi={args.dpi}")
    print(f"\n## Slide images ({len(slide_images)} files at {args.dpi} DPI — read all in parallel with read_file)")
    for img in slide_images:
        print(str(img))
    print(f"\n## Whole-deck color overview ({len(overview_images)} files — read with read_file)")
    for img in overview_images:
        print(str(img))
    print(f"\n## Extracted slide text ({text_path})")
    if len(slide_text) <= MAX_INLINE_TEXT_CHARS:
        print(slide_text.rstrip())
    else:
        print(slide_text[:MAX_INLINE_TEXT_CHARS].rstrip())
        print(f"\n... [truncated at {MAX_INLINE_TEXT_CHARS} chars; full text saved to {text_path}]")


if __name__ == "__main__":
    main()
