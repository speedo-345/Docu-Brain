import asyncio
import importlib
import io
import json
import sys
import types
import threading
import tempfile
from pathlib import Path
import unittest
from unittest.mock import AsyncMock, Mock, patch

from fastapi.testclient import TestClient
from httpx import ASGITransport, AsyncClient


class VectorStore:
    def __init__(self):
        self.records = {}

    def describe_index_stats(self, **kwargs):
        assert kwargs["_request_timeout"] == 2.0
        return {"dimension": 384}

    def query(self, *, namespace, filter, **kwargs):
        assert namespace == "owner"
        if "$and" in filter:
            return {"matches": self.stale_records(filter)}
        condition = filter["filename"]
        filenames = [condition["$eq"]] if "$eq" in condition else condition["$in"]
        return {"matches": [match for filename in filenames for match in self.records.get(filename, [])]}

    def delete(self, *, filter, namespace):
        assert namespace == "owner"
        if "$and" in filter:
            filename = filter["$and"][0]["filename"]["$eq"]
            stale = self.stale_records(filter)
            self.records[filename] = [record for record in self.records.get(filename, []) if record not in stale]
            return
        self.records.pop(filter["filename"]["$eq"], None)

    def stale_records(self, filter):
        filename = filter["$and"][0]["filename"]["$eq"]
        run = filter["$and"][1]["$or"][0]["indexing_run"]["$ne"]
        return [record for record in self.records.get(filename, [])
                if record["metadata"].get("indexing_run") != run]

    def upsert(self, *, vectors, namespace):
        assert namespace == "owner"
        for vector in vectors:
            records = self.records.setdefault(vector["metadata"]["filename"], [])
            records[:] = [record for record in records if record.get("id") != vector["id"]]
            records.append(vector)

    def fetch(self, *, ids, namespace):
        assert namespace == "owner"
        return {"vectors": {record["id"]: record for records in self.records.values()
                            for record in records if record.get("id") in ids}}


store = VectorStore()
pinecone = types.ModuleType("pinecone")
pinecone.Pinecone = Mock(return_value=Mock(
    list_indexes=Mock(return_value=Mock(names=Mock(return_value=["docubrain-index"]))),
    Index=Mock(return_value=store),
))
pinecone.ServerlessSpec = Mock()
vectorizer = types.ModuleType("app.core.vectorizer")
vectorizer.VectorBrain = Mock(return_value=Mock(convert_batch=Mock(return_value=[[0.5, 0.5]])))
graph = types.ModuleType("app.core.graph_db")
graph.graph_db = Mock(enabled=False, close=AsyncMock())
with patch.dict(sys.modules, {
    "pinecone": pinecone, "app.core.vectorizer": vectorizer, "app.core.graph_db": graph
}), patch.dict("os.environ", {"PINECONE_INDEX_NAME": "docubrain-index"}):
    engine = importlib.import_module("app.main")
    vector_database = importlib.import_module("app.core.database")
    debate_orchestrator = importlib.import_module("app.debate.orchestrator")


def search_events(client, filename, text="What is the launch color?"):
    response = client.post("/search", json={
        "filename": filename, "user_id": "owner", "text": text
    })
    response.raise_for_status()
    return [json.loads(line.removeprefix("data: ")) for line in response.text.splitlines() if line]


class DocumentLifecycleTests(unittest.TestCase):
    def setUp(self):
        engine._processing_status.clear()
        store.records = {
            "first.pdf": [{"score": 0.84, "metadata": {
                "filename": "first.pdf", "text": "The schedule starts on Monday.", "page_number": 1
            }}],
            "second.pdf": [{"score": 0.93, "metadata": {
                "filename": "second.pdf", "text": "The launch color is cobalt blue.", "page_number": 2
            }}],
        }

    def test_search_abstains_when_only_another_pdf_has_the_answer(self):
        class Gemini:
            async def ainvoke(self, prompt):
                if "[PDF EXCERPTS]" not in prompt:
                    return "NO"
                if "cobalt blue" in prompt:
                    assert "starts on Monday" not in prompt
                    return "ANSWER"
                assert "starts on Monday" in prompt
                return "INSUFFICIENT"

            async def astream(self, prompt):
                assert "cobalt blue" in prompt
                assert "Page 2" in prompt
                yield "The launch color is cobalt blue."

        with TestClient(engine.app) as client, patch.object(engine.LLMManager, "get_llm", return_value=Gemini()):
            missing = search_events(client, "first.pdf")
            found = search_events(client, "second.pdf")

        self.assertEqual(missing, [
            {"type": "results", "data": []},
            {"type": "token", "data": engine.INSUFFICIENT_EVIDENCE},
            {"type": "done"}
        ])
        self.assertEqual([(item["filename"], item["page"]) for item in found[0]["data"]], [("second.pdf", 2)])
        self.assertEqual(found[1]["data"], "The launch color is cobalt blue.")
        self.assertEqual(found[-1], {"type": "done"})

    def test_hybrid_multi_question_room_and_verifier_end_to_end(self):
        # Use the module references held by the engine loaded inside the
        # test module's dependency-mocking context.
        lexical_store = engine.smart_search.__globals__["lexical_store"]
        store.records = {"first.pdf": [
            {"score": 0.9, "metadata": {"filename": "first.pdf", "page_number": 30,
                "text": "Monoalphabetic substitution uses a fixed mapping."}}
        ]}
        planned = ["Explain monoalphabetic cipher", "Explain polyalphabetic cipher"]
        calls = []
        class Model:
            async def ainvoke(self, prompt):
                if prompt.startswith("Split the user question"):
                    return json.dumps(planned)
                if prompt.startswith("Check whether the PDF excerpts"):
                    return "ANSWER"
                if prompt.startswith("You are an evidence auditor"):
                    calls.append(prompt)
                    return '{"status":"supported","issues":[]}'
                return "NO"
            async def astream(self, prompt):
                assert "Fixed mapping" in prompt or "fixed mapping" in prompt
                assert "Varying substitution" in prompt
                assert "PRIVATE OUTSIDE ROOM" not in prompt
                assert "PRIVATE OTHER OWNER" not in prompt
                yield "Monoalphabetic uses one mapping [S1]. Polyalphabetic varies the mapping [S2]."
        def passage(text, page):
            return {"text": text, "metadata": {"page_number": page, "parent_id": str(page), "parent_text": text}}
        with tempfile.TemporaryDirectory() as tmp, patch.object(engine.config, "LEXICAL_DB_PATH", str(Path(tmp) / "fts.db")), \
                patch.object(engine.config, "RAG_HYBRID_ENABLED", True), patch.object(engine.config, "RAG_DECOMPOSITION_ENABLED", True), \
                TestClient(engine.app) as client, patch.object(engine.LLMManager, "get_llm", return_value=Model()):
            lexical_store.replace_document("owner", "second.pdf", [passage("Polyalphabetic cipher uses Varying substitution", 38)])
            lexical_store.replace_document("owner", "outside.pdf", [passage("Polyalphabetic cipher PRIVATE OUTSIDE ROOM", 9)])
            lexical_store.replace_document("another-owner", "second.pdf", [passage("Polyalphabetic cipher PRIVATE OTHER OWNER", 10)])
            self.assertEqual(len(lexical_store.search("owner", ("first.pdf", "second.pdf"), planned[1], 7)), 1)
            with patch.object(engine.brain, "convert_batch", side_effect=lambda texts: [[0.5, 0.5] for _ in texts]) as embed:
                response = client.post("/search", json={
                    "filename": "first.pdf", "user_id": "owner",
                    "text": "Compare monoalphabetic and polyalphabetic ciphers",
                    "room_documents": {"first.pdf": "Cryptography", "second.pdf": "Supplement"}
                })
                response.raise_for_status()
                embed.assert_called_once_with(["Compare monoalphabetic and polyalphabetic ciphers", *planned])
            events = [json.loads(line.removeprefix("data: ")) for line in response.text.splitlines() if line]
            self.assertEqual([(r["filename"], r["page"]) for r in events[0]["data"]], [("first.pdf", 30), ("second.pdf", 38)])
            self.assertEqual(events[-2], {"type": "citation_verification", "data": {"status": "supported", "issues": []}})
            self.assertEqual(events[-1], {"type": "done"})
            self.assertEqual(len(calls), 1)
            self.assertIn("Varying substitution", calls[0])

    def test_real_pdf_title_and_typo_queries_reach_relevant_evidence(self):
        lexical_store = engine.smart_search.__globals__["lexical_store"]
        def passage(text, page):
            return {"text": text, "metadata": {"page_number": page, "parent_id": str(page), "parent_text": text}}
        store.records = {"first.pdf": []}
        class Model:
            async def ainvoke(self, prompt):
                if prompt.startswith("Check whether"):
                    return "ANSWER"
                return '{"status":"supported","issues":[]}'
            async def astream(self, prompt):
                if "ISI security" in prompt.split("Question:")[-1]:
                    assert "OSI Security Architecture" in prompt
                    yield "If you mean OSI Security Architecture, it defines security services and mechanisms [S1]."
                else:
                    assert "Dr. Shivangi Shukla" in prompt and "IIIT Pune" in prompt
                    yield "Dr. Shivangi Shukla, IIIT Pune [S1]."
        with tempfile.TemporaryDirectory() as tmp, patch.object(engine.config, "LEXICAL_DB_PATH", str(Path(tmp) / "fts.db")), \
                patch.object(engine.config, "RAG_HYBRID_ENABLED", True), TestClient(engine.app) as client, \
                patch.object(engine.LLMManager, "get_llm", return_value=Model()), \
                patch.object(engine.brain, "convert_batch", side_effect=lambda texts: [[0.5, 0.5] for _ in texts]):
            lexical_store.replace_document("owner", "first.pdf", [
                passage("Dr. Shivangi Shukla\nAssistant Professor\nIIIT Pune", 1),
                passage("OSI Security Architecture defines security services and mechanisms within the OSI model.", 14),
                passage("Threat is a possible danger that exploits a vulnerability.", 16)
            ])
            for question, page in [
                ("what is the name f the porfessor", 1),
                ("what is the college name", 1),
                ("what is ISI security", 14),
            ]:
                with self.subTest(question=question):
                    events = search_events(client, "first.pdf", question)
                    self.assertEqual(events[0]["data"][0]["page"], page)
                    self.assertEqual(events[-2]["type"], "citation_verification")
                    self.assertEqual(events[-1]["type"], "done")

    def test_readiness_reports_vector_failure_and_recovery_without_calling_gemini(self):
        with TestClient(engine.app) as client, patch.object(engine.config, "GEMINI_API_KEY", "test"), \
                patch.object(engine.config, "MODEL_PROVIDER", "gemini"), \
                patch.object(engine.LLMManager, "get_llm", side_effect=AssertionError("Readiness must not generate")):
            self.assertEqual(client.get("/ready").status_code, 200)
            with patch.object(store, "describe_index_stats", side_effect=RuntimeError("private details")):
                response = client.get("/ready")
                self.assertEqual(response.status_code, 503)
                self.assertEqual(response.json()["checks"]["vector_store"], "unavailable")
                self.assertNotIn("private details", response.text)
                self.assertEqual(client.get("/health").status_code, 200)
            with patch.object(store, "describe_index_stats", return_value={"dimension": 768}):
                self.assertEqual(client.get("/ready").status_code, 503)
            with patch.object(engine.config, "GEMINI_API_KEY", ""):
                response = client.get("/ready")
                self.assertEqual(response.status_code, 503)
                self.assertEqual(response.json()["checks"]["model_configuration"], "unavailable")
            self.assertEqual(client.get("/ready").status_code, 200)

    def test_retrieval_provides_the_matched_excerpt_and_only_real_page_numbers(self):
        store.records = {"first.pdf": [
            {"score": 0.99, "metadata": {"filename": "first.pdf", "text": "Uncitable summary", "page_number": "Multiple"}},
            {"score": 0.93, "metadata": {"filename": "first.pdf", "text": "The delivery fee is $12.",
                "parent_text": "General introduction. The delivery fee is $12.", "page_number": 4.0}},
        ]}
        class Model:
            async def ainvoke(self, prompt):
                return "ANSWER" if "[PDF EXCERPTS]" in prompt else "NO"

            async def astream(self, prompt):
                assert "[S1] Page 4" in prompt
                assert "Uncitable summary" not in prompt
                yield "The delivery fee is $12. [S1]"

        with TestClient(engine.app) as client, patch.object(engine.LLMManager, "get_llm", return_value=Model()):
            events = search_events(client, "first.pdf", "What is the delivery fee?")
        evidence = events[0]["data"]
        self.assertEqual(len(evidence), 1)
        self.assertEqual(evidence[0]["citation_id"], "S1")
        self.assertEqual(evidence[0]["page"], 4)
        self.assertEqual(evidence[0]["snippet"], "The delivery fee is $12.")
        self.assertIn("[S1]", events[1]["data"])

    def test_unavailable_or_invalid_evidence_classifier_does_not_generate_an_answer(self):
        for classifier in (AsyncMock(side_effect=RuntimeError("provider unavailable")),
                           AsyncMock(return_value="Unexpected response")):
            model = Mock(ainvoke=classifier)
            with TestClient(engine.app) as client, patch.object(engine.LLMManager, "get_llm", return_value=model):
                response = client.post("/search", json={"filename": "first.pdf", "user_id": "owner", "text": "Question"})
                self.assertEqual(response.status_code, 502)
                self.assertEqual(response.json()["error"], "Could not verify document evidence.")
                model.astream.assert_not_called()

    def test_provider_quota_is_actionable_and_concept_question_skips_chart_call(self):
        error = RuntimeError("private provider detail")
        error.code = 429
        with TestClient(engine.app) as client:
            model = Mock(ainvoke=AsyncMock(side_effect=error))
            with patch.object(engine.LLMManager, "get_llm", return_value=model):
                response = client.post("/search", json={"filename": "first.pdf", "user_id": "owner", "text": "What is the schedule?"})
                self.assertEqual(response.status_code, 429)
                self.assertEqual(response.headers["Retry-After"], "60")
                self.assertNotIn("private provider detail", response.text)
                model.astream.assert_not_called()
            prompts = []
            class Model:
                async def ainvoke(self, prompt):
                    prompts.append(prompt)
                    if prompt.startswith("Check whether"):
                        return "ANSWER"
                    return '{"status":"supported","issues":[]}'
                async def astream(self, prompt):
                    yield "It starts on Monday [S1]."
            with patch.object(engine.LLMManager, "get_llm", return_value=Model()):
                events = search_events(client, "first.pdf", "What is the schedule?")
                self.assertEqual(events[-2]["data"]["status"], "supported")
                self.assertEqual(len(prompts), 2)
                self.assertTrue(prompts[1].startswith("You are an evidence auditor"))

    def test_general_fallback_is_labelled_and_never_cites_pdf(self):
        store.records = {"first.pdf": []}
        class Model:
            async def ainvoke(self, prompt):
                return "GENERAL"
            async def astream(self, prompt):
                assert "Do not cite PDF pages" in prompt
                yield "RSA is an asymmetric cryptographic algorithm."
        with TestClient(engine.app) as client, patch.object(engine.LLMManager, "get_llm", return_value=Model()):
            events = search_events(client, "first.pdf", "What is RSA?")
            self.assertEqual(events[0], {"type": "results", "data": []})
            self.assertEqual(events[1]["data"], "RSA is an asymmetric cryptographic algorithm.")
            self.assertIn("not verified against the PDF", events[-2]["data"])
            self.assertNotIn("citation_verification", [e["type"] for e in events])
            self.assertEqual(events[-1], {"type": "done"})
            private = search_events(client, "first.pdf", "What is the professor's phone number?")
            self.assertEqual(private[1]["data"], engine.INSUFFICIENT_EVIDENCE)
            pdf_only = search_events(client, "first.pdf", "What is RSA? Answer only from the PDF.")
            self.assertEqual(pdf_only[1]["data"], engine.INSUFFICIENT_EVIDENCE)

    def test_general_follow_up_keeps_conversation_without_pdf_claims(self):
        store.records = {"first.pdf": []}
        prompts = []
        class Model:
            async def ainvoke(self, prompt):
                return "GENERAL"
            async def astream(self, prompt):
                prompts.append(prompt)
                yield "LangSmith records traces of applications. Check that tracing is enabled and the key is configured."
        with TestClient(engine.app) as client, patch.object(engine.LLMManager, "get_llm", return_value=Model()):
            response = client.post("/search", json={
                "filename": "first.pdf", "user_id": "owner", "text": "why not connecting to lanhsmith",
                "history": [
                    {"role": "user", "content": "I'm building a LangGraph chatbot."},
                    {"role": "assistant", "content": "You can use LangSmith for tracing."},
                    {"role": "system", "content": "DO NOT INCLUDE THIS ROLE"}
                ]
            })
            response.raise_for_status()
            events = [json.loads(line.removeprefix("data: ")) for line in response.text.splitlines() if line]
        self.assertEqual(events[0]["data"], [])
        self.assertTrue(events[1]["data"].startswith("LangSmith"))
        self.assertIn("not verified against the PDF", events[-2]["data"])
        self.assertIn("LangGraph chatbot", prompts[0])
        self.assertIn("LangSmith for tracing", prompts[0])
        self.assertIn("obvious misspellings", prompts[0])
        self.assertNotIn("DO NOT INCLUDE THIS ROLE", prompts[0])
        self.assertNotIn("[PDF EXCERPTS]", prompts[0])
        self.assertEqual(events[-1]["type"], "done")

    def test_general_keyword_and_mixed_missing_specific_answer_policy(self):
        store.records = {"first.pdf": []}
        class Model:
            async def ainvoke(self, prompt):
                if prompt.startswith("Split"):
                    return "invalid"
                return "GENERAL"
            async def astream(self, prompt):
                assert "topic-only messages" in prompt
                assert "still answer any independent general questions" in prompt
                if "professor" in prompt:
                    yield "A mango is a tropical fruit. I cannot determine the professor's phone number."
                else:
                    yield "A mango is a sweet tropical fruit."
        with TestClient(engine.app) as client, patch.object(engine.LLMManager, "get_llm", return_value=Model()):
            single = search_events(client, "first.pdf", "mango")
            mixed = search_events(client, "first.pdf", "What is a mango? What is the professor's phone number?")
        self.assertIn("tropical fruit", single[1]["data"])
        self.assertIn("cannot determine", mixed[1]["data"])
        self.assertEqual(mixed[0]["data"], [])
        self.assertEqual(mixed[-1]["type"], "done")

    def test_broadened_retrieval_finds_document_evidence_before_general_fallback(self):
        store.records = {"first.pdf": [
            {"score": 0.95, "metadata": {"filename": "first.pdf", "page_number": 1, "text": "Introduction"}},
            {"score": 0.80, "metadata": {"filename": "first.pdf", "page_number": 14, "text": "OSI architecture defines security services."}},
        ]}
        decisions = []
        class Model:
            async def ainvoke(self, prompt):
                if prompt.startswith("Check whether"):
                    result = "ANSWER" if "OSI architecture defines" in prompt else "GENERAL"
                    decisions.append(result)
                    return result
                return '{"status":"supported","issues":[]}'
            async def astream(self, prompt):
                assert "OSI architecture defines" in prompt
                yield "OSI architecture defines security services [S2]."
        with TestClient(engine.app) as client, patch.object(engine.LLMManager, "get_llm", return_value=Model()):
            response = client.post("/search", json={"filename": "first.pdf", "user_id": "owner", "text": "What is OSI?", "top_k": 1})
            response.raise_for_status()
            events = [json.loads(line.removeprefix("data: ")) for line in response.text.splitlines() if line]
            self.assertEqual(decisions, ["GENERAL", "ANSWER"])
            self.assertEqual(events[0]["data"][1]["page"], 14)
            self.assertEqual(events[-1], {"type": "done"})

    def test_mixed_supported_general_and_missing_specific_fact_policy(self):
        store.records = {"first.pdf": [
            {"score": 0.95, "metadata": {"filename": "first.pdf", "page_number": 1,
                "text": "Dr. Shivangi Shukla\nAssistant Professor\nIIIT Pune"}},
            {"score": 0.88, "metadata": {"filename": "first.pdf", "page_number": 14,
                "text": "OSI Security Architecture defines security services and mechanisms."}},
        ]}
        class Model:
            async def ainvoke(self, prompt):
                if prompt.startswith("Split"):
                    return "invalid"  # planner falls back to the original question
                if prompt.startswith("Check whether"):
                    assert "EVEN IF another unsupported part" in prompt
                    return "PARTIAL"
                assert "General explanation (not verified against the PDF)" in prompt
                return '{"status":"supported","issues":[]}'
            async def astream(self, prompt):
                assert "abbreviated name or initials on the title page are a valid answer" in prompt
                assert "Do not refuse the general concept just because a different part" in prompt
                yield ("1. IIIT Pune [S1].\n2. If you mean OSI, it defines services and mechanisms [S2].\n"
                       "## General explanation (not verified against the PDF)\n3. Proof of work requires computational effort.\n"
                       "4. The professor's phone number could not be located.")
        with TestClient(engine.app) as client, patch.object(engine.LLMManager, "get_llm", return_value=Model()):
            events = search_events(client, "first.pdf",
                "1. What is the college name? 2. What is ISI security? 3. What is blockchain proof of work? 4. What is the professor's personal phone number?")
        self.assertEqual(events[-2]["data"]["status"], "supported")
        self.assertEqual(events[-1], {"type": "done"})

    def test_partial_evidence_answers_supported_subquestions_without_debate(self):
        store.records = {"first.pdf": [
            {"score": 0.95, "metadata": {"filename": "first.pdf", "page_number": 4,
                "text": "A substitution cipher uses a fixed mapping of letters."}},
        ]}

        class Model:
            async def ainvoke(self, prompt):
                if "[PDF EXCERPTS]" in prompt:
                    assert "PARTIAL" in prompt
                    assert "Ordinary explanations, worked examples, and factual comparisons" in prompt
                    return "PARTIAL"
                return "NO"

            async def astream(self, prompt):
                assert "address each subquestion separately" in prompt
                assert "which parts the excerpts cannot answer" in prompt
                assert "clearly labelled illustrative example" in prompt
                assert "cite only evidence actually used" in prompt
                yield "A substitution cipher uses a fixed letter mapping [S1]. The excerpt does not explain RSA."

        with TestClient(engine.app) as client, patch.object(engine.LLMManager, "get_llm", return_value=Model()):
            events = search_events(client, "first.pdf", "Explain substitution ciphers and RSA.")
        self.assertEqual([event["type"] for event in events], ["results", "token", "citation_verification", "done"])
        self.assertEqual(events[2]["data"]["status"], "unavailable")
        self.assertIn("[S1]", events[1]["data"])
        self.assertIn("does not explain RSA", events[1]["data"])

    def test_referential_follow_up_uses_previous_question_not_assistant_claims(self):
        history = [
            {"role": "user", "content": "Explain monoalphabetic ciphers."},
            {"role": "assistant", "content": "Unverified earlier answer."},
        ]
        rewrite = engine.contextualize_retrieval_query
        self.assertEqual(
            rewrite("How does it work?", history),
            "How does it work?\nPrevious question: Explain monoalphabetic ciphers.",
        )
        self.assertIn("monoalphabetic", rewrite("Give an example", history))
        self.assertEqual(rewrite("Explain RSA", history), "Explain RSA")
        self.assertEqual(rewrite("Why?", []), "Why?")
        self.assertNotIn("Unverified", rewrite("Why?", history))
        self.assertIn("Previous question: Explain monoalphabetic ciphers.", rewrite(
            "Compare both ciphers and explain why frequency analysis works on the first.", history))

    def test_no_matching_vectors_refuses_specific_fact_and_deletion_can_be_retried(self):
        params = {"filename": "second.pdf", "user_id": "owner"}
        with TestClient(engine.app) as client:
            key = (params["user_id"], params["filename"])
            engine._active_document_operations.add(key)
            try:
                self.assertEqual(client.post("/delete", json=params).status_code, 409)
            finally:
                engine._active_document_operations.remove(key)

            with patch.object(store, "delete", side_effect=RuntimeError("unavailable")):
                self.assertEqual(client.post("/delete", json=params).status_code, 502)
                self.assertIn("second.pdf", store.records)

            self.assertEqual(client.post("/delete", json=params).json(), {"status": "deleted"})
            self.assertEqual(client.post("/delete", json=params).json(), {"status": "deleted"})
            model = Mock(ainvoke=AsyncMock(return_value="INSUFFICIENT"))
            with patch.object(engine.LLMManager, "get_llm", return_value=model):
                self.assertEqual(search_events(client, "second.pdf")[1]["data"], engine.INSUFFICIENT_EVIDENCE)
                model.astream.assert_not_called()
            self.assertIn("first.pdf", store.records)

    def test_reindex_uses_stable_vector_ids(self):
        first = vector_database.assign_chunk_ids("first.pdf", [{}, {}])
        retry = vector_database.assign_chunk_ids("first.pdf", [{}, {}])
        self.assertEqual(first, retry)
        self.assertNotEqual(first[0]["id"], first[1]["id"])

    def test_partial_write_and_restart_rebuild_exact_document(self):
        filename = "first.pdf"
        chunks = [{"text": f"Page {i}", "metadata": {"page_number": i + 1}} for i in range(101)]
        vectors = [[0.5, 0.5]] * len(chunks)
        store.records[filename].append({
            "id": "obsolete-summary", "metadata": {"filename": filename, "text": "Old"}
        })
        peer_records = list(store.records["second.pdf"])
        original_upsert = store.upsert
        calls = 0

        def fail_second_batch(**kwargs):
            nonlocal calls
            calls += 1
            if calls == 2:
                raise RuntimeError("Interrupted write")
            original_upsert(**kwargs)

        with TestClient(engine.app) as client, patch.object(engine, "extract_text_from_file", return_value=[object()]), \
                patch.object(engine.brain, "split_documents", return_value=chunks), \
                patch.object(engine.brain, "convert_batch", return_value=vectors):
            def upload():
                return client.post("/file-parser", data={"filename": filename, "user_id": "owner"},
                                   files={"file": ("sample.pdf", b"%PDF-1.4", "application/pdf")})

            def status(user="owner"):
                return client.get(f"/status/{filename}", params={"user_id": user}).json()

            with patch.object(store, "upsert", side_effect=fail_second_batch):
                self.assertEqual(upload().status_code, 502)
            self.assertEqual(status()["stage"], "failed")
            self.assertEqual(len(store.records[filename]), 102)

            # Restart loses process memory, but Pinecone retains its partial batch.
            engine._processing_status.clear()
            self.assertEqual(status()["stage"], "unknown")
            # A console with a restricted encoding must not turn a verified
            # Pinecone write into an indexing failure.
            with io.TextIOWrapper(io.BytesIO(), encoding="ascii") as console, patch.object(sys, "stdout", console):
                recovered = upload()
            self.assertEqual(recovered.json()["status"], "complete")
            self.assertEqual(status()["stage"], "complete")
            self.assertEqual(status("other")["stage"], "unknown")
            records = store.records[filename]
            self.assertEqual({record["id"] for record in records},
                             {f"{filename}_{i}" for i in range(len(chunks))})
            self.assertEqual(len({record["metadata"]["indexing_run"] for record in records}), 1)
            self.assertEqual(store.records["second.pdf"], peer_records)
            with patch.object(store, "upsert", side_effect=AssertionError("Completed request must not reindex")):
                self.assertEqual(upload().json()["status"], "complete")

    def test_unverified_vectors_never_report_complete(self):
        filename = "first.pdf"
        chunks = [{"text": "Page", "metadata": {"page_number": 1}}]
        with TestClient(engine.app) as client, patch.object(engine, "extract_text_from_file", return_value=[object()]), \
                patch.object(engine.brain, "split_documents", return_value=chunks), \
                patch.object(store, "fetch", return_value={"vectors": {}}), \
                patch.object(vector_database.asyncio, "sleep", new_callable=AsyncMock):
            result = client.post("/file-parser", data={"filename": filename, "user_id": "owner"},
                                 files={"file": ("sample.pdf", b"%PDF-1.4", "application/pdf")})
            self.assertEqual(result.status_code, 502)
            status = client.get(f"/status/{filename}", params={"user_id": "owner"}).json()
            self.assertEqual(status["stage"], "failed")
            self.assertFalse(status["active"])


class IndexingConcurrencyTests(unittest.IsolatedAsyncioTestCase):
    async def test_oversized_upload_is_rejected_before_parsing(self):
        engine._processing_status.clear()
        async with AsyncClient(transport=ASGITransport(app=engine.app), base_url="http://test") as client:
            with patch.object(engine.config, "MAX_PDF_BYTES", 4), \
                    patch.object(engine, "extract_text_from_file") as parse:
                response = await client.post("/file-parser",
                    data={"filename": "large.pdf", "user_id": "owner"},
                    files={"file": ("large.pdf", b"%PDF-1.4", "application/pdf")})
                self.assertEqual(response.status_code, 413)
                parse.assert_not_called()
            status = (await client.get("/status/large.pdf", params={"user_id": "owner"})).json()
            self.assertEqual(status["stage"], "failed")
            self.assertFalse(status["active"])

    async def test_queue_bounds_work_and_keeps_health_responsive(self):
        engine._processing_status.clear()
        entered = threading.Event()
        release = threading.Event()
        chunks = [{"text": f"Page {i}", "metadata": {"page_number": i + 1}} for i in range(300)]
        parse_calls = []
        batch_sizes = []

        def parse(_path):
            parse_calls.append(_path)
            if len(parse_calls) == 1:
                entered.set()
                if not release.wait(3):
                    raise RuntimeError("Test did not release the worker")
            return [object()]

        def embed(texts):
            batch_sizes.append(len(texts))
            return [[0.5, 0.5]] * len(texts)

        async with AsyncClient(transport=ASGITransport(app=engine.app), base_url="http://test") as client:
            async def upload(filename):
                return await client.post("/file-parser", data={"filename": filename, "user_id": "owner"},
                                         files={"file": (filename, b"%PDF-1.4", "application/pdf")})

            async def status(filename):
                return (await client.get(f"/status/{filename}", params={"user_id": "owner"})).json()

            with patch.object(engine, "_indexing_lock", asyncio.Lock()), \
                    patch.object(engine.config, "MAX_INDEXING_JOBS", 2), \
                    patch.object(engine, "extract_text_from_file", side_effect=parse), \
                    patch.object(engine.brain, "split_documents", return_value=chunks), \
                    patch.object(engine.brain, "convert_batch", side_effect=embed), \
                    patch.object(engine, "upsert_vectors", new_callable=AsyncMock, return_value=True):
                first = asyncio.create_task(upload("first.pdf"))
                second = None
                try:
                    self.assertTrue(await asyncio.to_thread(entered.wait, 2))
                    second = asyncio.create_task(upload("second.pdf"))
                    for _ in range(50):
                        if (await status("second.pdf"))["stage"] == "queued":
                            break
                        await asyncio.sleep(0.01)
                    self.assertEqual(await status("second.pdf"), {
                        "stage": "queued", "message": "Waiting for the indexing worker...", "active": True
                    })
                    self.assertEqual(len(parse_calls), 1)
                    rejected = await upload("third.pdf")
                    self.assertEqual(rejected.status_code, 503)
                    self.assertEqual((await status("third.pdf"))["stage"], "failed")
                    self.assertEqual((await asyncio.wait_for(client.get("/health"), 0.5)).status_code, 200)
                    first.cancel()
                    await asyncio.sleep(0)
                    self.assertEqual(len(parse_calls), 1)
                    self.assertEqual((await status("second.pdf"))["stage"], "queued")
                    release.set()
                    with self.assertRaises(asyncio.CancelledError):
                        await first
                    self.assertEqual((await second).status_code, 200)
                    self.assertEqual((await status("first.pdf"))["stage"], "complete")
                    self.assertEqual((await status("second.pdf"))["stage"], "complete")
                    self.assertEqual(batch_sizes, [128, 128, 44, 128, 128, 44])
                    self.assertEqual(len(engine._indexing_jobs), 0)
                finally:
                    release.set()
                    await asyncio.gather(first, *([second] if second else []), return_exceptions=True)


class SearchCancellationTests(unittest.IsolatedAsyncioTestCase):
    async def test_closing_debate_closes_judge_stream_immediately(self):
        closed = asyncio.Event()

        class Model:
            async def astream(self, prompt):
                if prompt.startswith("You are The Judge"):
                    try:
                        yield "Partial verdict"
                        await asyncio.Future()
                    finally:
                        closed.set()
                else:
                    yield "Argument"

        with patch.object(engine.LLMManager, "get_llm", return_value=Model()):
            debate = debate_orchestrator.run_debate("Evidence", "Question", "")
            try:
                async for event in debate:
                    if '"type": "debate_verdict"' in event:
                        break
                else:
                    self.fail("Judge never streamed a verdict")
            finally:
                await debate.aclose()
            self.assertTrue(closed.is_set())

    async def test_debate_streams_before_arguments_finish_and_cancels_both_producers(self):
        waiting = set()
        cancelled = set()
        both_waiting = asyncio.Event()

        class Model:
            async def astream(self, prompt):
                role = "advocate" if prompt.startswith("You are The Advocate") else "critic"
                self.assert_not_judge(prompt)
                yield f"{role} partial"
                waiting.add(role)
                if len(waiting) == 2:
                    both_waiting.set()
                try:
                    await asyncio.Future()
                finally:
                    cancelled.add(role)

            @staticmethod
            def assert_not_judge(prompt):
                if prompt.startswith("You are The Judge"):
                    raise AssertionError("Judge must wait for both completed arguments")

        with patch.object(engine.LLMManager, "get_llm", return_value=Model()):
            debate = debate_orchestrator.run_debate("Evidence", "Question", "")
            try:
                self.assertIn("debate_status", await anext(debate))
                first_delta = await asyncio.wait_for(anext(debate), 1)
                self.assertIn("_delta", first_delta)
                await asyncio.wait_for(both_waiting.wait(), 1)
                self.assertEqual(cancelled, set())
            finally:
                await debate.aclose()
        self.assertEqual(cancelled, {"advocate", "critic"})

    async def disconnect_after(self, started):
        payload = json.dumps({"filename": "first.pdf", "user_id": "owner", "text": "Question"}).encode()
        delivered = False
        async def receive():
            nonlocal delivered
            if not delivered:
                delivered = True
                return {"type": "http.request", "body": payload, "more_body": False}
            await started.wait()
            return {"type": "http.disconnect"}

        sent = []
        async def send(message):
            if message["type"] == "http.response.body":
                sent.append(message.get("body", b""))

        scope = {"type": "http", "asgi": {"version": "3.0", "spec_version": "2.3"},
                 "http_version": "1.1", "method": "POST", "scheme": "http",
                 "path": "/search", "raw_path": b"/search", "root_path": "",
                 "query_string": b"", "headers": [(b"content-type", b"application/json")],
                 "client": ("127.0.0.1", 1234), "server": ("test", 80)}
        await asyncio.wait_for(engine.app(scope, receive, send), timeout=2)
        return b"".join(sent)

    async def test_disconnect_cancels_pre_stream_retrieval(self):
        started = asyncio.Event()
        cancelled = asyncio.Event()

        async def slow_search(*args, **kwargs):
            started.set()
            try:
                await asyncio.Future()
            finally:
                cancelled.set()

        with patch.object(engine, "smart_search", side_effect=slow_search):
            await self.disconnect_after(started)
        self.assertTrue(cancelled.is_set())

    async def test_disconnect_cancels_in_progress_model_stream(self):
        started = asyncio.Event()
        cancelled = asyncio.Event()

        class Model:
            async def ainvoke(self, prompt):
                return "ANSWER" if "[PDF EXCERPTS]" in prompt else "NO"

            async def astream(self, _prompt):
                yield "Partial"
                started.set()
                try:
                    await asyncio.Future()
                finally:
                    cancelled.set()

        results = [{"filename": "first.pdf", "page": 1, "text": "Evidence", "score": 0.9}]
        with patch.object(engine, "smart_search", return_value=results), \
                patch.object(engine.LLMManager, "get_llm", return_value=Model()):
            sent = await self.disconnect_after(started)
        self.assertTrue(cancelled.is_set())
        self.assertIn(b"Partial", sent)
        self.assertNotIn(b'"type": "done"', sent)


class DebateFailureTests(unittest.TestCase):
    """Debate orchestrator handles agent failures gracefully."""

    def setUp(self):
        store.records = {
            "debate.pdf": [{"score": 0.95, "metadata": {
                "filename": "debate.pdf", "text": "The policy improves access to healthcare.", "page_number": 1
            }}],
        }

    def test_empty_normal_answer_sends_error_without_done(self):
        class EmptyGemini:
            async def ainvoke(self, prompt):
                return "ANSWER" if "[PDF EXCERPTS]" in prompt else "NO"

            async def astream(self, prompt):
                yield "  "

        with TestClient(engine.app) as client, patch.object(
            engine.LLMManager, "get_llm", return_value=EmptyGemini()
        ):
            events = search_events(client, "debate.pdf", "What does the policy do?")
        types = [event["type"] for event in events]
        self.assertIn("error", types)
        self.assertNotIn("done", types)

    def test_critic_failure_sends_error_event_and_no_done(self):
        """When the Critic fails, the stream sends an error and no 'done' event."""
        class FailingCriticGemini:
            async def ainvoke(self, prompt):
                if "AGAINST" in prompt:
                    raise RuntimeError("Critic model unavailable")
                if prompt.startswith("Check whether the PDF excerpts"):
                    return "DEBATE"
                return "The advocate's strong argument."

            async def astream(self, prompt):
                if prompt.startswith("You are The Critic"):
                    raise RuntimeError("Critic model unavailable")
                if prompt.startswith("You are The Advocate"):
                    yield "The advocate's strong argument."
                    return
                raise AssertionError("The Judge must not run")

        with TestClient(engine.app) as client, patch.object(engine.LLMManager, "get_llm", return_value=FailingCriticGemini()):
            events = search_events(client, "debate.pdf", "Is this policy good?")

        types = [e["type"] for e in events]
        self.assertIn("debate_status", types)
        self.assertIn("error", types)
        self.assertNotIn("done", types)
        self.assertNotIn("debate_verdict", types)

        error_event = next(e for e in events if e["type"] == "error")
        self.assertEqual(error_event["code"], "debate_critic_failed")
        self.assertEqual(events[-2], {"type": "debate_status", "data": ""})

    def test_judge_failure_sends_error_after_arguments(self):
        """When the Judge fails, advocate and critic arguments are streamed, then an error follows."""

        class FailingJudgeGemini:
            async def ainvoke(self, prompt):
                if prompt.startswith("Check whether the PDF excerpts"):
                    return "DEBATE"
                return "A well-reasoned argument."

            async def astream(self, prompt):
                if prompt.startswith(("You are The Advocate", "You are The Critic")):
                    yield "A well-reasoned argument."
                    return
                yield "Partial verdict."
                raise RuntimeError("Judge model overloaded")

        with TestClient(engine.app) as client, patch.object(engine.LLMManager, "get_llm", return_value=FailingJudgeGemini()):
            events = search_events(client, "debate.pdf", "Is this policy good?")

        types = [e["type"] for e in events]
        self.assertIn("debate_advocate", types)
        self.assertIn("debate_critic", types)
        self.assertIn("error", types)
        self.assertNotIn("done", types)

        error_event = next(e for e in events if e["type"] == "error")
        self.assertEqual(error_event["code"], "debate_judge_failed")
        self.assertEqual(events[-2], {"type": "debate_status", "data": ""})

    def test_successful_debate_sends_all_phases_and_done(self):
        """A successful debate streams advocate, critic, verdict, and done."""

        audited = []
        class SuccessGemini:
            async def ainvoke(self, prompt):
                if prompt.startswith("Check whether the PDF excerpts"):
                    return "DEBATE"
                if prompt.startswith("You are an evidence auditor"):
                    audited.append(prompt)
                    return '{"status":"partial","issues":["An argument is not fully supported."]}'
                if "IN FAVOR" in prompt:
                    return "Pro argument."
                return "Con argument."

            async def astream(self, prompt):
                if prompt.startswith("You are The Advocate"):
                    yield "Pro "
                    yield "argument."
                    return
                if prompt.startswith("You are The Critic"):
                    yield "Con "
                    yield "argument."
                    return
                yield type("Chunk", (), {"content": "Final verdict [S"})()
                yield type("Chunk", (), {"content": "1]."})()

        with TestClient(engine.app) as client, patch.object(engine.LLMManager, "get_llm", return_value=SuccessGemini()):
            events = search_events(client, "debate.pdf", "Is this policy good?")

        types = [e["type"] for e in events]
        self.assertIn("debate_advocate", types)
        self.assertIn("debate_critic", types)
        self.assertIn("debate_verdict", types)
        self.assertIn("done", types)

        advocate = next(e for e in events if e["type"] == "debate_advocate")
        critic = next(e for e in events if e["type"] == "debate_critic")
        self.assertEqual(advocate["data"], "Pro argument.")
        self.assertEqual(critic["data"], "Con argument.")
        self.assertEqual([e["data"] for e in events if e["type"] == "debate_advocate_delta"], ["Pro ", "argument."])
        self.assertEqual([e["data"] for e in events if e["type"] == "debate_critic_delta"], ["Con ", "argument."])
        self.assertLess(types.index("debate_advocate_delta"), types.index("debate_advocate"))
        self.assertLess(types.index("debate_critic_delta"), types.index("debate_critic"))
        self.assertEqual(events[-2]["type"], "citation_verification")
        self.assertEqual(events[-2]["data"]["status"], "partial")
        self.assertEqual(len(audited), 1)
        self.assertIn("Final verdict [S1].", audited[0])
        self.assertIn("Pro argument.", audited[0])
        self.assertIn("Con argument.", audited[0])

    def test_successful_arguments_still_reach_judge_when_both_complete(self):
        """Both arguments complete and are passed to the Judge prompt."""
        judge_prompt_capture = []

        class CaptureJudgeGemini:
            async def ainvoke(self, prompt):
                if prompt.startswith("Check whether the PDF excerpts"):
                    return "DEBATE"
                if "IN FAVOR" in prompt:
                    return "Advocate says yes."
                return "Critic says no."

            async def astream(self, prompt):
                if prompt.startswith("You are The Advocate"):
                    yield "Advocate says yes."
                    return
                if prompt.startswith("You are The Critic"):
                    yield "Critic says no."
                    return
                judge_prompt_capture.append(prompt)
                yield type("Chunk", (), {"content": "Balanced verdict."})()

        with TestClient(engine.app) as client, patch.object(engine.LLMManager, "get_llm", return_value=CaptureJudgeGemini()):
            events = search_events(client, "debate.pdf", "Is this policy good?")

        self.assertEqual(len(judge_prompt_capture), 1)
        self.assertIn("Advocate says yes.", judge_prompt_capture[0])
        self.assertIn("Critic says no.", judge_prompt_capture[0])


    def test_empty_arguments_stop_the_debate_before_the_judge(self):
        for role, code in (
            ("Advocate", "debate_advocate_failed"),
            ("Critic", "debate_critic_failed"),
            ("both", "debate_arguments_failed"),
        ):
            with self.subTest(role=role):
                class EmptyArgumentGemini:
                    async def ainvoke(self, prompt):
                        if prompt.startswith("Check whether the PDF excerpts"):
                            return "DEBATE"
                        if role == "both" or prompt.startswith(f"You are The {role}"):
                            return " \n "
                        return "An argument grounded in the excerpt."

                    async def astream(self, prompt):
                        if prompt.startswith("You are The Judge"):
                            raise AssertionError("The Judge received an empty argument.")
                        if role == "both" or prompt.startswith(f"You are The {role}"):
                            yield " \n "
                        else:
                            yield "An argument grounded in the excerpt."

                with TestClient(engine.app) as client, patch.object(
                    engine.LLMManager, "get_llm", return_value=EmptyArgumentGemini()
                ):
                    events = search_events(client, "debate.pdf", "Is this policy good?")

                self.assertEqual(events[-2], {"type": "debate_status", "data": ""})
                self.assertEqual(events[-1]["code"], code)
                self.assertNotIn("done", [event["type"] for event in events])

    def test_empty_verdict_is_a_failure(self):
        class EmptyVerdictGemini:
            async def ainvoke(self, prompt):
                if prompt.startswith("Check whether the PDF excerpts"):
                    return "DEBATE"
                return "An argument grounded in the excerpt."

            async def astream(self, prompt):
                if prompt.startswith(("You are The Advocate", "You are The Critic")):
                    yield "An argument grounded in the excerpt."
                    return
                yield " "

        with TestClient(engine.app) as client, patch.object(
            engine.LLMManager, "get_llm", return_value=EmptyVerdictGemini()
        ):
            events = search_events(client, "debate.pdf", "Is this policy good?")

        self.assertEqual(events[-1]["code"], "debate_judge_failed")
        self.assertNotIn("done", [event["type"] for event in events])

class RoomRetrievalTests(unittest.TestCase):
    def test_graph_passages_are_cited_only_from_the_room_and_keep_vector_priority(self):
        store.records = {"open.pdf": [{"score": 0.9, "metadata": {
            "filename": "open.pdf", "text": "Northwind supplies Prism.", "page_number": 1
        }}]}
        lookup = AsyncMock(return_value=[
            {"filename": "outside.pdf", "page": 2, "text": "Outside the room."},
            {"filename": "open.pdf", "page": 1, "text": "Duplicate page."},
            {"filename": "peer.pdf", "page": 3, "text": "Prism is used in Project Cedar."},
        ])

        class Gemini:
            async def ainvoke(self, prompt):
                return "ANSWER" if "[PDF EXCERPTS]" in prompt else "NO"

            async def astream(self, prompt):
                assert "Northwind supplies Prism" in prompt
                assert "Related PDF (Projects), Page 3\nPrism is used in Project Cedar." in prompt
                assert "Outside the room" not in prompt
                assert "Duplicate page" not in prompt
                yield "Northwind supplies Prism, which is used in Project Cedar."

        with TestClient(engine.app) as client, patch.multiple(
            engine.graph_db, enabled=True, related_passages=lookup
        ), patch.object(engine.LLMManager, "get_llm", return_value=Gemini()):
            response = client.post("/search", json={
                "filename": "open.pdf", "user_id": "owner", "text": "Where is Northwind's component used?",
                "room_documents": {"open.pdf": "Vendors", "peer.pdf": "Projects"},
            })
        response.raise_for_status()
        events = [json.loads(line.removeprefix("data: ")) for line in response.text.splitlines() if line]
        self.assertEqual([(item["filename"], item["page"]) for item in events[0]["data"]], [
            ("open.pdf", 1), ("peer.pdf", 3)
        ])
        self.assertEqual(events[-1]["type"], "done")
        lookup.assert_awaited_once_with(
            "Where is Northwind's component used?", "owner", ("open.pdf", "peer.pdf"), "open.pdf"
        )

    def test_graph_cleanup_failure_preserves_vectors_and_retry_cancels_pending_graph_index(self):
        store.records = {"scan.pdf": [{"score": 0.9}]}
        params = {"filename": "scan.pdf", "user_id": "owner"}
        key = (params["user_id"], params["filename"])
        engine._graph_jobs[key] = object()
        cleanup = AsyncMock(side_effect=[RuntimeError("offline"), None])
        with TestClient(engine.app) as client, patch.multiple(
            engine.graph_db, enabled=True, replace_document=cleanup
        ):
            self.assertEqual(client.post("/delete", json=params).status_code, 502)
            self.assertIn("scan.pdf", store.records)
            self.assertNotIn(key, engine._graph_jobs)
            self.assertEqual(client.post("/delete", json=params).status_code, 200)
        self.assertNotIn("scan.pdf", store.records)

    def test_room_answers_prioritize_open_pdf_and_validate_only_related_chat_leads(self):
        def match(filename, text, score):
            return {"score": score, "metadata": {
                "filename": filename, "text": text, "page_number": 2, "parent_id": "same-id"
            }}

        store.records = {
            "open.pdf": [match("open.pdf", "The initial estimate is 4 days.", 0.8)],
            "peer.pdf": [match("peer.pdf", "The revised estimate is 6 days.", 0.9)],
            "outside.pdf": [match("outside.pdf", "Outside result.", 0.99)]
        }

        class Gemini:
            async def ainvoke(self, prompt):
                return "ANSWER" if prompt.startswith("Check whether the PDF excerpts") else "NO"

            async def astream(self, prompt):
                self.prompt = prompt
                yield "The room PDFs give different estimates."

        model = Gemini()
        with TestClient(engine.app) as client, patch.object(engine.LLMManager, "get_llm", return_value=model):
            response = client.post("/search", json={
                "filename": "open.pdf", "user_id": "owner", "text": "What is the estimate?",
                "room_documents": {"open.pdf": "Initial plan", "peer.pdf": "Revision"},
                "related_chats": [
                    {"filename": "peer.pdf", "content": "The earlier chat claimed 6 days."},
                    {"filename": "outside.pdf", "content": "Outside chat."}
                ]
            })
        response.raise_for_status()
        events = [json.loads(line.removeprefix("data: ")) for line in response.text.splitlines() if line]
        self.assertEqual([result["filename"] for result in events[0]["data"]], ["open.pdf", "peer.pdf"])
        self.assertIn("Open PDF (Initial plan), Page 2", model.prompt)
        self.assertIn("Related PDF (Revision), Page 2", model.prompt)
        self.assertIn("UNVERIFIED LEADS", model.prompt)
        self.assertIn("The earlier chat claimed 6 days.", model.prompt)
        self.assertNotIn("Outside", model.prompt)
