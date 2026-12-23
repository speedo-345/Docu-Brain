import unittest
from types import SimpleNamespace
from unittest.mock import patch

from app.core.config import config
from app.core.vectorizer import VectorBrain
from app.retrieval_pipeline import lexical_store as lexical


class CloudProfileTests(unittest.TestCase):
    def test_gemini_embedding_task_and_normalization(self):
        with patch.object(config, "EMBEDDING_PROVIDER", "gemini"), \
             patch.object(config, "EMBEDDING_DIMENSION", 3), \
             patch("google.genai.Client") as client:
            embed = client.return_value.models.embed_content
            embed.return_value = SimpleNamespace(embeddings=[SimpleNamespace(values=[3, 4, 0])])
            brain = VectorBrain()
            self.assertEqual(brain.convert_batch(["text"]), [[0.6, 0.8, 0.0]])
            self.assertEqual(embed.call_args.kwargs["config"].task_type, "RETRIEVAL_DOCUMENT")
            brain.convert_batch(["query"], task_type="RETRIEVAL_QUERY")
            self.assertEqual(embed.call_args.kwargs["config"].task_type, "RETRIEVAL_QUERY")
            embed.return_value = SimpleNamespace(embeddings=[SimpleNamespace(values=[0, 0, 0])])
            with self.assertRaises(ValueError):
                brain.convert_batch(["bad"])

    def test_cloud_lexical_scope_and_delete(self):
        documents = {}

        class Collection:
            def replace_one(self, query, item, upsert=False):
                documents[query["_id"]] = item

            def find(self, query):
                return [row for row in documents.values()
                        if row["owner"] == query["owner"] and row["filename"] in query["filename"]["$in"]]

            def delete_one(self, query):
                documents.pop(query["_id"], None)

        def chunk(text):
            return {"text": text, "metadata": {"page_number": 1, "parent_id": "p", "parent_text": text}}

        with patch.object(config, "LEXICAL_STORAGE", "mongo"), patch.object(lexical, "_mongo_collection", return_value=Collection()):
            lexical.replace_document("alice", "a.pdf", [chunk("OSI security architecture"), chunk("other data")])
            lexical.replace_document("bob", "a.pdf", [chunk("secret security")])
            result = lexical.search("alice", ["a.pdf"], "security architecture", 5)
            self.assertEqual([r["text"] for r in result], ["OSI security architecture"])
            self.assertEqual(len(lexical.front_matter("alice", "a.pdf")), 1)
            lexical.delete_document("alice", "a.pdf")
            self.assertEqual(lexical.search("alice", ["a.pdf"], "security", 5), [])
            self.assertEqual(len(lexical.search("bob", ["a.pdf"], "security", 5)), 1)

