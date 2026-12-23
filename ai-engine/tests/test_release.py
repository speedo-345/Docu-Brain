import tempfile
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import AsyncMock, patch

import pymupdf

from app.core.llm_manager import GeminiChat
from app.ingestion_pipeline.file_parser import extract_text_from_file, PdfLimitError
from app.core.config import config


class PdfExtractionTests(unittest.TestCase):
    def test_extraction_rejects_page_and_text_budgets(self):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "large.pdf"
            with pymupdf.open() as pdf:
                pdf.new_page().insert_text((72, 72), "First page with searchable text")
                pdf.new_page().insert_text((72, 72), "Second page with searchable text")
                pdf.save(path)
            with patch.object(config, "MAX_PDF_PAGES", 1):
                with self.assertRaisesRegex(PdfLimitError, "exceeds 1 pages"):
                    extract_text_from_file(str(path))
            with patch.object(config, "MAX_PDF_TEXT_CHARS", 10):
                with self.assertRaisesRegex(PdfLimitError, "too much text"):
                    extract_text_from_file(str(path))
    def test_preserves_page_numbers_and_skips_blank_pages(self):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "sample.pdf"
            with pymupdf.open() as pdf:
                pdf.new_page()
                pdf.new_page().insert_text((72, 72), "Portfolio release")
                pdf.save(path)

            pages = extract_text_from_file(str(path))
            self.assertEqual(len(pages), 1)
            self.assertEqual(pages[0].page_content, "Portfolio release")
            self.assertEqual(pages[0].metadata["page_number"], 2)

    def test_rasterized_page_requires_a_searchable_text_layer(self):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "scan.pdf"
            with pymupdf.open() as original, pymupdf.open() as scanned:
                original_page = original.new_page()
                original_page.insert_text((72, 72), "Northwind project")
                page = scanned.new_page()
                page.insert_image(page.rect, pixmap=original_page.get_pixmap())
                scanned.save(path)
            self.assertEqual(extract_text_from_file(str(path)), [])

            with pymupdf.open(path) as scanned:
                scanned[0].insert_text((72, 72), "Northwind project", render_mode=3)
                scanned.saveIncr()
            documents = extract_text_from_file(str(path))
            self.assertEqual([(doc.page_content, doc.metadata["page_number"]) for doc in documents], [
                ("Northwind project", 1)
            ])


class GeminiStreamingTests(unittest.IsolatedAsyncioTestCase):
    async def test_transient_pre_stream_retry_and_no_retry_after_text(self):
        outage = RuntimeError("provider unavailable")
        outage.code = 503
        async def success():
            yield SimpleNamespace(text="Complete answer")
        async def interrupted():
            yield SimpleNamespace(text="Partial")
            raise outage
        models = SimpleNamespace(generate_content_stream=AsyncMock(side_effect=[outage, success()]))
        client = SimpleNamespace(aio=SimpleNamespace(models=models))
        with (
            patch("app.core.llm_manager.config.GEMINI_API_KEY", "test-key"),
            patch("app.core.llm_manager.genai.Client", return_value=client),
        ):
            self.assertEqual([part async for part in GeminiChat().astream("Question")], ["Complete answer"])
            self.assertEqual(models.generate_content_stream.await_count, 2)
            models.generate_content_stream = AsyncMock(return_value=interrupted())
            stream = GeminiChat().astream("Question")
            self.assertEqual(await anext(stream), "Partial")
            with self.assertRaises(RuntimeError):
                await anext(stream)
            self.assertEqual(models.generate_content_stream.await_count, 1)

    async def test_quota_exhaustion_is_not_retried(self):
        quota = RuntimeError("quota")
        quota.code = 429
        models = SimpleNamespace(generate_content_stream=AsyncMock(side_effect=quota))
        client = SimpleNamespace(aio=SimpleNamespace(models=models))
        with (
            patch("app.core.llm_manager.config.GEMINI_API_KEY", "test-key"),
            patch("app.core.llm_manager.genai.Client", return_value=client),
        ):
            with self.assertRaises(RuntimeError):
                await anext(GeminiChat().astream("Question"))
            self.assertEqual(models.generate_content_stream.await_count, 1)
    async def test_closing_gemini_stream_closes_provider_iterator(self):
        closed = False

        async def responses():
            nonlocal closed
            try:
                yield SimpleNamespace(text="Partial")
                yield SimpleNamespace(text="More")
            finally:
                closed = True

        models = SimpleNamespace(generate_content_stream=AsyncMock(return_value=responses()))
        client = SimpleNamespace(aio=SimpleNamespace(models=models))
        with (
            patch("app.core.llm_manager.config.GEMINI_API_KEY", "test-key"),
            patch("app.core.llm_manager.genai.Client", return_value=client),
        ):
            stream = GeminiChat().astream("Question")
            self.assertEqual(await anext(stream), "Partial")
            await stream.aclose()
            self.assertTrue(closed)

    async def test_stream_uses_configured_gemini_model_and_yields_text(self):
        async def responses():
            for text in ("First ", None, "answer"):
                yield SimpleNamespace(text=text)

        models = SimpleNamespace(
            generate_content_stream=AsyncMock(return_value=responses())
        )
        client = SimpleNamespace(aio=SimpleNamespace(models=models))
        with (
            patch("app.core.llm_manager.config.GEMINI_API_KEY", "test-key"),
            patch("app.core.llm_manager.config.GEMINI_MODEL", "test-model"),
            patch("app.core.llm_manager.genai.Client", return_value=client),
        ):
            actual = [text async for text in GeminiChat().astream("Question")]

        self.assertEqual(actual, ["First ", "answer"])
        self.assertEqual(models.generate_content_stream.call_args.kwargs["model"], "test-model")
