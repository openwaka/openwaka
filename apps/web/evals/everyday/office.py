"""Generate synthetic inputs and verify the selected image before any paid inference."""
import base64
import io
import json

import openpyxl
import pptx
import pypdf
import xlsxwriter
from PIL import Image, ImageDraw
from reportlab.pdfgen import canvas


def encode(stream):
    return base64.b64encode(stream.getvalue()).decode("ascii")


book = openpyxl.Workbook()
book.active.title = "Bids"
book.active.append(["Vendor", "Unit USD", "Quantity"])
book.active.append(["Cobalt", 46, 80])
book.active.append(["Juniper", 44, 80])
freight = book.create_sheet("Freight")
freight.append(["Vendor", "Shipment USD"])
freight.append(["Cobalt", 105])
freight.append(["Juniper", 390])
xlsx = io.BytesIO()
book.save(xlsx)
assert openpyxl.load_workbook(xlsx)["Freight"]["B3"].value == 390

pdf = io.BytesIO()
page = canvas.Canvas(pdf, invariant=True)
page.drawString(50, 760, "Payment addendum. Cobalt requires 35% prepayment. Juniper requires 55%.")
page.save()
assert "35%" in pypdf.PdfReader(pdf).pages[0].extract_text()

image = Image.new("RGB", (160, 90), "#193052")
ImageDraw.Draw(image).ellipse((52, 20, 108, 76), fill="#ffbb55")
png = io.BytesIO()
image.save(png, "PNG")
Image.open(png).load()

deck = pptx.Presentation()
deck.slides.add_slide(deck.slide_layouts[0])
slides = io.BytesIO()
deck.save(slides)
assert len(pptx.Presentation(slides).slides) == 1
print(json.dumps(dict(xlsx=encode(xlsx), pdf=encode(pdf), png=encode(png))))
