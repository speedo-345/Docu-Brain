import io
import unittest
import zipfile

import pymupdf

from app.ingestion_pipeline.document_converter import convert_document_to_pdf


def make_docx(document_xml: str) -> bytes:
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w") as zf:
        zf.writestr("[Content_Types].xml", "<Types xmlns='http://schemas.openxmlformats.org/package/2006/content-types'/>")
        zf.writestr("word/document.xml", document_xml)
    return buf.getvalue()


def make_pptx(slides: list[str]) -> bytes:
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w") as zf:
        zf.writestr("[Content_Types].xml", "<Types xmlns='http://schemas.openxmlformats.org/package/2006/content-types'/>")
        for idx, xml in enumerate(slides, start=1):
            zf.writestr(f"ppt/slides/slide{idx}.xml", xml)
    return buf.getvalue()


class DocumentConverterTests(unittest.TestCase):
    def test_converts_txt_to_searchable_pdf_and_escapes_html(self):
        raw = b"Hello DocuBrain\nLine with <script>alert(1)</script> text.\n"
        pdf_bytes = convert_document_to_pdf(raw, "notes.txt")
        self.assertTrue(pdf_bytes.startswith(b"%PDF-"))
        with pymupdf.open(stream=pdf_bytes, filetype="pdf") as pdf:
            self.assertEqual(len(pdf), 1)
            text = pdf[0].get_text("text")
            self.assertIn("Hello DocuBrain", text)
            self.assertIn("<script>alert(1)</script>", text)

    def test_rejects_empty_and_binary_txt(self):
        with self.assertRaises(ValueError):
            convert_document_to_pdf(b"   \n\t  ", "empty.txt")
        with self.assertRaises(ValueError):
            convert_document_to_pdf(b"hello\x00world", "binary.txt")

    def test_converts_docx_headings_lists_and_tables_to_pdf(self):
        xml = """<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
        <w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
          <w:body>
            <w:p>
              <w:pPr><w:pStyle w:val="Heading1"/></w:pPr>
              <w:r><w:t>Project Brief</w:t></w:r>
            </w:p>
            <w:p>
              <w:pPr><w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr></w:pPr>
              <w:r><w:rPr><w:b/></w:rPr><w:t>Key point alpha</w:t></w:r>
            </w:p>
            <w:tbl>
              <w:tr>
                <w:tc><w:p><w:r><w:t>Metric</w:t></w:r></w:p></w:tc>
                <w:tc><w:p><w:r><w:t>42</w:t></w:r></w:p></w:tc>
              </w:tr>
            </w:tbl>
          </w:body>
        </w:document>"""
        pdf_bytes = convert_document_to_pdf(make_docx(xml), "brief.docx")
        self.assertTrue(pdf_bytes.startswith(b"%PDF-"))
        with pymupdf.open(stream=pdf_bytes, filetype="pdf") as pdf:
            text = "\n".join(page.get_text("text") for page in pdf)
            self.assertIn("Project Brief", text)
            self.assertIn("Key point alpha", text)
            self.assertIn("Metric", text)
            self.assertIn("42", text)

    def test_converts_pptx_preserving_one_page_per_slide(self):
        ns = (
            'xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" '
            'xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"'
        )
        slide1 = f"""<p:sld {ns}><p:cSld><p:spTree>
          <p:sp><p:nvSpPr><p:nvPr><p:ph type="ctrTitle"/></p:nvPr></p:nvSpPr>
            <p:txBody><a:p><a:r><a:t>Overview Slide</a:t></a:r></a:p></p:txBody></p:sp>
          <p:sp><p:txBody><a:p><a:r><a:t>First bullet item</a:t></a:r></a:p></p:txBody></p:sp>
        </p:spTree></p:cSld></p:sld>"""
        slide2_blank = f"""<p:sld {ns}><p:cSld><p:spTree/></p:cSld></p:sld>"""
        slide3 = f"""<p:sld {ns}><p:cSld><p:spTree>
          <p:sp><p:nvSpPr><p:nvPr><p:ph type="title"/></p:nvPr></p:nvSpPr>
            <p:txBody><a:p><a:r><a:t>Closing Slide</a:t></a:r></a:p></p:txBody></p:sp>
        </p:spTree></p:cSld></p:sld>"""

        pdf_bytes = convert_document_to_pdf(make_pptx([slide1, slide2_blank, slide3]), "deck.pptx")
        self.assertTrue(pdf_bytes.startswith(b"%PDF-"))
        with pymupdf.open(stream=pdf_bytes, filetype="pdf") as pdf:
            self.assertEqual(len(pdf), 3)
            self.assertIn("Overview Slide", pdf[0].get_text("text"))
            self.assertIn("First bullet item", pdf[0].get_text("text"))
            self.assertIn("no selectable text", pdf[1].get_text("text"))
            self.assertIn("Closing Slide", pdf[2].get_text("text"))

    def test_rejects_doctype_entity_and_textless_office_docs(self):
        xxe_xml = '<!DOCTYPE foo [<!ENTITY xxe "bad">]><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body/></w:document>'
        with self.assertRaises(ValueError):
            convert_document_to_pdf(make_docx(xxe_xml), "evil.docx")

        empty_docx = '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p/></w:body></w:document>'
        with self.assertRaises(ValueError):
            convert_document_to_pdf(make_docx(empty_docx), "empty.docx")

        ns = 'xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"'
        with self.assertRaises(ValueError):
            convert_document_to_pdf(make_pptx([f"<p:sld {ns}><p:cSld><p:spTree/></p:cSld></p:sld>"]), "images_only.pptx")
