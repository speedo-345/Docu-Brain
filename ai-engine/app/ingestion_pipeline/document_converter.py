import html
import io
import re
import xml.etree.ElementTree as ET
import zipfile
from pathlib import Path

import pymupdf

from app.core.config import config
from app.ingestion_pipeline.file_parser import PdfLimitError

SUPPORTED_CONVERT_EXTENSIONS = {".docx", ".txt", ".pptx"}

_MAX_ZIP_ENTRIES = 500
_MAX_ZIP_UNCOMPRESSED_BYTES = 50 * 1024 * 1024
_MAX_XML_ENTRY_BYTES = 20 * 1024 * 1024

_WORD_NS = "http://schemas.openxmlformats.org/wordprocessingml/2006/main"
_DRAW_NS = "http://schemas.openxmlformats.org/drawingml/2006/main"
_PRES_NS = "http://schemas.openxmlformats.org/presentationml/2006/main"

_SLIDE_RE = re.compile(r"^ppt/slides/slide(\d+)\.xml$")

_BASE_CSS = """
body { font-family: sans-serif; font-size: 10.5pt; line-height: 1.45; color: #1a1a1a; }
h1 { font-size: 17pt; font-weight: bold; margin: 12pt 0 6pt 0; }
h2 { font-size: 14pt; font-weight: bold; margin: 10pt 0 5pt 0; }
h3 { font-size: 12pt; font-weight: bold; margin: 8pt 0 4pt 0; }
h4, h5, h6 { font-size: 10.5pt; font-weight: bold; margin: 7pt 0 3pt 0; }
p { margin: 0 0 6pt 0; }
ul { margin: 0 0 6pt 0; padding-left: 16pt; }
li { margin: 0 0 2pt 0; }
table { border-collapse: collapse; width: 100%; margin: 6pt 0 10pt 0; font-size: 9.5pt; }
th, td { border: 0.6pt solid #888888; padding: 3pt 5pt; vertical-align: top; text-align: left; }
pre { font-family: monospace; font-size: 9.2pt; line-height: 1.38; white-space: pre-wrap; margin: 0; }
.footer { font-size: 8.5pt; color: #666666; margin-top: 10pt; }
"""


def _local(tag: str) -> str:
    return tag.rsplit("}", 1)[-1] if "}" in tag else tag


def _validate_zip_archive(raw_bytes: bytes) -> zipfile.ZipFile:
    if not raw_bytes or not zipfile.is_zipfile(io.BytesIO(raw_bytes)):
        raise ValueError("The uploaded file is not a valid Office document.")
    archive = zipfile.ZipFile(io.BytesIO(raw_bytes), "r")
    infos = archive.infolist()
    if len(infos) > _MAX_ZIP_ENTRIES:
        archive.close()
        raise ValueError("This document contains too many archive entries.")
    total_size = 0
    for info in infos:
        if info.file_size < 0 or info.file_size > _MAX_XML_ENTRY_BYTES:
            archive.close()
            raise ValueError("An entry inside this document exceeds the size limit.")
        total_size += info.file_size
        if total_size > _MAX_ZIP_UNCOMPRESSED_BYTES:
            archive.close()
            raise ValueError("This document exceeds the uncompressed size limit.")
    return archive


def _safe_parse_xml(xml_bytes: bytes) -> ET.Element:
    head = xml_bytes[:4096].upper()
    if b"<!DOCTYPE" in head or b"<!ENTITY" in head:
        raise ValueError("Document XML contains disallowed declarations.")
    try:
        return ET.fromstring(xml_bytes)
    except ET.ParseError as err:
        raise ValueError("The document XML could not be parsed.") from err


def _check_text_budget(total_chars: int) -> None:
    if total_chars > config.MAX_PDF_TEXT_CHARS:
        raise PdfLimitError("This document contains too much text to index at once. Split it into smaller files.")


def _render_html_to_pdf(
    html_body: str,
    *,
    mediabox: pymupdf.Rect,
    margin: float = 44.0,
    extra_css: str = "",
) -> bytes:
    story = pymupdf.Story(html=html_body, user_css=_BASE_CSS + extra_css)
    buffer = io.BytesIO()
    writer = pymupdf.DocumentWriter(buffer)
    where = pymupdf.Rect(margin, margin, mediabox.width - margin, mediabox.height - margin)

    page_count = 0
    more = 1
    while more:
        page_count += 1
        if page_count > config.MAX_PDF_PAGES:
            writer.close()
            raise PdfLimitError(f"This document exceeds {config.MAX_PDF_PAGES} pages when converted to PDF. Split it into smaller files.")
        device = writer.begin_page(mediabox)
        more, _ = story.place(where)
        story.draw(device)
        writer.end_page()

    writer.close()
    return buffer.getvalue()


def _convert_txt_to_pdf(raw_bytes: bytes) -> bytes:
    if b"\x00" in raw_bytes:
        raise ValueError("Upload a valid UTF-8 text file.")
    try:
        text = raw_bytes.decode("utf-8-sig")
    except UnicodeDecodeError as err:
        raise ValueError("Upload a valid UTF-8 text file.") from err

    normalized = text.replace("\r\n", "\n").replace("\r", "\n").strip()
    if not normalized:
        raise ValueError("This text file has no extractable text.")
    _check_text_budget(len(normalized))

    escaped = html.escape(normalized)
    body = f"<html><body><pre>{escaped}</pre></body></html>"
    return _render_html_to_pdf(body, mediabox=pymupdf.paper_rect("letter"), margin=44.0)


def _docx_run_to_html(run: ET.Element) -> str:
    parts: list[str] = []
    for child in run:
        tag = _local(child.tag)
        if tag == "t" and child.text:
            parts.append(html.escape(child.text))
        elif tag == "tab":
            parts.append("    ")
        elif tag in ("br", "cr"):
            parts.append("<br/>")
    if not parts:
        return ""
    text_html = "".join(parts)
    rpr = run.find(f"{{{_WORD_NS}}}rPr")
    if rpr is not None:
        bold = rpr.find(f"{{{_WORD_NS}}}b")
        italic = rpr.find(f"{{{_WORD_NS}}}i")
        if bold is not None and bold.attrib.get(f"{{{_WORD_NS}}}val", "1").lower() not in ("0", "false", "off"):
            text_html = f"<strong>{text_html}</strong>"
        if italic is not None and italic.attrib.get(f"{{{_WORD_NS}}}val", "1").lower() not in ("0", "false", "off"):
            text_html = f"<em>{text_html}</em>"
    return text_html


def _docx_paragraph_to_html(p: ET.Element) -> tuple[str, int]:
    inner_parts: list[str] = []
    plain_chars = 0
    for child in p:
        tag = _local(child.tag)
        if tag == "r":
            inner_parts.append(_docx_run_to_html(child))
            for sub in child.iter(f"{{{_WORD_NS}}}t"):
                if sub.text:
                    plain_chars += len(sub.text)
        elif tag == "hyperlink":
            for run in child.findall(f"{{{_WORD_NS}}}r"):
                inner_parts.append(_docx_run_to_html(run))
                for sub in run.iter(f"{{{_WORD_NS}}}t"):
                    if sub.text:
                        plain_chars += len(sub.text)

    content = "".join(inner_parts).strip()
    if not content:
        return "", 0

    ppr = p.find(f"{{{_WORD_NS}}}pPr")
    heading_level: int | None = None
    is_list_item = False
    if ppr is not None:
        style = ppr.find(f"{{{_WORD_NS}}}pStyle")
        if style is not None:
            style_val = style.attrib.get(f"{{{_WORD_NS}}}val", "").lower()
            if style_val == "title":
                heading_level = 1
            elif style_val == "subtitle":
                heading_level = 2
            else:
                m = re.match(r"heading\s*([1-6])", style_val)
                if m:
                    heading_level = int(m.group(1))
        if ppr.find(f"{{{_WORD_NS}}}numPr") is not None:
            is_list_item = True

    if heading_level is not None:
        return f"<h{heading_level}>{content}</h{heading_level}>", plain_chars
    if is_list_item:
        return f"<p style='padding-left:14pt;'>&bull; {content}</p>", plain_chars
    return f"<p>{content}</p>", plain_chars


def _docx_table_to_html(tbl: ET.Element) -> tuple[str, int]:
    rows_html: list[str] = []
    total_chars = 0
    for row in tbl.findall(f"{{{_WORD_NS}}}tr"):
        cells_html: list[str] = []
        for cell in row.findall(f"{{{_WORD_NS}}}tc"):
            cell_parts: list[str] = []
            for p in cell.findall(f"{{{_WORD_NS}}}p"):
                p_html, p_chars = _docx_paragraph_to_html(p)
                total_chars += p_chars
                if p_html:
                    cell_parts.append(p_html)
            cells_html.append(f"<td>{''.join(cell_parts) or '&nbsp;'}</td>")
        if cells_html:
            rows_html.append(f"<tr>{''.join(cells_html)}</tr>")
    if not rows_html:
        return "", 0
    return f"<table><tbody>{''.join(rows_html)}</tbody></table>", total_chars


def _convert_docx_to_pdf(raw_bytes: bytes) -> bytes:
    with _validate_zip_archive(raw_bytes) as archive:
        names = set(archive.namelist())
        if "[Content_Types].xml" not in names or "word/document.xml" not in names:
            raise ValueError("Upload a valid DOCX document.")
        root = _safe_parse_xml(archive.read("word/document.xml"))

    body = root.find(f"{{{_WORD_NS}}}body")
    if body is None:
        raise ValueError("This DOCX document has no body content.")

    blocks: list[str] = []
    total_chars = 0
    for child in body:
        tag = _local(child.tag)
        if tag == "p":
            block_html, chars = _docx_paragraph_to_html(child)
        elif tag == "tbl":
            block_html, chars = _docx_table_to_html(child)
        else:
            continue
        total_chars += chars
        _check_text_budget(total_chars)
        if block_html:
            blocks.append(block_html)

    if total_chars == 0 or not blocks:
        raise ValueError("This DOCX document has no extractable text.")

    html_doc = f"<html><body>{''.join(blocks)}</body></html>"
    return _render_html_to_pdf(html_doc, mediabox=pymupdf.paper_rect("letter"), margin=44.0)


def _pptx_paragraphs_to_html(container: ET.Element, *, as_heading: bool = False) -> tuple[list[str], int]:
    blocks: list[str] = []
    total_chars = 0
    for p in container.findall(f"{{{_DRAW_NS}}}p"):
        runs_html: list[str] = []
        p_chars = 0
        for child in p:
            tag = _local(child.tag)
            if tag == "r":
                t_el = child.find(f"{{{_DRAW_NS}}}t")
                if t_el is None or not t_el.text:
                    continue
                p_chars += len(t_el.text)
                frag = html.escape(t_el.text)
                rpr = child.find(f"{{{_DRAW_NS}}}rPr")
                if rpr is not None:
                    if rpr.attrib.get("b") in ("1", "true"):
                        frag = f"<strong>{frag}</strong>"
                    if rpr.attrib.get("i") in ("1", "true"):
                        frag = f"<em>{frag}</em>"
                runs_html.append(frag)
            elif tag == "br":
                runs_html.append("<br/>")
            elif tag == "fld":
                t_el = child.find(f"{{{_DRAW_NS}}}t")
                if t_el is not None and t_el.text:
                    p_chars += len(t_el.text)
                    runs_html.append(html.escape(t_el.text))

        text_html = "".join(runs_html).strip()
        if not text_html:
            continue
        total_chars += p_chars
        if as_heading:
            blocks.append(f"<h1>{text_html}</h1>")
        else:
            ppr = p.find(f"{{{_DRAW_NS}}}pPr")
            lvl = int(ppr.attrib.get("lvl", "0")) if ppr is not None and ppr.attrib.get("lvl", "").isdigit() else 0
            indent = 10 + min(lvl, 5) * 14
            blocks.append(f"<p style='padding-left:{indent}pt;'>&bull; {text_html}</p>")
    return blocks, total_chars


def _pptx_table_to_html(tbl: ET.Element) -> tuple[str, int]:
    rows_html: list[str] = []
    total_chars = 0
    for row in tbl.findall(f"{{{_DRAW_NS}}}tr"):
        cells_html: list[str] = []
        for cell in row.findall(f"{{{_DRAW_NS}}}tc"):
            tx = cell.find(f"{{{_DRAW_NS}}}txBody")
            if tx is None:
                cells_html.append("<td>&nbsp;</td>")
                continue
            parts: list[str] = []
            for p in tx.findall(f"{{{_DRAW_NS}}}p"):
                texts = [t.text for t in p.iter(f"{{{_DRAW_NS}}}t") if t.text]
                if texts:
                    joined = "".join(texts)
                    total_chars += len(joined)
                    parts.append(html.escape(joined))
            cells_html.append(f"<td>{'<br/>'.join(parts) or '&nbsp;'}</td>")
        if cells_html:
            rows_html.append(f"<tr>{''.join(cells_html)}</tr>")
    if not rows_html:
        return "", 0
    return f"<table><tbody>{''.join(rows_html)}</tbody></table>", total_chars


def _extract_pptx_slide_html(root: ET.Element, slide_num: int, total_slides: int) -> tuple[str, int]:
    title_blocks: list[str] = []
    body_blocks: list[str] = []
    slide_chars = 0

    for node in root.iter():
        tag = _local(node.tag)
        if tag == "sp":
            nv = node.find(f"{{{_PRES_NS}}}nvSpPr/{{{_PRES_NS}}}nvPr/{{{_PRES_NS}}}ph")
            ph_type = nv.attrib.get("type", "") if nv is not None else ""
            is_title = ph_type in ("title", "ctrTitle")
            tx = node.find(f"{{{_PRES_NS}}}txBody")
            if tx is None:
                continue
            parts, chars = _pptx_paragraphs_to_html(tx, as_heading=is_title)
            slide_chars += chars
            if is_title:
                title_blocks.extend(parts)
            else:
                body_blocks.extend(parts)
        elif tag == "tbl":
            tbl_html, chars = _pptx_table_to_html(node)
            slide_chars += chars
            if tbl_html:
                body_blocks.append(tbl_html)

    if not title_blocks and not body_blocks:
        content = f"<p style='color:#666666;'>Slide {slide_num} (no selectable text)</p>"
    else:
        content = "".join(title_blocks) + "".join(body_blocks)

    footer = f"<p class='footer'>Slide {slide_num} of {total_slides}</p>"
    return f"<html><body>{content}{footer}</body></html>", slide_chars


def _convert_pptx_to_pdf(raw_bytes: bytes) -> bytes:
    with _validate_zip_archive(raw_bytes) as archive:
        names = archive.namelist()
        if "[Content_Types].xml" not in names:
            raise ValueError("Upload a valid PPTX presentation.")
        slides = []
        for name in names:
            match = _SLIDE_RE.match(name)
            if match:
                slides.append((int(match.group(1)), name))
        slides.sort(key=lambda pair: pair[0])
        if not slides:
            raise ValueError("This PPTX presentation contains no slides.")
        if len(slides) > config.MAX_PDF_PAGES:
            raise PdfLimitError(f"This presentation exceeds {config.MAX_PDF_PAGES} slides. Split it into smaller files.")

        slide_html_list: list[str] = []
        total_chars = 0
        total_slides = len(slides)
        for display_num, (_, entry_name) in enumerate(slides, start=1):
            root = _safe_parse_xml(archive.read(entry_name))
            slide_html, chars = _extract_pptx_slide_html(root, display_num, total_slides)
            total_chars += chars
            _check_text_budget(total_chars)
            slide_html_list.append(slide_html)

    if total_chars == 0:
        raise ValueError("This PPTX presentation has no extractable text.")

    # Render one landscape PDF page per slide (falling back to smaller font before overflowing).
    mediabox = pymupdf.Rect(0, 0, 792, 612)
    margin = 40.0
    where = pymupdf.Rect(margin, margin, mediabox.width - margin, mediabox.height - margin)

    buffer = io.BytesIO()
    writer = pymupdf.DocumentWriter(buffer)
    page_count = 0

    for slide_html in slide_html_list:
        chosen_font = 11.5
        for candidate in (11.5, 9.8, 8.4):
            css = _BASE_CSS + f"body {{ font-size: {candidate}pt; }} h1 {{ font-size: {candidate + 6}pt; }}"
            probe = pymupdf.Story(html=slide_html, user_css=css)
            more, _ = probe.place(where)
            chosen_font = candidate
            if not more:
                break

        css = _BASE_CSS + f"body {{ font-size: {chosen_font}pt; }} h1 {{ font-size: {chosen_font + 6}pt; }}"
        story = pymupdf.Story(html=slide_html, user_css=css)
        more = 1
        while more:
            page_count += 1
            if page_count > config.MAX_PDF_PAGES:
                writer.close()
                raise PdfLimitError(f"This presentation exceeds {config.MAX_PDF_PAGES} pages when converted to PDF. Split it into smaller files.")
            device = writer.begin_page(mediabox)
            more, _ = story.place(where)
            story.draw(device)
            writer.end_page()

    writer.close()
    return buffer.getvalue()


def convert_document_to_pdf(raw_bytes: bytes, filename: str) -> bytes:
    """Convert .docx, .txt, or .pptx bytes into a selectable-text PDF without OCR."""
    ext = Path(filename or "").suffix.lower()
    if ext == ".txt":
        return _convert_txt_to_pdf(raw_bytes)
    if ext == ".docx":
        return _convert_docx_to_pdf(raw_bytes)
    if ext == ".pptx":
        return _convert_pptx_to_pdf(raw_bytes)
    raise ValueError("Unsupported file type. Upload a PDF, DOCX, TXT, or PPTX file.")
