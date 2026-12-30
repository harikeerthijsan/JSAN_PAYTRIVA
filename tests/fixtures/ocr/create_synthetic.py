"""Create entirely synthetic invoice text as a JPEG for local OCR integration tests."""
import sys
from PIL import Image, ImageDraw, ImageFont

EXAMPLES = {
    "fra": ["Fournisseur: Exemple SARL", "Numéro de facture: FR-123", "Date de facture: 28/12/2026", "Montant HT: 1250,00 EUR", "Montant TVA: 250,00 EUR", "Total à payer: 1500,00 EUR"],
    "deu": ["Lieferant: Beispiel GmbH", "Rechnungsnummer: DE-123", "Rechnungsdatum: 28.12.2026", "Nettobetrag: 1250,00 EUR", "Mehrwertsteuerbetrag: 250,00 EUR", "Gesamtbetrag: 1500,00 EUR"],
    "spa": ["Proveedor: Ejemplo SL", "Número de factura: ES-123", "Fecha de factura: 28/12/2026", "Base imponible: 1250,00 EUR", "Importe de IVA: 250,00 EUR", "Total a pagar: 1500,00 EUR"],
    "ita": ["Fornitore: Esempio SRL", "Numero fattura: IT-123", "Data fattura: 28/12/2026", "Imponibile: 1250,00 EUR", "Importo IVA: 250,00 EUR", "Totale da pagare: 1500,00 EUR"],
    "por": ["Fornecedor: Exemplo LDA", "Número da fatura: PT-123", "Data da fatura: 28/12/2026", "Valor líquido: 1250,00 EUR", "Valor do IVA: 250,00 EUR", "Valor a pagar: 1500,00 EUR"],
    "nld": ["Leverancier: Voorbeeld BV", "Factuurnummer: NL-123", "Factuurdatum: 28/12/2026", "Nettobedrag: 1250,00 EUR", "BTW-bedrag: 250,00 EUR", "Totaal te betalen: 1500,00 EUR"],
}
image = Image.new("RGB", (1250, 430), "white")
draw = ImageDraw.Draw(image)
font = ImageFont.truetype("/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf", 36)
for index, line in enumerate(EXAMPLES[sys.argv[1]]):
    draw.text((30, 20 + index * 65), line, font=font, fill="black")
image.save(sys.argv[2], quality=90)
