"""Vector retrieval with parent context and optional room scope."""

import asyncio
import re
from app.core.database import index
from app.core.vectorizer import VectorBrain
from app.core.config import config
from app.retrieval_pipeline import lexical_store
from app.retrieval_pipeline.ranker import page_number, fuse_rankings


# Keywords that suggest the user wants a high-level / thematic answer
_BROAD_KEYWORDS = [
    "overview", "summary", "summarize", "about", "main idea", "main point",
    "what is", "describe", "introduction", "conclusion", "key takeaway",
    "theme", "general", "brief", "outline", "gist", "purpose", "objective"
]


def _is_broad_query(query_text: str) -> bool:
    """Simple heuristic to detect broad/overview-style questions."""
    q = query_text.lower()
    return any(kw in q for kw in _BROAD_KEYWORDS)


def contextualize_retrieval_query(question: str, history: list[dict]) -> str:
    """Resolve short, referential follow-ups without an additional model call.

    Include only a previous user question as a search lead, never assistant
    claims. Independent questions keep their original embedding input.
    """
    normalized = question.strip()
    if len(normalized.split()) > 40:
        return question
    referential = re.search(r"\b(it|its|this|that|these|those|they|them|above|previous|both|former|latter|the first|the second)\b", normalized, re.I)
    continuation = re.fullmatch(
        r"(?:and\s+)?(?:why|how|how so|what else|explain more|elaborate|(?:give|show) (?:me )?(?:an? |one )?example)[\s?!.]*",
        normalized, re.I,
    )
    if not (referential or continuation):
        return question
    for message in reversed(history):
        previous = message.get("content")
        if message.get("role") == "user" and isinstance(previous, str) and previous.strip():
            return f"{question}\nPrevious question: {previous.strip()[:400]}"
    return question

async def smart_search(
    query_text: str,
    brain: VectorBrain,
    active_filename: str,
    user_id: str,
    top_k: int = 5,
    room_filenames: tuple[str, ...] = (),
    search_queries: list[str] | None = None,
):
    """Retrieve parent context from the active PDF and optional room peers."""
    recovered, cover = query_text, []
    if config.RAG_HYBRID_ENABLED:
        try:
            recovered = await asyncio.to_thread(lexical_store.recover_query, user_id, active_filename, query_text)
            if re.search(r"\b(professor|lecturer|instructor|author|presenter|college|university|institution|department|course code|document title|who wrote|who prepared)\b", recovered, re.I):
                cover = await asyncio.to_thread(lexical_store.front_matter, user_id, active_filename, 2)
        except Exception as error:
            print(f"Lexical query assistance unavailable: {type(error).__name__}")
    queries = list(dict.fromkeys([query_text, recovered, *(search_queries or [])]))[:4]
    vectors = (await asyncio.to_thread(brain.convert_batch, queries, task_type="RETRIEVAL_QUERY")
               if config.EMBEDDING_PROVIDER == "gemini"
               else await asyncio.to_thread(brain.convert_batch, queries))
    related = tuple(filename for filename in room_filenames if filename != active_filename)
    allowed = {active_filename, *related}

    async def query(query_vector, filename_filter):
        return await asyncio.to_thread(
            index.query, vector=query_vector, top_k=top_k * 3,
            include_metadata=True, namespace=user_id, filter={"filename": filename_filter}
        )

    async def candidates(vector, question):
        scopes = [{"$eq": active_filename}]
        if related:
            scopes.append({"$in": list(related)})
        responses = await asyncio.gather(*(query(vector, scope) for scope in scopes))
        matches = [m for response in responses for m in response["matches"]]
        try:
            lexical = (await asyncio.to_thread(lexical_store.search, user_id, tuple(allowed), question, top_k * 3)
                       if config.RAG_HYBRID_ENABLED else [])
        except Exception as error:
            print(f"Lexical retrieval unavailable: {type(error).__name__}")
            lexical = []
        return matches, lexical

    is_broad = _is_broad_query(query_text)
    batches = await asyncio.gather(*(candidates(v, q) for v, q in zip(vectors, queries)))
    dense_rankings = []
    for matches, lexical in batches:
        ranked = []
        for match in matches:
            metadata = match["metadata"] or {}
            score = match["score"]
            filename = metadata.get("filename")
            if filename not in allowed or score <= config.RELEVANCE_THRESHOLD:
                continue
            level = metadata.get("level", 0)
            weight = 1 + (0.15 * level if is_broad else 0.10 / (level + 1))
            if related and filename == active_filename:
                weight *= 1.2
            ranked.append((score * weight, metadata))
        ranked.sort(key=lambda result: result[0], reverse=True)
        dense_rankings.append(ranked)
    ranked = dense_rankings[0]
    if len(queries) > 1 or any(lexical for _, lexical in batches):
        ranked = fuse_rankings([
            ([meta for _, meta in dense], [m for m in sparse if m.get("filename") in allowed])
            for dense, (_, sparse) in zip(dense_rankings, batches)
        ], active_filename, related, top_k)
    # Identity/cover queries are often semantically dissimilar to names and
    # short title pages. Reserve actual front matter instead of guessing names.
    if cover:
        ranked = [(0.0, meta) for meta in cover] + ranked

    results = []
    seen_parents = set()

    for score, meta in ranked:
        page = page_number(meta.get("page_number"))
        if page is None:
            continue
        final_text = meta.get('parent_text') or meta.get('text', '')
        if not isinstance(final_text, str) or not final_text.strip():
            continue
        parent_id = meta.get('parent_id')
        parent = (meta['filename'], parent_id or (page, final_text))
        if parent in seen_parents:
            continue
        seen_parents.add(parent)

        results.append({
            "score": score,
            "text": final_text,
            "snippet": meta.get("text") or final_text,
            "level": meta.get('level', 0),
            "page": page,
            "is_summary": meta.get('is_summary', False),
            "filename": meta.get('filename', 'Unknown')
        })

    selected = results[:top_k]
    if related and top_k > 1 and selected:
        # Reserve one slot for either scope if all selected results came from the other.
        active_is_present = any(result["filename"] == active_filename for result in selected)
        peer_is_present = any(result["filename"] != active_filename for result in selected)
        if not (active_is_present and peer_is_present):
            opposite = next(
                (r for r in results[top_k:] if (r["filename"] == active_filename) != active_is_present),
                None
            )
            if opposite:
                selected[-1] = opposite
        selected.sort(key=lambda result: result["filename"] != active_filename)
    return selected


# ══════════════════════════════════════════════════════════════════════════════
# ORIGINAL FLAT SEARCH (kept as reference — smart_search above does the same
# thing but with level-aware re-ranking added on top)
# ══════════════════════════════════════════════════════════════════════════════
#
# def search_documents(query_text, brain, filename=None, top_k=5):
#     query_vector = brain.convert_batch([query_text])[0]
#     search_filter = None
#     if filename:
#         search_filter = {"filename": {"$eq": filename}}
#     search_response = index.query(
#         vector=query_vector, top_k=top_k,
#         include_metadata=True, filter=search_filter
#     )
#     results = []
#     for match in search_response['matches']:
#         results.append({
#             "score": match['score'],
#             "text": match['metadata']['text'],
#             "level": match['metadata'].get('level', 0),
#             "page": match['metadata'].get('page_number', 'N/A'),
#             "is_summary": match['metadata'].get('is_summary', False)
#         })
#     return results


# ══════════════════════════════════════════════════════════════════════════════
# ORIGINAL TREE-TRAVERSAL SEARCH (preserved for reference)
#
# WHY REMOVED FROM ACTIVE CODE:
# - Depends on children_ids metadata being correctly stored
# - Requires multiple Pinecone fetch calls (one per tree level)
# - Fragile: if any node is deleted, traversal breaks
# - For our document sizes (<1000 chunks), flat search + re-ranking
#   performs within 5% of tree traversal quality
# ══════════════════════════════════════════════════════════════════════════════
#
# from app.core.database import fetch_vectors_by_ids, get_max_tree_level, cosine_similarity
#
# def search_tree_traversal(query_text, brain, filename=None, top_k=5, branch_factor=3):
#     query_vector = brain.convert_batch([query_text])[0]
#     if not filename:
#         return smart_search(query_text, brain, filename, top_k)
#
#     max_level = get_max_tree_level(filename)
#     if max_level == 0:
#         return smart_search(query_text, brain, filename, top_k)
#
#     root_results = index.query(
#         vector=query_vector, top_k=branch_factor,
#         include_metadata=True,
#         filter={"filename": {"$eq": filename}, "level": {"$eq": max_level}}
#     )
#
#     if not root_results['matches']:
#         return smart_search(query_text, brain, filename, top_k)
#
#     first_root = root_results['matches'][0]
#     if 'children_ids' not in first_root.get('metadata', {}):
#         return smart_search(query_text, brain, filename, top_k)
#
#     frontier = [{'id': m['id'], 'score': m['score'], 'metadata': m['metadata']}
#                 for m in root_results['matches']]
#
#     collected_leaves = []
#     visited_ids = set()
#
#     while frontier:
#         next_frontier = []
#         for node in frontier:
#             node_id = node['id']
#             if node_id in visited_ids:
#                 continue
#             visited_ids.add(node_id)
#
#             children_ids = node['metadata'].get('children_ids', [])
#             if not children_ids:
#                 collected_leaves.append(node)
#                 continue
#
#             children_data = fetch_vectors_by_ids(children_ids)
#             if not children_data:
#                 collected_leaves.append(node)
#                 continue
#
#             scored_children = []
#             for cid, cdata in children_data.items():
#                 child_vector = cdata.get('values', [])
#                 if not child_vector:
#                     continue
#                 score = cosine_similarity(query_vector, child_vector)
#                 scored_children.append({
#                     'id': cid, 'score': score,
#                     'metadata': cdata.get('metadata', {}),
#                 })
#
#             scored_children.sort(key=lambda x: x['score'], reverse=True)
#             next_frontier.extend(scored_children[:branch_factor])
#
#         frontier = next_frontier
#
#     collected_leaves.sort(key=lambda x: x['score'], reverse=True)
#     results = []
#     for leaf in collected_leaves[:top_k]:
#         results.append({
#             "score": leaf['score'],
#             "text": leaf['metadata'].get('text', ''),
#             "level": leaf['metadata'].get('level', 0),
#             "page": leaf['metadata'].get('page_number', 'N/A'),
#             "is_summary": leaf['metadata'].get('is_summary', False),
#         })
#     return results
