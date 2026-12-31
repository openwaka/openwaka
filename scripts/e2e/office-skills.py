"""Offline acceptance of the installed packages, with synthetic input documents."""

import argparse
import json
import os
import subprocess
import sys
import tempfile
import traceback
import zipfile
from pathlib import Path

import pdfplumber
import pytesseract
from docx import Document
from docx.oxml import OxmlElement
from docx.oxml.ns import qn
from openpyxl import Workbook, load_workbook
from openpyxl.styles import PatternFill
from PIL import Image, ImageDraw, ImageFont
from pptx import Presentation
from pptx.chart.data import CategoryChartData
from pptx.enum.chart import XL_CHART_TYPE
from pptx.util import Inches
from pypdf import PdfReader, PdfWriter
from reportlab.pdfgen import canvas

parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument(
    "--skills", type=Path, default=Path(__file__).resolve().parents[2] / "skills"
)
options = parser.parse_args()
skills = options.skills.resolve()
temporary = tempfile.TemporaryDirectory(prefix="office-skill-check-")
out = Path(temporary.name)
os.chdir(out)


def run(*args):
    p = subprocess.run(
        list(map(str, args)), capture_output=True, text=True, timeout=160
    )
    if p.returncode:
        raise RuntimeError(str(args) + "\n" + p.stdout[-1600:] + p.stderr[-900:])
    return p.stdout


def script(pkg, name, *args):
    return run(sys.executable, skills / pkg / "scripts" / name, *args)


def js(s):
    return run("node", "-e", s)


def data(name, obj):
    Path(name).write_text(json.dumps(obj))


def fixtures():
    b = Workbook()
    a = b.active
    a.title = "Inputs"
    a["B2"] = 6
    a["B2"].fill = PatternFill("solid", fgColor="FFCCE5FF")
    a["B3"] = 7
    s = b.create_sheet("Summary")
    s["B2"] = "=Inputs!B2*Inputs!B3"
    s["B2"].number_format = '"$"#,##0.00'
    b.save("source.xlsx")
    d = Document()
    d.add_heading("季度采购报告", 0)
    d.add_heading("采购明细", 1)
    t = d.add_table(rows=0, cols=2)
    t.style = "Table Grid"
    for i in range(65):
        c = t.add_row().cells
        c[0].text = "项目 %02d" % i
        c[1].text = "待审核" if i == 64 else str(i)
    d.save("source.docx")
    p = Presentation()
    slide = p.slides.add_slide(p.slide_layouts[5])
    slide.shapes.title.text = "季度趋势"
    series = CategoryChartData()
    series.categories = ["甲", "乙"]
    series.add_series("销售", [12, 18])
    slide.shapes.add_chart(
        XL_CHART_TYPE.COLUMN_CLUSTERED,
        Inches(1),
        Inches(1.7),
        Inches(7),
        Inches(4),
        series,
    )
    p.save("source.pptx")


def xlsx():
    b = load_workbook("source.xlsx")
    b["Inputs"]["B2"] = 8
    b.save("edited.XLSX")
    res = json.loads(script("xlsx", "recalc.py", "edited.XLSX", "65"))
    assert res["total_formulas"] == 1 and res["total_errors"] == 0, res
    b = load_workbook("edited.XLSX")
    c = load_workbook("edited.XLSX", data_only=True)
    assert (
        c["Summary"]["B2"].value == 56
        and b["Summary"]["B2"].value == "=Inputs!B2*Inputs!B3"
    )
    assert (
        b["Inputs"]["B2"].fill.fgColor.rgb == "FFCCE5FF"
        and "$" in b["Summary"]["B2"].number_format
    )
    assert "Summary" in run("markitdown", "edited.XLSX")
    script("xlsx", "office/validate.py", "edited.XLSX")
    b["Summary"]["C2"] = "=1/0"
    b.save("error.xlsx")
    r = json.loads(script("xlsx", "recalc.py", "error.xlsx", "65"))
    assert r["total_errors"] == 1 and "#DIV/0!" in r["error_summary"], r


def docx():
    d = Document("source.docx")
    p = d.add_paragraph()
    p.add_run("Reviewed ")
    for tag, text in [("del", "old-value"), ("ins", "new-value")]:
        mark = OxmlElement("w:" + tag)
        mark.set(qn("w:id"), "2" if tag == "ins" else "1")
        mark.set(qn("w:author"), "Setall QA")
        r = p.add_run(text)._r
        if tag == "del":
            r.find(qn("w:t")).tag = qn("w:delText")
        mark.append(r)
        p._p.append(mark)
    d.save("tracked.docx")
    script("docx", "accept_changes.py", "tracked.docx", "accepted.docx")
    d = Document("accepted.docx")
    text = " ".join(p.text for p in d.paragraphs)
    assert "new-value" in text and "old-value" not in text, text
    # A failed conversion must leave the previous delivery intact.
    old = Path("accepted.docx").read_bytes()
    from unittest.mock import patch

    sys.path.insert(0, str(skills / "docx/scripts"))
    import accept_changes

    with patch.object(
        accept_changes.subprocess,
        "run",
        side_effect=subprocess.TimeoutExpired("soffice", 1),
    ):
        _, message = accept_changes.accept_changes("tracked.docx", "accepted.docx")
    assert "Error" in message and Path("accepted.docx").read_bytes() == old
    assert not d._element.xpath("//w:ins | //w:del") and len(d.tables[0].rows) == 65
    script("docx", "comment.py", "source.docx", "Please review", "-o", "commented.docx")
    with zipfile.ZipFile("commented.docx") as z:
        assert b"Please review" in z.read("word/comments.xml")
    script("docx", "merge_runs.py", "commented.docx", "-o", "merged.docx")
    script("docx", "office/validate.py", "merged.docx", "--original", "source.docx")
    script(
        "docx", "office/soffice.py", "--headless", "--convert-to", "pdf", "source.docx"
    )
    assert len(PdfReader("source.pdf").pages) > 1 and "采购" in run(
        "pdftotext", "source.pdf", "-"
    )
    js(
        "const d=require('docx'), fs=require('fs'); d.Packer.toBuffer(new d.Document({sections:[{children:[new d.Paragraph('Hello')]}]})).then(b=>fs.writeFileSync('node.docx',b));"
    )
    assert Document("node.docx").paragraphs[0].text == "Hello"


def pptx():
    js(
        "const P=require('pptxgenjs');let p=new P();p.layout='LAYOUT_WIDE';"
        "let s1=p.addSlide();"
        "s1.addText('季度融资趋势',{x:0.6,y:0.5,w:6,h:0.8,color:'0F172A'});"
        "s1.addChart(p.charts.BAR,[{name:'融资额',labels:['美国','中国','东南亚'],values:[435,70,13.5]}],"
        "{x:0.6,y:1.5,w:6,h:3.8,chartColors:['1D4ED8'],catAxisLabelFontFace:'+mn-lt',valAxisLabelFontFace:'+mn-lt',dataLabelFontFace:'+mn-lt',showValue:true});"
        "let s2=p.addSlide();"
        "s2.addText('中美走势折线',{x:0.6,y:0.5,w:6,h:0.8,color:'0F172A'});"
        "s2.addChart(p.charts.LINE,["
        "{name:'标普500 ETF',labels:['09-01','10-01','11-01','12-01'],values:[100,104,98,93]},"
        "{name:'上证综指 ETF',labels:['09-01','10-01','11-01','12-01'],values:[100,null,94,93.4]}"
        "],{x:0.6,y:1.5,w:7.8,h:4.2,chartColors:['1D4ED8','009966'],catAxisLabelFontFace:'+mn-lt',valAxisLabelFontFace:'+mn-lt',legendFontFace:'+mn-lt',showLegend:true});"
        "p.writeFile({fileName:'theme.pptx'});"
    )
    slots = "dk1 lt1 dk2 lt2 accent1 accent2 accent3 accent4 accent5 accent6 hlink folHlink".split()
    theme_colors = dict.fromkeys(slots, "009966")
    theme_colors["accent1"] = "1D4ED8"
    data("theme.json", {"name": "QA & Theme", "colors": theme_colors})
    run("node", skills / "pptx/scripts/apply_theme.js", "theme.pptx", "theme.json")
    with zipfile.ZipFile("theme.pptx") as z:
        theme_xml = z.read("ppt/theme/theme1.xml")
        chart_xml = z.read("ppt/charts/chart1.xml")
        assert b"QA &amp; Theme" in theme_xml and b"1D4ED8" in theme_xml
        assert b'typeface="Noto Sans CJK SC"' in theme_xml
        assert b'typeface="+mn-ea"' in chart_xml
    # Newly created deck with unrasterized bare charts must fail validation.
    bare_check = subprocess.run(
        ["python3", str(skills / "pptx/scripts/office/validate.py"), "theme.pptx"],
        capture_output=True,
        text=True,
        timeout=160,
    )
    assert bare_check.returncode != 0 and "embed_chart_fallbacks.py" in bare_check.stdout
    # Off-theme chromatic color inside a native chart XML must be rejected BEFORE rasterizing.
    with zipfile.ZipFile("theme.pptx") as zin, zipfile.ZipFile("off_chart_palette.pptx", "w") as zout:
        for item in zin.infolist():
            payload = zin.read(item.filename)
            if item.filename == "ppt/charts/chart1.xml":
                payload = payload.replace(b'val="1D4ED8"', b'val="1E3A8A"', 1)
            zout.writestr(item, payload)
    off_chart_raster = subprocess.run(
        ["python3", str(skills / "pptx/scripts/embed_chart_fallbacks.py"), "off_chart_palette.pptx"],
        capture_output=True,
        text=True,
        timeout=160,
    )
    assert off_chart_raster.returncode != 0 and "#1E3A8A" in (
        off_chart_raster.stdout + off_chart_raster.stderr
    ), off_chart_raster.stdout + off_chart_raster.stderr
    # Default mode: rasterize BAR + LINE charts directly to 300 DPI <p:pic> (no AlternateContent,
    # no orphan chart/embedding parts) for Slack Web/iOS + Apple QuickLook compatibility.
    assert "Rasterized 2 chart(s)" in script(
        "pptx", "embed_chart_fallbacks.py", "theme.pptx", "-o", "rasterized.pptx"
    )
    with zipfile.ZipFile("rasterized.pptx") as z:
        names = set(z.namelist())
        slide1_xml = z.read("ppt/slides/slide1.xml")
        slide2_xml = z.read("ppt/slides/slide2.xml")
        assert b"AlternateContent" not in slide1_xml and b"c:chart" not in slide1_xml
        assert b"AlternateContent" not in slide2_xml and b"c:chart" not in slide2_xml
        assert b"<p:pic>" in slide1_xml and b"<p:pic>" in slide2_xml
        assert not any(n.startswith("ppt/charts/") for n in names), names
        assert not any(n.startswith("ppt/embeddings/") for n in names), names
        raster_pngs = sorted(
            n for n in names if n.startswith("ppt/media/chart_raster_") and n.endswith(".png")
        )
        assert len(raster_pngs) == 2, raster_pngs
        for png_part in raster_pngs:
            z.extract(png_part, "raster_check")
            with Image.open(Path("raster_check") / png_part) as im:
                extrema = im.convert("RGB").getextrema()
                assert any(hi - lo > 2 for lo, hi in extrema), (png_part, extrema)
    script("pptx", "office/validate.py", "rasterized.pptx")
    # Re-running default rasterization is idempotent.
    assert "Rasterized 0 chart(s)" in script("pptx", "embed_chart_fallbacks.py", "rasterized.pptx")
    script("pptx", "office/validate.py", "rasterized.pptx")
    # slide_text.py must still surface chart categories, series names, and values via alt text,
    # keeping sparse/null data points aligned by OOXML idx (11-01=94, never shifted onto 10-01).
    extracted = script("pptx", "slide_text.py", "rasterized.pptx")
    assert "季度融资趋势" in extracted and "美国" in extracted and "435" in extracted, extracted
    assert "标普500 ETF" in extracted and "上证综指 ETF" in extracted, extracted
    assert "上证综指 ETF: 09-01=100, 11-01=94, 12-01=93.4" in extracted, extracted
    assert "10-01=94" not in extracted, extracted
    # Off-theme chromatic color on a rasterized deck's slide must still be rejected by validate.py.
    with zipfile.ZipFile("rasterized.pptx") as zin, zipfile.ZipFile("off_palette.pptx", "w") as zout:
        for item in zin.infolist():
            payload = zin.read(item.filename)
            if item.filename == "ppt/slides/slide1.xml":
                payload = payload.replace(b'val="0F172A"', b'val="D97706"', 1)
            zout.writestr(item, payload)
    off_check = subprocess.run(
        ["python3", str(skills / "pptx/scripts/office/validate.py"), "off_palette.pptx"],
        capture_output=True,
        text=True,
        timeout=160,
    )
    assert off_check.returncode != 0 and "#D97706" in off_check.stdout, off_check.stdout
    # Opt-in --keep-native-charts mode: wraps charts in <mc:AlternateContent>, is rejected by
    # default validate.py (Slack Web/iOS guard), passes with --allow-native-charts, survives
    # LibreOffice round-trip, and can be converted back to Slack-safe <p:pic> by default mode.
    assert "Embedded 2 chart fallback" in script(
        "pptx", "embed_chart_fallbacks.py", "--keep-native-charts", "theme.pptx", "-o", "native_ac.pptx"
    )
    with zipfile.ZipFile("native_ac.pptx") as z:
        slide_xml = z.read("ppt/slides/slide1.xml")
        assert b"AlternateContent" in slide_xml and b'Requires="p15"' in slide_xml and b"Fallback" in slide_xml
        assert any(name.startswith("ppt/media/chart_fallback_") and name.endswith(".png") for name in z.namelist())
    ac_default_check = subprocess.run(
        ["python3", str(skills / "pptx/scripts/office/validate.py"), "native_ac.pptx"],
        capture_output=True,
        text=True,
        timeout=160,
    )
    assert ac_default_check.returncode != 0 and "AlternateContent" in ac_default_check.stdout, ac_default_check.stdout
    script("pptx", "office/validate.py", "--allow-native-charts", "native_ac.pptx")
    script(
        "pptx",
        "office/soffice.py",
        "--headless",
        "--convert-to",
        "pptx",
        "--outdir",
        "lo_roundtrip",
        "native_ac.pptx",
    )
    with zipfile.ZipFile("lo_roundtrip/native_ac.pptx") as z:
        assert "ppt/charts/chart1.xml" in z.namelist()
    assert "Embedded 2 chart fallback" in script(
        "pptx", "embed_chart_fallbacks.py", "--keep-native-charts", "--refresh", "native_ac.pptx"
    )
    script("pptx", "office/validate.py", "--allow-native-charts", "native_ac.pptx")
    # Default mode also migrates an existing <mc:AlternateContent> deck to clean <p:pic>.
    assert "Rasterized 2 chart(s)" in script(
        "pptx", "embed_chart_fallbacks.py", "native_ac.pptx", "-o", "migrated_pic.pptx"
    )
    with zipfile.ZipFile("migrated_pic.pptx") as z:
        names = set(z.namelist())
        assert b"AlternateContent" not in z.read("ppt/slides/slide1.xml")
        assert not any(n.startswith("ppt/charts/") for n in names), names
        assert not any(n.startswith("ppt/media/chart_fallback_") for n in names), names
    script("pptx", "office/validate.py", "migrated_pic.pptx")
    # Hidden slide (show="0") with a native chart must still rasterize cleanly.
    with zipfile.ZipFile("theme.pptx") as zin, zipfile.ZipFile("hidden.pptx", "w") as zout:
        for item in zin.infolist():
            payload = zin.read(item.filename)
            if item.filename == "ppt/slides/slide1.xml":
                payload = payload.replace(b"<p:sld ", b'<p:sld show="0" ', 1)
            zout.writestr(item, payload)
    assert "Rasterized 2 chart(s)" in script("pptx", "embed_chart_fallbacks.py", "hidden.pptx")
    script("pptx", "office/validate.py", "hidden.pptx")
    script(
        "pptx",
        "add_slide.py",
        "source.pptx",
        "slide1.xml",
        "--after",
        "slide1.xml",
        "-o",
        "two.pptx",
    )
    p = Presentation("two.pptx")
    assert len(p.slides) == 2 and all(
        any(s.has_chart for s in slide.shapes) for slide in p.slides
    )
    assert "季度趋势" in script("pptx", "slide_text.py", "two.pptx")
    script("pptx", "office/validate.py", "two.pptx", "--original", "source.pptx")
    script("pptx", "thumbnail.py", "two.pptx", "thumbs")
    assert list(out.glob("thumbs*.jpg"))
    with zipfile.ZipFile("two.pptx") as z:
        z.extractall("unpacked")
    script("pptx", "clean.py", "unpacked")


def pdf():
    c = canvas.Canvas("form.pdf", pagesize=(400, 500))
    c.drawString(20, 465, "Name")
    c.acroForm.textfield(name="name", x=80, y=452, width=180, height=20)
    c.showPage()
    for i in range(3):
        c.line(25, 420 - i * 30, 225, 420 - i * 30)
        c.line(25 + i * 100, 360, 25 + i * 100, 420)
    for x, y, text in [
        (30, 400, "Units"),
        (130, 400, "Cost"),
        (30, 370, "6"),
        (130, 370, "42"),
    ]:
        c.drawString(x, y, text)
    c.showPage()
    c.save()
    assert "has fillable" in script("pdf", "check_fillable_fields.py", "form.pdf")
    script("pdf", "extract_form_field_info.py", "form.pdf", "info.json")
    assert json.loads(Path("info.json").read_text())[0]["field_id"] == "name"
    data("values.json", [dict(field_id="name", page=1, value="QA Review")])
    script("pdf", "fill_fillable_fields.py", "form.pdf", "values.json", "filled.pdf")
    assert PdfReader("filled.pdf").get_fields()["name"]["/V"] == "QA Review"
    script("pdf", "extract_form_structure.py", "form.pdf", "structure.json")
    assert len(json.loads(Path("structure.json").read_text())["pages"]) == 2
    with pdfplumber.open("form.pdf") as p:
        assert p.pages[1].extract_table()[1] == ["6", "42"]
    field = dict(
        page_number=2,
        description="approved",
        field_label="Mark",
        label_bounding_box=[10, 20, 65, 38],
        entry_bounding_box=[75, 20, 180, 40],
        entry_text={"text": "Approved", "font_size": 12},
    )
    data(
        "boxes.json",
        dict(
            pages=[dict(page_number=2, pdf_width=400, pdf_height=500)],
            form_fields=[field],
        ),
    )
    assert "SUCCESS" in script("pdf", "check_bounding_boxes.py", "boxes.json")
    script("pdf", "convert_pdf_to_images.py", "form.pdf", "png")
    assert len(list(Path("png").glob("*.png"))) == 2
    script(
        "pdf",
        "create_validation_image.py",
        "2",
        "boxes.json",
        "png/page_2.png",
        "boxes.png",
    )
    script(
        "pdf",
        "fill_pdf_form_with_annotations.py",
        "form.pdf",
        "boxes.json",
        "annotated.pdf",
    )
    assert "Approved" in [
        a.get_object().get("/Contents")
        for a in PdfReader("annotated.pdf").pages[1]["/Annots"]
    ]
    run("qpdf", "form.pdf", "--pages", ".", "2", "--", "split.pdf")
    run("qpdf", "--empty", "--pages", "split.pdf", "form.pdf", "1", "--", "joined.pdf")
    run("qpdf", "joined.pdf", "rotated.pdf", "--rotate=90:1")
    assert (
        PdfReader("rotated.pdf").pages[0].rotation == 90
        and len(PdfReader("joined.pdf").pages) == 2
    )
    mark = canvas.Canvas("watermark.pdf")
    mark.drawString(30, 50, "CONFIDENTIAL")
    mark.save()
    writer = PdfWriter()
    page = writer.add_page(PdfReader("split.pdf").pages[0])
    page.merge_page(PdfReader("watermark.pdf").pages[0])
    writer.encrypt("qa-fixture")
    writer.write("encrypted.pdf")
    r = PdfReader("encrypted.pdf")
    assert (
        r.is_encrypted
        and r.decrypt("qa-fixture")
        and "CONFIDENTIAL" in r.pages[0].extract_text()
    )
    scan = Image.new("RGB", (1100, 300), "white")
    face = ImageFont.truetype(
        "/usr/share/fonts/truetype/liberation/LiberationSans-Regular.ttf", 64
    )
    ImageDraw.Draw(scan).text((25, 80), "OFFICE TEST 42", font=face, fill="black")
    assert "42" in pytesseract.image_to_string(scan, config="--psm 7")
    scan.save("scanned.pdf", resolution=200)
    run(
        "ocrmypdf",
        "--output-type",
        "pdf",
        "--optimize",
        "0",
        "scanned.pdf",
        "searchable.pdf",
    )
    assert "42" in run("pdftotext", "searchable.pdf", "-")
    assert "chi_sim" in run("tesseract", "--list-langs")
    zh = Image.new("RGB", (168, 64), "white")
    font_path, face_index = run(
        "fc-match", "-f", "%{file}\n%{index}", "Noto Sans CJK SC"
    ).splitlines()
    cjk = ImageFont.truetype(font_path, 32, index=int(face_index))
    ImageDraw.Draw(zh).text((15, 8), "采购报告", fill="black", font=cjk)
    assert "采购报告" in "".join(
        pytesseract.image_to_string(zh, lang="chi_sim", config="--psm 7").split()
    )
    run("pdfimages", "-png", "scanned.pdf", "bitmap")
    assert list(out.glob("bitmap-*.png"))
    js(
        "require('pdf-lib').PDFDocument.load(require('fs').readFileSync('form.pdf')).then(d=>{if(d.getPageCount()!==2)process.exitCode=1});"
    )


fixtures()
failed = []
for check in [xlsx, docx, pptx, pdf]:
    try:
        check()
        print("PASS", check.__name__, flush=True)
    except Exception:
        failed.append(check.__name__)
        traceback.print_exc()
sys.exit(bool(failed))
