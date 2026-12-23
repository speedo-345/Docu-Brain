import json
import tempfile
import unittest
from pathlib import Path
from unittest.mock import AsyncMock, Mock, patch

from app.core.config import config
from app.retrieval_pipeline import lexical_store
from app.retrieval_pipeline.query_planner import plan_queries
from app.retrieval_pipeline.citation_verifier import verify_citations
from app.retrieval_pipeline.ranker import fuse_rankings


def chunk(text, page, parent):
    return {"text": text, "metadata": {"page_number": page, "parent_id": parent, "parent_text": text}}


class LexicalTests(unittest.TestCase):
    def test_document_scoped_typos_and_front_matter(self):
        with tempfile.TemporaryDirectory() as directory, patch.object(config, "LEXICAL_DB_PATH", str(Path(directory) / "fts.db")):
            lexical_store.replace_document("alice", "course.pdf", [
                chunk("Cryptography and Network Security\nDr. Shivangi Shukla\nAssistant Professor\nIIIT Pune", 1, "cover"),
                chunk("OSI Security Architecture defines security services and mechanisms.", 14, "osi"),
                chunk("Threat is a possible danger exploiting a vulnerability.", 16, "threat")
            ])
            lexical_store.replace_document("bob", "course.pdf", [chunk("ISI security professor secret", 1, "other")])
            self.assertEqual(lexical_store.recover_query("alice", "course.pdf", "what is ISI security"), "what is OSI security")
            self.assertEqual(lexical_store.recover_query("alice", "course.pdf", "what is the name f the porfessor"), "what is the name f the professor")
            self.assertEqual(lexical_store.recover_query("alice", "course.pdf", "what is the college name"), "what is the college name")
            cover = lexical_store.front_matter("alice", "course.pdf")
            self.assertEqual(len(cover), 1)
            self.assertIn("IIIT Pune", cover[0]["parent_text"])
            self.assertNotIn("secret", cover[0]["parent_text"])
    def test_scope_replace_delete_and_literal_fts_query(self):
        with tempfile.TemporaryDirectory() as directory, patch.object(config, "LEXICAL_DB_PATH", str(Path(directory) / "fts.db")):
            lexical_store.replace_document("alice", "a.pdf", [chunk("RSA modulus encryption", 1, "p1")])
            lexical_store.replace_document("bob", "a.pdf", [chunk("RSA private secret", 2, "p2")])
            lexical_store.replace_document("alice", "b.pdf", [chunk("RSA another document", 3, "p3")])
            hits = lexical_store.search("alice", ("a.pdf",), 'RSA " OR *', 10)
            self.assertEqual([h["page_number"] for h in hits], ["1"])
            lexical_store.replace_document("alice", "a.pdf", [chunk("Vigenere tableau", 4, "p4")])
            self.assertEqual(lexical_store.search("alice", ("a.pdf",), "RSA", 10), [])
            self.assertEqual(len(lexical_store.search("alice", ("a.pdf",), "Vigenere", 10)), 1)
            lexical_store.delete_document("alice", "a.pdf")
            self.assertEqual(lexical_store.search("alice", ("a.pdf",), "Vigenere", 10), [])
            self.assertEqual(len(lexical_store.search("bob", ("a.pdf",), "RSA", 10)), 1)

    def test_fusion_rewards_agreement_and_keeps_second_topic(self):
        def meta(page):
            return {"filename": "a.pdf", "parent_id": str(page), "page_number": page, "text": f"page {page}"}
        a, b, c, d = map(meta, range(1, 5))
        ranked = fuse_rankings([([a, b, b, c], [b]), ([d, c], [d])], "a.pdf", (), 2)
        self.assertEqual({m["page_number"] for _, m in ranked[:2]}, {2, 4})


class ModelTests(unittest.IsolatedAsyncioTestCase):
    async def test_decomposition_and_fallback(self):
        model = Mock(ainvoke=AsyncMock(return_value='["What is RSA?", "What is AES?"]'))
        original = "Compare RSA and AES"
        self.assertEqual(await plan_queries(original, model), [original, "What is RSA?", "What is AES?"])
        self.assertEqual(await plan_queries("What is RSA?", model), ["What is RSA?"])
        model.ainvoke.assert_awaited_once()
        model.ainvoke.return_value = "not JSON"
        self.assertEqual(await plan_queries(original, model), [original])

    async def test_citation_checks_claim_support_and_unknown_ids(self):
        evidence = [{"citation_id": "S1", "text": "RSA uses public keys."}]
        model = Mock(ainvoke=AsyncMock(return_value=json.dumps({"status": "partial", "issues": ["The passage does not establish the key size."]})))
        result = await verify_citations("RSA uses public keys of 3 bits [S1].", evidence, model)
        self.assertEqual(result["status"], "partial")
        self.assertIn("EXACT passage", model.ainvoke.call_args.args[0])
        self.assertEqual((await verify_citations("Wrong source [S9].", evidence, model))["status"], "unsupported")
        model.ainvoke.assert_awaited_once()
        model.ainvoke.side_effect = RuntimeError()
        self.assertEqual((await verify_citations("RSA uses public keys [S1].", evidence, model))["status"], "unavailable")

