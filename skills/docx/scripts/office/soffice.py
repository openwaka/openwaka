"""Setall adaptation: run headless LibreOffice with an isolated profile and stripped external links."""

from __future__ import annotations

import contextlib
import html
import os
import re
import shutil
import subprocess
import sys
import tempfile
import urllib.parse
import zipfile
from collections.abc import Iterable
from pathlib import Path


def get_soffice_env() -> dict:
    env = os.environ.copy()
    env["SAL_USE_VCLPLUGIN"] = "svp"
    return env


_DRAWN_FORMATS = frozenset(
    {"pdf", "png", "jpg", "jpeg", "gif", "bmp", "tif", "tiff", "webp", "svg", "eps", "emf", "wmf"}
)
_LEGACY_OLE2_EXTS = frozenset({".doc", ".xls", ".ppt"})
_FLAGS_WITH_VALUE = frozenset(
    {"--convert-to", "-convert-to", "--outdir", "-outdir", "--infilter", "-infilter"}
)
_HYPERLINK_REL_TYPES = frozenset(
    {
        "http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink",
        "http://purl.oclc.org/ooxml/officeDocument/relationships/hyperlink",
    }
)
_WEB_OR_MAIL = re.compile(r"^(?:https?|mailto):", re.I)
_URI_SCHEME_RE = re.compile(r"^\s*[A-Za-z][A-Za-z0-9+.\-]*:")
_XML_COMMENT_RE = re.compile(r"<!--.*?-->", re.S)
_RELS_NS = "http://schemas.openxmlformats.org/package/2006/relationships"
_NO_RELS = f'<Relationships xmlns="{_RELS_NS}"/>'.encode()
_MAX_RELS_BYTES = 32 * 1024 * 1024
_MAX_XML_BYTES = 50 * 1024 * 1024
_ZIP_MAGIC = b"PK\x03\x04"
_OLE2_MAGIC = b"\xd0\xcf\x11\xe0\xa1\xb1\x1a\xe1"

# Neutralize DOCX field instructions that can resolve external files or URLs when LibreOffice opens the file.
_DANGEROUS_DOCX_FIELD_RE = re.compile(r"\b(?:INCLUDEPICTURE|INCLUDETEXT|LINK|IMPORT|RD)\b", re.I)
_W_INSTR_TEXT_RE = re.compile(
    rb"(<(?:\w+:)?instrText\b[^>]*>)(.*?)(</(?:\w+:)?instrText\s*>)",
    re.S,
)
_W_FLD_SIMPLE_INSTR_RE = re.compile(
    rb"""(<(?:\w+:)?fldSimple\b[^>]*\b(?:\w+:)?instr\s*=\s*)(?:"([^"]*)"|'([^']*)')""",
    re.S,
)

_LINK_UPDATE_ITEMS = (
    '  <item oor:path="/org.openoffice.Office.Calc/Content/Update">'
    '<prop oor:name="Link" oor:op="fuse"><value>1</value></prop></item>\n'
    '  <item oor:path="/org.openoffice.Office.Writer/Content/Update">'
    '<prop oor:name="Link" oor:op="fuse"><value>1</value></prop></item>\n'
    '  <item oor:path="/org.openoffice.Office.Common/Security/Scripting">'
    '<prop oor:name="BlockUntrustedRefererLinks" oor:op="fuse"><value>true</value></prop></item>\n'
)
_REGISTRY_HEADER = (
    '<?xml version="1.0" encoding="UTF-8"?>\n'
    '<oor:items xmlns:oor="http://openoffice.org/2001/registry" '
    'xmlns:xs="http://www.w3.org/2001/XMLSchema" '
    'xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">\n'
)


def disable_external_links_in_profile(profile_dir: Path) -> None:
    """Configure a LibreOffice user profile so Calc and Writer never auto-update external links."""
    user_dir = profile_dir / "user"
    user_dir.mkdir(parents=True, exist_ok=True)
    xcu = user_dir / "registrymodifications.xcu"
    if xcu.exists():
        text = xcu.read_text(encoding="utf-8", errors="replace")
        if _LINK_UPDATE_ITEMS in text:
            return
        if "</oor:items>" in text:
            xcu.write_text(text.replace("</oor:items>", _LINK_UPDATE_ITEMS + "</oor:items>", 1), encoding="utf-8")
            return
    xcu.write_text(_REGISTRY_HEADER + _LINK_UPDATE_ITEMS + "</oor:items>\n", encoding="utf-8")


def _profile_dir_from_args(args: list[str]) -> Path | None:
    for arg in args:
        if arg.startswith("-env:UserInstallation="):
            uri = arg.split("=", 1)[1]
            parsed = urllib.parse.urlparse(uri)
            if parsed.scheme == "file" and parsed.path:
                return Path(urllib.parse.unquote(parsed.path))
    return None


def _draws_the_document(args: list) -> bool:
    for flag, value in zip(args, args[1:]):
        if str(flag) in ("--convert-to", "-convert-to"):
            return str(value).split(":")[0].lower() in _DRAWN_FORMATS
    return False


def _has_convert_to(args: list) -> bool:
    return any(str(a) in ("--convert-to", "-convert-to") for a in args)


def _parse_xml_safe(data: bytes):
    try:
        from defusedxml import ElementTree
    except ImportError:
        plain = data.replace(b"\x00", b"") if b"\x00" in data[:64] else data
        if b"<!DOCTYPE" in plain.upper() or b"<!ENTITY" in plain.upper():
            raise ValueError("XML with DTD/ENTITY is not allowed without defusedxml") from None
        from xml.etree import ElementTree
    return ElementTree.fromstring(data), ElementTree


def _looks_external_target(target: str) -> bool:
    stripped = target.strip()
    return bool(_URI_SCHEME_RE.match(stripped) or stripped.startswith(("//", "\\\\")))


def _cut_outside_links(rels: bytes) -> bytes | None:
    try:
        root, et = _parse_xml_safe(rels)
    except Exception:
        return _NO_RELS
    cut = False
    for entry in root.iter():
        target = entry.get("Target", "")
        is_internal = entry.get("TargetMode", "Internal").lower() == "internal"
        if is_internal and not _looks_external_target(target):
            continue
        rel_type = entry.get("Type", "")
        if rel_type in _HYPERLINK_REL_TYPES and _WEB_OR_MAIL.match(target.strip()):
            continue
        entry.set("TargetMode", "External")
        entry.set("Target", "about:blank")
        cut = True
    if not cut:
        return None
    for element in root.iter():
        element.tag = element.tag.rsplit("}", 1)[-1]
    root.set("xmlns", _RELS_NS)
    return et.tostring(root)


_W_PARAGRAPH_RE = re.compile(rb"<(?:\w+:)?p(?=[\s>]).*?</(?:\w+:)?p\s*>", re.S)


def _decode_field_text(raw: bytes) -> str:
    text = raw.decode("utf-8", "ignore")
    text = _XML_COMMENT_RE.sub("", text)
    return html.unescape(text)


def _neutralize_docx_field_xml(data: bytes) -> bytes | None:
    if len(data) > _MAX_XML_BYTES:
        raise ValueError("DOCX XML part exceeds maximum allowed size")
    changed = False

    def clean_paragraph(match: re.Match[bytes]) -> bytes:
        nonlocal changed
        para = match.group(0)
        if b"instrText" not in para:
            return para
        combined = "".join(_decode_field_text(m.group(2)) for m in _W_INSTR_TEXT_RE.finditer(para))
        if _DANGEROUS_DOCX_FIELD_RE.search(combined):
            changed = True
            return _W_INSTR_TEXT_RE.sub(lambda m: m.group(1) + m.group(3), para)
        return para

    def replace_instr_text(match: re.Match[bytes]) -> bytes:
        nonlocal changed
        if _DANGEROUS_DOCX_FIELD_RE.search(_decode_field_text(match.group(2))):
            changed = True
            return match.group(1) + match.group(3)
        return match.group(0)

    def replace_fld_simple(match: re.Match[bytes]) -> bytes:
        nonlocal changed
        val = match.group(2) if match.group(2) is not None else match.group(3)
        if val is not None and _DANGEROUS_DOCX_FIELD_RE.search(_decode_field_text(val)):
            changed = True
            quote = b'"' if match.group(2) is not None else b"'"
            return match.group(1) + quote + quote
        return match.group(0)

    updated = _W_PARAGRAPH_RE.sub(clean_paragraph, data)
    # Catch any instrText outside <w:p> (if any) as a belt-and-suspenders pass.
    updated = _W_INSTR_TEXT_RE.sub(replace_instr_text, updated)
    updated = _W_FLD_SIMPLE_INSTR_RE.sub(replace_fld_simple, updated)
    return updated if changed else None


def _is_legacy_ole2(path: str) -> bool:
    if Path(path).suffix.lower() not in _LEGACY_OLE2_EXTS:
        return False
    try:
        with open(path, "rb") as fh:
            return fh.read(8) == _OLE2_MAGIC
    except OSError:
        return False


def sanitize_office_input(arg: str, folder: Path, *, allow_legacy_ole2: bool = False) -> str:
    """Validate and strip external links/dangerous fields from an office file before passing it to LibreOffice."""
    if not os.path.isfile(arg):
        return arg

    with open(arg, "rb") as file:
        head = file.read(8)

    if not head.startswith(_ZIP_MAGIC) or not zipfile.is_zipfile(arg):
        if allow_legacy_ole2 and _is_legacy_ole2(arg):
            return arg
        raise ValueError(f"refusing non-OOXML input for LibreOffice: {arg}")

    with zipfile.ZipFile(arg) as package:
        names = set(package.namelist())
        if "[Content_Types].xml" not in names or "mimetype" in names:
            raise ValueError(f"refusing non-OOXML package for LibreOffice: {arg}")

        rewritten: dict[str, bytes] = {}
        for member in package.infolist():
            lower_name = member.filename.lower()
            if lower_name.endswith(".rels"):
                try:
                    data = package.read(member) if member.file_size <= _MAX_RELS_BYTES else None
                except Exception:
                    data = None
                rels = _NO_RELS if data is None else _cut_outside_links(data)
                if rels is not None:
                    rewritten[member.filename] = rels
            elif lower_name.startswith("word/") and lower_name.endswith(".xml"):
                if member.file_size > _MAX_XML_BYTES:
                    raise ValueError(f"DOCX XML part too large to sanitize safely: {member.filename}")
                try:
                    data = package.read(member)
                except Exception as exc:
                    raise ValueError(f"could not read DOCX XML part for sanitization: {member.filename}") from exc
                cleaned = _neutralize_docx_field_xml(data)
                if cleaned is not None:
                    rewritten[member.filename] = cleaned

        if not rewritten:
            return arg

        folder.mkdir(parents=True, exist_ok=True)
        copy = folder / Path(arg).name
        with zipfile.ZipFile(copy, "w") as out:
            for member in package.infolist():
                entry = zipfile.ZipInfo(member.filename, member.date_time)
                entry.compress_type = member.compress_type
                if member.filename in rewritten:
                    entry.compress_type = zipfile.ZIP_DEFLATED
                    out.writestr(entry, rewritten[member.filename])
                else:
                    with package.open(member) as source, out.open(entry, "w", force_zip64=True) as target:
                        shutil.copyfileobj(source, target)
    return str(copy)


def _without_outside_links(arg: str, folder: Path, *, allow_legacy_ole2: bool = False) -> str:
    return sanitize_office_input(arg, folder, allow_legacy_ole2=allow_legacy_ole2)


def run_soffice(args: Iterable[str], **kwargs) -> subprocess.CompletedProcess:
    arg_list = [str(a) for a in args]
    with contextlib.ExitStack() as stack:
        profile_dir = _profile_dir_from_args(arg_list)
        if profile_dir is None:
            profile_tmp = Path(
                stack.enter_context(
                    tempfile.TemporaryDirectory(prefix="lo_profile_", ignore_cleanup_errors=True)
                )
            )
            profile_dir = profile_tmp
            arg_list = [f"-env:UserInstallation={profile_tmp.as_uri()}"] + arg_list
        disable_external_links_in_profile(profile_dir)

        drawn = _draws_the_document(arg_list)
        converting = _has_convert_to(arg_list)
        copies: Path | None = None
        sanitized_args: list[str] = []
        skip_next = False
        for i, arg in enumerate(arg_list):
            if skip_next:
                sanitized_args.append(arg)
                skip_next = False
                continue
            if arg in _FLAGS_WITH_VALUE:
                sanitized_args.append(arg)
                skip_next = True
                continue
            if not arg.startswith("-") and not arg.startswith("vnd.sun.star.") and os.path.isfile(arg):
                if copies is None:
                    copies = Path(
                        stack.enter_context(
                            tempfile.TemporaryDirectory(prefix="lo_input_", ignore_cleanup_errors=True)
                        )
                    )
                sanitized_args.append(
                    sanitize_office_input(arg, copies / str(i), allow_legacy_ole2=(converting and not drawn))
                )
            else:
                sanitized_args.append(arg)

        return subprocess.run(["soffice"] + sanitized_args, env=get_soffice_env(), **kwargs)


if __name__ == "__main__":
    try:
        result = run_soffice(sys.argv[1:])
    except ValueError as exc:
        print(f"Error: {exc}", file=sys.stderr)
        sys.exit(1)
    sys.exit(result.returncode)
