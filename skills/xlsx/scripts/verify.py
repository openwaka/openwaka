#!/usr/bin/env python3
"""One-shot Excel workbook verification: recalc, error inventory, key-value sheet preview, and page screenshots.

Uses recalc.py internally so formula evaluation and zero-error rules stay identical to recalc.py.
Exits non-zero if recalculation fails or if any formula errors are found.

Usage:
    python scripts/verify.py output.xlsx [--out-dir DIR] [--dpi 150] [--timeout 30] [--no-render] [--json]
"""

from __future__ import annotations

import argparse
import json
import re
import subprocess
import sys
from pathlib import Path

SCRIPT_DIR = Path(__file__).resolve().parent
if str(SCRIPT_DIR) not in sys.path:
    sys.path.insert(0, str(SCRIPT_DIR))

import openpyxl  # noqa: E402
from office.soffice import run_soffice  # noqa: E402
from recalc import recalc  # noqa: E402

MAX_HEAD_ROWS = 12
MAX_TAIL_ROWS = 8
MAX_COLS_PREVIEW = 16
MAX_CELL_CHARS = 48
DEFAULT_MAX_PAGES = 12


def _count_pdf_pages(pdf_path: Path) -> int | None:
    try:
        proc = subprocess.run(
            ["pdfinfo", str(pdf_path)],
            capture_output=True,
            text=True,
            timeout=15,
        )
        if proc.returncode == 0:
            match = re.search(r"^Pages:\s*(\d+)", proc.stdout, re.MULTILINE)
            if match:
                return int(match.group(1))
    except (OSError, subprocess.SubprocessError):
        pass
    try:
        from pypdf import PdfReader

        return len(PdfReader(str(pdf_path)).pages)
    except Exception:
        return None


def _natural_key(path: Path) -> list[int | str]:
    return [int(tok) if tok.isdigit() else tok.lower() for tok in re.split(r"(\d+)", path.name)]


def _fmt_cell(value: object) -> str:
    if value is None:
        return ""
    if isinstance(value, bool):
        return "TRUE" if value else "FALSE"
    if isinstance(value, float):
        if value == int(value) and abs(value) < 1e12:
            text = str(int(value))
        else:
            text = f"{value:.6g}"
    else:
        text = " ".join(str(value).split())
    if len(text) > MAX_CELL_CHARS:
        return text[: MAX_CELL_CHARS - 1] + "…"
    return text


def _non_empty_rows(ws) -> list[tuple[int, list[tuple[str, str]]]]:
    rows: list[tuple[int, list[tuple[str, str]]]] = []
    max_col = min(ws.max_column or 0, MAX_COLS_PREVIEW)
    for r_idx, row in enumerate(ws.iter_rows(min_row=1, max_row=ws.max_row or 0, max_col=max_col, values_only=False), start=1):
        cells: list[tuple[str, str]] = []
        for cell in row:
            formatted = _fmt_cell(cell.value)
            if formatted != "":
                cells.append((cell.coordinate, formatted))
        if cells:
            rows.append((r_idx, cells))
    return rows


def inspect_workbook(xlsx_path: Path) -> list[dict]:
    wb_val = openpyxl.load_workbook(xlsx_path, data_only=True, read_only=False)
    wb_fml = openpyxl.load_workbook(xlsx_path, data_only=False, read_only=False)
    summaries: list[dict] = []
    try:
        for name in wb_val.sheetnames:
            ws_val = wb_val[name]
            ws_fml = wb_fml[name]
            formula_count = 0
            for row in ws_fml.iter_rows(values_only=True):
                for val in row:
                    if isinstance(val, str) and val.startswith("="):
                        formula_count += 1

            non_empty = _non_empty_rows(ws_val)
            if len(non_empty) <= MAX_HEAD_ROWS + MAX_TAIL_ROWS:
                shown = non_empty
                omitted = 0
            else:
                shown = non_empty[:MAX_HEAD_ROWS] + non_empty[-MAX_TAIL_ROWS:]
                omitted = len(non_empty) - len(shown)

            summaries.append({
                "name": name,
                "max_row": ws_val.max_row or 0,
                "max_column": ws_val.max_column or 0,
                "non_empty_rows": len(non_empty),
                "formula_count": formula_count,
                "chart_count": len(getattr(ws_fml, "_charts", [])),
                "freeze_panes": ws_val.freeze_panes,
                "omitted_middle_rows": omitted,
                "preview_rows": [
                    {"row": r_idx, "cells": [{coord: text} for coord, text in cells]}
                    for r_idx, cells in shown
                ],
            })
    finally:
        wb_val.close()
        wb_fml.close()
    return summaries


def render_pages(
    xlsx_path: Path,
    out_dir: Path,
    dpi: int,
    timeout: int,
    max_pages: int = DEFAULT_MAX_PAGES,
) -> tuple[Path, list[Path], int]:
    out_dir.mkdir(parents=True, exist_ok=True)
    stem = xlsx_path.stem
    pdf_path = out_dir / f"{stem}.pdf"
    if pdf_path.exists():
        pdf_path.unlink()
    for stale in out_dir.glob(f"{stem}-page-*.png"):
        stale.unlink()

    res = run_soffice(
        ["--headless", "--convert-to", "pdf", "--outdir", str(out_dir), str(xlsx_path)],
        capture_output=True,
        text=True,
        timeout=max(timeout, 60),
    )
    if res.returncode != 0 or not pdf_path.is_file():
        detail = (res.stderr or res.stdout or "").strip()[-800:]
        raise RuntimeError(f"LibreOffice PDF export failed (exit {res.returncode}): {detail}")

    total_pdf_pages = _count_pdf_pages(pdf_path)
    prefix = out_dir / f"{stem}-page"
    ppm_cmd = ["pdftoppm", "-png", "-r", str(dpi), "-f", "1", "-l", str(max_pages), str(pdf_path), str(prefix)]
    ppm = subprocess.run(
        ppm_cmd,
        capture_output=True,
        text=True,
        timeout=max(timeout, 60),
    )
    if ppm.returncode != 0:
        detail = (ppm.stderr or ppm.stdout or "").strip()[-800:]
        raise RuntimeError(f"pdftoppm failed (exit {ppm.returncode}): {detail}")

    images = sorted(out_dir.glob(f"{stem}-page-*.png"), key=_natural_key)
    return pdf_path, images, (total_pdf_pages if total_pdf_pages is not None else len(images))


def verify_workbook(
    xlsx_path: Path,
    *,
    out_dir: Path | None = None,
    dpi: int = 150,
    timeout: int = 30,
    max_pages: int = DEFAULT_MAX_PAGES,
    render: bool = True,
) -> dict:
    xlsx_path = xlsx_path.resolve()
    if not xlsx_path.is_file():
        return {"ok": False, "step": "input", "error": f"File not found: {xlsx_path}"}

    recalc_result = recalc(str(xlsx_path), timeout)
    if "error" in recalc_result:
        return {"ok": False, "step": "recalc", "recalc": recalc_result, "error": recalc_result["error"]}

    sheets = inspect_workbook(xlsx_path)
    status = recalc_result.get("status")
    total_errors = int(recalc_result.get("total_errors", 0) or 0)

    if status != "success" or total_errors > 0:
        return {
            "ok": False,
            "step": "recalc",
            "recalc": recalc_result,
            "sheets": sheets,
            "rendered_pages": [],
            "total_pdf_pages": 0,
            "omitted_pages": 0,
            "render_note": "Skipped page screenshots because formula errors were found; fix errors and rerun verify.py.",
        }

    rendered_pages: list[str] = []
    total_pdf_pages = 0
    omitted_pages = 0
    pdf_out: str | None = None
    if render:
        target_dir = (out_dir or (xlsx_path.parent / f".verify-{xlsx_path.stem}")).resolve()
        try:
            pdf_path, images, total_pdf_pages = render_pages(
                xlsx_path,
                target_dir,
                dpi=dpi,
                timeout=timeout,
                max_pages=max_pages,
            )
            pdf_out = str(pdf_path)
            rendered_pages = [str(p.resolve()) for p in images]
            omitted_pages = max(0, total_pdf_pages - len(rendered_pages))
        except Exception as exc:
            return {
                "ok": False,
                "step": "render",
                "recalc": recalc_result,
                "sheets": sheets,
                "error": str(exc),
                "rendered_pages": [],
                "total_pdf_pages": 0,
                "omitted_pages": 0,
            }

    return {
        "ok": True,
        "step": "complete",
        "file": str(xlsx_path),
        "recalc": recalc_result,
        "sheets": sheets,
        "pdf": pdf_out,
        "rendered_pages": rendered_pages,
        "total_pdf_pages": total_pdf_pages,
        "omitted_pages": omitted_pages,
    }


def _format_human(report: dict) -> str:
    lines: list[str] = []
    recalc_res = report.get("recalc") or {}
    if report.get("error") and "status" not in recalc_res:
        lines.append(f"[verify] FAILED at step {report.get('step')}: {report['error']}")
        return "\n".join(lines)

    status = recalc_res.get("status", "unknown")
    total_formulas = recalc_res.get("total_formulas", 0)
    total_errors = recalc_res.get("total_errors", 0)
    header = "PASSED" if report.get("ok") else f"FAILED at step {report.get('step')}"
    lines.append(f"[verify] {header} | status={status} | formulas={total_formulas} | errors={total_errors}")

    if total_errors > 0:
        lines.append("\n## Formula errors")
        lines.append(json.dumps(recalc_res.get("error_summary", {}), indent=2, ensure_ascii=False))
    if recalc_res.get("not_computed"):
        lines.append("\n## Not computed by LibreOffice")
        lines.append(json.dumps(recalc_res["not_computed"], indent=2, ensure_ascii=False))

    sheets = report.get("sheets") or []
    if sheets:
        lines.append(f"\n## Sheet preview ({len(sheets)} sheets)")
        for sh in sheets:
            meta = f"{sh['max_row']}x{sh['max_column']}, formulas={sh['formula_count']}, charts={sh['chart_count']}"
            if sh.get("freeze_panes"):
                meta += f", freeze={sh['freeze_panes']}"
            lines.append(f"\n### {sh['name']} ({meta})")
            preview = sh.get("preview_rows") or []
            omitted = sh.get("omitted_middle_rows", 0)
            split_idx = MAX_HEAD_ROWS if omitted > 0 else len(preview)
            for idx, row_obj in enumerate(preview):
                if omitted > 0 and idx == split_idx:
                    lines.append(f"  ... ({omitted} middle non-empty rows omitted) ...")
                pairs = " | ".join(
                    f"{k}={v}"
                    for cell_map in row_obj["cells"]
                    for k, v in cell_map.items()
                )
                lines.append(f"  R{row_obj['row']}: {pairs}")

    if report.get("render_note"):
        lines.append(f"\nNote: {report['render_note']}")
    if report.get("error"):
        lines.append(f"\nError: {report['error']}")

    pages = report.get("rendered_pages") or []
    omitted_pages = int(report.get("omitted_pages", 0) or 0)
    total_pdf_pages = int(report.get("total_pdf_pages", len(pages)) or len(pages))
    if pages:
        heading = f"\n## Rendered pages ({len(pages)} of {total_pdf_pages} PNGs — inspect in parallel with read_file)"
        lines.append(heading)
        if omitted_pages > 0:
            lines.append(f"Note: {omitted_pages} additional PDF page(s) omitted by --max-pages cap (formula recalculation and error checks still covered the entire workbook).")
        for page in pages:
            lines.append(page)

    return "\n".join(lines)


def main() -> None:
    parser = argparse.ArgumentParser(
        description="Recalculate formulas, inspect sheet values, and render page screenshots in one command."
    )
    parser.add_argument("workbook", help="Path to .xlsx / .xlsm workbook")
    parser.add_argument("--out-dir", help="Directory for rendered PDF and PNG screenshots")
    parser.add_argument("--dpi", type=int, default=150, help="PNG screenshot DPI (default: 150)")
    parser.add_argument("--timeout", type=int, default=30, help="Recalculation timeout in seconds (default: 30)")
    parser.add_argument("--max-pages", type=int, default=DEFAULT_MAX_PAGES, help=f"Maximum PDF pages to rasterize as PNGs (default: {DEFAULT_MAX_PAGES})")
    parser.add_argument("--no-render", action="store_true", help="Skip PDF/PNG page screenshot rendering")
    parser.add_argument("--json", action="store_true", help="Emit JSON instead of human-readable report")
    args = parser.parse_args()

    if args.dpi < 72:
        print("Error: --dpi must be >= 72", file=sys.stderr)
        sys.exit(2)
    if args.timeout <= 0:
        print("Error: --timeout must be positive", file=sys.stderr)
        sys.exit(2)
    if args.max_pages <= 0:
        print("Error: --max-pages must be positive", file=sys.stderr)
        sys.exit(2)

    report = verify_workbook(
        Path(args.workbook),
        out_dir=Path(args.out_dir) if args.out_dir else None,
        dpi=args.dpi,
        timeout=args.timeout,
        max_pages=args.max_pages,
        render=not args.no_render,
    )
    if args.json:
        print(json.dumps(report, indent=2, ensure_ascii=False))
    else:
        print(_format_human(report))
    sys.exit(0 if report.get("ok") else 1)


if __name__ == "__main__":
    main()
