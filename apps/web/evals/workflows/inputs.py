"""Local channel fixtures. The model gets the rendered bytes only."""
import base64
import io
import json

from PIL import Image, ImageDraw, ImageFont
from reportlab.pdfgen import canvas

pdf = io.BytesIO()
page = canvas.Canvas(pdf, invariant=True)
for i, line in enumerate([
    "Supplier invoice 4092 (USD)", "Kits 240.00", "Labels 35.00",
    "Freight 25.00", "Sales tax 8%   24.00", "Amount due 324.00",
]):
    page.drawString(55, 720 - 30 * i, line)
page.save()

screen = Image.new("RGB", (860, 300), "white")
draw = ImageDraw.Draw(screen)
for y, text in [(42, "Checkout   /   Payment unsuccessful"),
                (115, "Billing ZIP 02138 does not match the card issuer's records."),
                (190, "Review your billing address and try again.")]:
    draw.text((32, y), text, font=ImageFont.truetype("LiberationSans-Regular.ttf", 26),
              fill="#a92323" if y == 115 else "#172638")
png = io.BytesIO()
screen.save(png, "PNG")
print(json.dumps({k: base64.b64encode(v.getvalue()).decode() for k, v in
                  [("invoice", pdf), ("checkout", png)]}))
