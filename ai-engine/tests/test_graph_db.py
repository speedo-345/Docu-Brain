import asyncio
import unittest
from types import SimpleNamespace
from unittest.mock import AsyncMock, MagicMock, patch

from app.core.graph_db import GraphDBManager


class GraphDatabaseTests(unittest.IsolatedAsyncioTestCase):
    async def test_extract_uses_the_original_passage_and_page(self):
        manager = GraphDBManager()
        client = MagicMock()
        generate = AsyncMock(return_value=SimpleNamespace(text="""[
            {"source": 0, "head": "Northwind", "relation": "supplies", "tail": "Prism"},
            {"source": 0, "head": "Invented entity", "relation": "uses", "tail": "Prism"},
            {"source": 9, "head": "Northwind", "relation": "supplies", "tail": "Prism"}
        ]"""))
        client.aio.__aenter__.return_value = SimpleNamespace(
            models=SimpleNamespace(generate_content=generate)
        )
        chunk = {"metadata": {
            "parent_id": "p1", "page_number": 7, "parent_text": "Northwind supplies Prism."
        }}
        with patch("app.core.graph_db.genai.Client", return_value=client), patch(
            "app.core.graph_db.config.GEMINI_API_KEY", "test"
        ):
            results = await manager.extract([chunk, chunk])
        generate.assert_awaited_once()
        self.assertEqual(results, [{
            "head": "northwind", "tail": "prism", "kind": "supplies",
            "source": 0, "page": 7, "text": "Northwind supplies Prism.",
        }])

    async def test_related_passages_is_scoped_and_times_out(self):
        manager = GraphDBManager()
        driver = MagicMock()
        session = driver.session.return_value.__aenter__.return_value
        session.run = AsyncMock(return_value=SimpleNamespace(data=AsyncMock(return_value=[
            {"filename": "projects.pdf", "page": 2, "text": "Prism is used in Cedar."}
        ])))
        manager.driver = driver
        documents = ("suppliers.pdf", "projects.pdf")
        rows = await manager.related_passages("Where is Northwind's component used?", "owner", documents, "suppliers.pdf")
        self.assertEqual(rows[0]["page"], 2)
        query = session.run.await_args.args[0]
        self.assertIn("edge.doc_id IN $documents", query.text)
        self.assertIn("node.user_id = $user_id", query.text)
        self.assertEqual(session.run.await_args.kwargs, {
            "user_id": "owner", "documents": list(documents),
            "active_filename": "suppliers.pdf", "question": " where is northwind s component used ",
        })

        async def stalled_query(*_args, **_params):
            await asyncio.Event().wait()

        session.run.side_effect = stalled_query
        with patch("app.core.graph_db.GRAPH_READ_SECONDS", 0.01):
            rows = await manager.related_passages("Northwind", "owner", documents, "suppliers.pdf")
        self.assertEqual(rows, [])
