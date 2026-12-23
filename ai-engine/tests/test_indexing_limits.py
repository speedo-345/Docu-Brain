import importlib
import sys
import threading
import types
import unittest
from concurrent.futures import ThreadPoolExecutor
from unittest.mock import Mock, patch

from langchain_core.documents import Document
from app.core.config import config
from app.ingestion_pipeline.file_parser import PdfLimitError


class VectorizerLimitsTests(unittest.TestCase):
    def make_brain(self):
        sentence_transformers = types.ModuleType("sentence_transformers")
        model = Mock()
        sentence_transformers.SentenceTransformer = Mock(return_value=model)
        with patch.dict(sys.modules, {"sentence_transformers": sentence_transformers}):
            module = importlib.import_module("app.core.vectorizer")
            return module.VectorBrain(), model

    def test_real_splitter_stops_at_chunk_budget(self):
        brain, _ = self.make_brain()
        with patch.object(config, "MAX_PDF_CHUNKS", 1):
            with self.assertRaisesRegex(PdfLimitError, "too many chunks"):
                brain.split_documents([Document(page_content="A searchable paragraph. " * 100)])

    def test_embedding_calls_share_one_model_slot(self):
        brain, model = self.make_brain()
        entered = threading.Event()
        second_entered = threading.Event()
        release = threading.Event()
        calls = []

        def encode(texts, **options):
            calls.append(options["batch_size"])
            if len(calls) == 1:
                entered.set()
                if not release.wait(2):
                    raise RuntimeError("Test did not release the model")
            else:
                second_entered.set()
            return types.SimpleNamespace(tolist=lambda: [[0.5, 0.5]])

        model.encode.side_effect = encode
        with ThreadPoolExecutor(max_workers=2) as pool:
            first = pool.submit(brain.convert_batch, ["PDF chunk"])
            try:
                self.assertTrue(entered.wait(1))
                second = pool.submit(brain.convert_batch, ["Chat question"])
                self.assertFalse(second_entered.wait(0.1))
            finally:
                release.set()
            self.assertEqual(first.result(timeout=1), [[0.5, 0.5]])
            self.assertEqual(second.result(timeout=1), [[0.5, 0.5]])
            self.assertEqual(calls, [config.EMBEDDING_BATCH_SIZE] * 2)
