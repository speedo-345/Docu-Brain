import pymupdf
from langchain_core.documents import Document
from app.core.config import config


class PdfLimitError(ValueError):
    """A PDF exceeds the supported processing budget."""


def extract_text_from_file(file_path: str) -> list[Document]:
    documents = []
    total_chars = 0
    with pymupdf.open(file_path) as pdf:
        if not pdf.is_pdf:
            raise ValueError("The file is not a PDF.")
        if len(pdf) > config.MAX_PDF_PAGES:
            raise PdfLimitError(f"This PDF exceeds {config.MAX_PDF_PAGES} pages. Split it into smaller PDFs.")
        for page in pdf:
            text = page.get_text("text").strip()
            total_chars += len(text)
            if total_chars > config.MAX_PDF_TEXT_CHARS:
                raise PdfLimitError("This PDF contains too much text to index at once. Split it into smaller PDFs.")
            if text:
                documents.append(Document(page_content=text, metadata={"page_number": page.number + 1}))
    return documents
