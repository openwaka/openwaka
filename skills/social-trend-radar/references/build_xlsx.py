#!/usr/bin/env python3
"""Build a multi-sheet .xlsx from JSON: {"sheets":[{"name","headers","rows","formats"?}]}.
A formula must be passed as {"formula": "=..."}; every other value is written as data, so source text
starting with = + - @ can never run as a formula. Uses openpyxl when installed, otherwise falls back to
a standard-library OOXML writer so workbooks still build in lightweight sandboxes."""
import json, re, sys, zipfile
from xml.sax.saxutils import escape


def _col_letter(index: int) -> str:
    letters = []
    while index > 0:
        index, rem = divmod(index - 1, 26)
        letters.append(chr(65 + rem))
    return "".join(reversed(letters))


def _xml_text(text: str) -> str:
    # Strip ASCII control characters forbidden in XML 1.0 (keep tab, LF, CR).
    cleaned = re.sub(r"[\x00-\x08\x0b\x0c\x0e-\x1f]", "", text)
    return escape(cleaned, {'"': "&quot;"})


def _build_xlsx_stdlib(spec: dict, out_path: str) -> None:
    sheets = spec["sheets"]
    num_fmts = {}
    fmt_styles = {}

    def style_for(fmt: str | None) -> int:
        if not fmt:
            return 1
        if fmt not in fmt_styles:
            fmt_id = 164 + len(num_fmts)
            num_fmts[fmt_id] = fmt
            fmt_styles[fmt] = 3 + len(fmt_styles)
        return fmt_styles[fmt]

    sheet_xmls = []
    for s in sheets:
        headers, fmts = s["headers"], s.get("formats", {})
        all_rows = [headers]
        for row in s.get("rows", []):
            all_rows.append([row.get(h) for h in headers] if isinstance(row, dict) else list(row))

        widths = [12] * len(headers)
        row_xml = []
        for r_idx, vals in enumerate(all_rows, 1):
            cells = []
            for c_idx, v in enumerate(vals, 1):
                col = _col_letter(c_idx)
                ref = f"{col}{r_idx}"
                if r_idx == 1:
                    style = 2
                else:
                    style = style_for(fmts.get(col))
                text_for_width = ""
                if v is None or v == "":
                    cells.append(f'<c r="{ref}" s="{style}"/>')
                elif isinstance(v, dict) and "formula" in v:
                    expr = str(v["formula"]).lstrip("=")
                    text_for_width = expr
                    cells.append(f'<c r="{ref}" s="{style}"><f>{_xml_text(expr)}</f></c>')
                elif isinstance(v, bool):
                    text_for_width = str(v)
                    cells.append(f'<c r="{ref}" t="b" s="{style}"><v>{1 if v else 0}</v></c>')
                elif isinstance(v, (int, float)):
                    text_for_width = str(v)
                    cells.append(f'<c r="{ref}" s="{style}"><v>{v}</v></c>')
                else:
                    text = str(v)
                    text_for_width = text
                    cells.append(f'<c r="{ref}" t="inlineStr" s="{style}"><is><t xml:space="preserve">{_xml_text(text)}</t></is></c>')
                if c_idx <= len(widths):
                    w = max((len(line) for line in text_for_width.splitlines()), default=0)
                    widths[c_idx - 1] = min(max(widths[c_idx - 1], w + 3), 45)
            row_xml.append(f'<row r="{r_idx}">{"".join(cells)}</row>')

        cols_xml = "".join(f'<col min="{i}" max="{i}" width="{w}" customWidth="1"/>' for i, w in enumerate(widths, 1))
        last_col = _col_letter(max(1, len(headers)))
        last_row = max(1, len(all_rows))
        dim = f"A1:{last_col}{last_row}"
        sheet_xmls.append(
            '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
            '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">'
            f'<dimension ref="{dim}"/>'
            '<sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews>'
            f'<cols>{cols_xml}</cols>'
            f'<sheetData>{"".join(row_xml)}</sheetData>'
            f'<autoFilter ref="{dim}"/>'
            '</worksheet>'
        )

    num_fmts_xml = (
        f'<numFmts count="{len(num_fmts)}">'
        + "".join(f'<numFmt numFmtId="{fid}" formatCode="{_xml_text(code)}"/>' for fid, code in num_fmts.items())
        + "</numFmts>"
        if num_fmts else ""
    )
    extra_xfs = "".join(
        f'<xf numFmtId="{fid}" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1" applyFont="1" applyAlignment="1">'
        '<alignment vertical="top" wrapText="1"/></xf>'
        for fid in num_fmts
    )
    styles_xml = (
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
        '<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">'
        f"{num_fmts_xml}"
        '<fonts count="2">'
        '<font><sz val="11"/><name val="Arial"/></font>'
        '<font><b/><sz val="11"/><color rgb="FFFFFFFF"/><name val="Arial"/></font>'
        "</fonts>"
        '<fills count="3">'
        '<fill><patternFill patternType="none"/></fill>'
        '<fill><patternFill patternType="gray125"/></fill>'
        '<fill><patternFill patternType="solid"><fgColor rgb="FF1F4E78"/><bgColor indexed="64"/></patternFill></fill>'
        "</fills>"
        '<borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders>'
        '<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>'
        f'<cellXfs count="{3 + len(num_fmts)}">'
        '<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>'
        '<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0" applyFont="1" applyAlignment="1"><alignment vertical="top" wrapText="1"/></xf>'
        '<xf numFmtId="0" fontId="1" fillId="2" borderId="0" xfId="0" applyFont="1" applyFill="1" applyAlignment="1"><alignment vertical="center"/></xf>'
        f"{extra_xfs}"
        "</cellXfs>"
        "</styleSheet>"
    )

    sheets_entries = "".join(
        f'<sheet name="{_xml_text(s["name"][:31])}" sheetId="{i}" r:id="rId{i}"/>'
        for i, s in enumerate(sheets, 1)
    )
    workbook_xml = (
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
        '<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" '
        'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">'
        f"<sheets>{sheets_entries}</sheets>"
        "</workbook>"
    )
    wb_rels_entries = "".join(
        f'<Relationship Id="rId{i}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet{i}.xml"/>'
        for i in range(1, len(sheets) + 1)
    ) + f'<Relationship Id="rId{len(sheets) + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>'
    wb_rels_xml = (
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
        '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
        f"{wb_rels_entries}</Relationships>"
    )
    root_rels_xml = (
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
        '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
        '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>'
        "</Relationships>"
    )
    sheet_overrides = "".join(
        f'<Override PartName="/xl/worksheets/sheet{i}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>'
        for i in range(1, len(sheets) + 1)
    )
    content_types_xml = (
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
        '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">'
        '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>'
        '<Default Extension="xml" ContentType="application/xml"/>'
        '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>'
        '<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>'
        f"{sheet_overrides}</Types>"
    )

    with zipfile.ZipFile(out_path, "w", compression=zipfile.ZIP_DEFLATED) as zf:
        zf.writestr("[Content_Types].xml", content_types_xml)
        zf.writestr("_rels/.rels", root_rels_xml)
        zf.writestr("xl/workbook.xml", workbook_xml)
        zf.writestr("xl/_rels/workbook.xml.rels", wb_rels_xml)
        zf.writestr("xl/styles.xml", styles_xml)
        for i, xml in enumerate(sheet_xmls, 1):
            zf.writestr(f"xl/worksheets/sheet{i}.xml", xml)


def build_xlsx(spec: dict, out_path: str) -> None:
    try:
        from openpyxl import Workbook
        from openpyxl.styles import Alignment, Font, PatternFill
        from openpyxl.utils import get_column_letter
    except ImportError:
        _build_xlsx_stdlib(spec, out_path)
        return

    wb = Workbook(); wb.remove(wb.active)
    hfont, bfont = Font(name="Arial", bold=True, color="FFFFFF"), Font(name="Arial")
    hfill = PatternFill("solid", fgColor="1F4E78")
    for s in spec["sheets"]:
        ws, headers, fmts = wb.create_sheet(title=s["name"][:31]), s["headers"], s.get("formats", {})
        ws.append(headers)
        for c in ws[1]: c.font, c.fill, c.alignment = hfont, hfill, Alignment(vertical="center")
        for row in s.get("rows", []):
            vals = [row.get(h) for h in headers] if isinstance(row, dict) else list(row)
            ws.append([None if v == "" else v["formula"] if isinstance(v, dict) else v for v in vals])
            for c, v in zip(ws[ws.max_row], vals):
                if isinstance(v, str) and v[:1] in "=+-@": c.value, c.data_type = v, "s"
        for r in ws.iter_rows(min_row=2):
            for c in r:
                c.font, c.alignment = bfont, Alignment(vertical="top", wrap_text=True)
                if (fmt := fmts.get(get_column_letter(c.column))): c.number_format = fmt
        ws.freeze_panes, ws.auto_filter.ref = "A2", ws.dimensions
        for i, col in enumerate(ws.columns, 1):
            w = max((len(line) for c in col for line in str(c.value or "").splitlines()), default=10)
            ws.column_dimensions[get_column_letter(i)].width = min(max(w + 3, 12), 45)
    wb.save(out_path)


if __name__ == "__main__":
    with (sys.stdin if sys.argv[1] == "-" else open(sys.argv[1], encoding="utf-8")) as f:
        build_xlsx(json.load(f), sys.argv[2])
