"""Collect real AI-engine results from inside its container; no provider keys needed.

The benchmark scores must be reviewed against the actual PDF. This script does
not assign manual grades or claim improvements; it captures the SSE response.
"""
import argparse
import json
import sys
import time
import urllib.error
import urllib.request
from pathlib import Path


def collect(question, args, history):
    payload = {
        "text": question["question"],
        "filename": args.filename,
        "user_id": args.user_id,
        "top_k": args.k,
        "history": history,
    }
    row = {"id": question["id"], "answer": "", "retrieved_sources": [],
           "used_debate": False, "mode": args.mode}
    start = time.monotonic()
    done = False
    request = urllib.request.Request(
        "http://127.0.0.1:8000/search", data=json.dumps(payload).encode(),
        headers={"Content-Type": "application/json"}, method="POST"
    )
    try:
        with urllib.request.urlopen(request, timeout=90) as response:
            for line in response:
                if not line.startswith(b"data: "):
                    continue
                event = json.loads(line[6:])
                kind, data = event["type"], event.get("data")
                if kind == "results":
                    row["retrieved_sources"] = [
                        {"citationId": item.get("citation_id"), "pageNumber": item["page"]}
                        for item in data
                    ]
                elif kind in ("token", "debate_verdict"):
                    row["answer"] += data
                    if kind == "debate_verdict":
                        row["used_debate"] = True
                elif kind in ("debate_advocate", "debate_critic"):
                    row["used_debate"] = True
                    row.setdefault("debate", {})[kind.removeprefix("debate_")] = data
                elif kind == "citation_verification":
                    row["citation_verification"] = data
                elif kind == "error":
                    row["error"] = "Engine returned an error event"
                    break
                elif kind == "done":
                    done = True
                    break
    except urllib.error.HTTPError as error:
        row["error"] = f"HTTP {error.code}"
    except Exception as error:
        row["error"] = type(error).__name__
    row["completed"] = done and bool(row["answer"].strip())
    if not row["completed"]:
        row.setdefault("error", "Incomplete answer")
    if row.get("debate"):
        row["debate"]["verdict"] = row["answer"]
    row["latency_ms"] = round((time.monotonic() - start) * 1000)
    return row


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--benchmark", required=True)
    parser.add_argument("--filename", required=True)
    parser.add_argument("--user-id", required=True)
    parser.add_argument("--mode", choices=("baseline", "hybrid"), required=True)
    parser.add_argument("--ids", help="Comma-separated question IDs; omit for all")
    parser.add_argument("--k", type=int, default=7, choices=range(1, 21))
    args = parser.parse_args()
    questions = [json.loads(line) for line in Path(args.benchmark).read_text(encoding="utf-8-sig").splitlines() if line.strip()]
    selected = set(args.ids.split(",")) if args.ids else {q["id"] for q in questions}
    known = {q["id"] for q in questions}
    if not selected <= known:
        parser.error("Unknown question ID")
    # Validate actual runtime flags, not merely a user-supplied label.
    import os
    hybrid = os.getenv("RAG_HYBRID_ENABLED", "true").lower() == "true"
    decomposition = os.getenv("RAG_DECOMPOSITION_ENABLED", "true").lower() == "true"
    if (hybrid, decomposition) != ((False, False) if args.mode == "baseline" else (True, True)):
        parser.error("Container runtime retrieval flags do not match --mode")
    if args.mode == "hybrid":
        import sqlite3
        path = Path(os.getenv("LEXICAL_DB_PATH", ".cache/lexical.sqlite3")).resolve()
        if not path.is_file():
            parser.error("No lexical index; upload a fresh copy of the PDF first")
        with sqlite3.connect(path.as_uri() + "?mode=ro", uri=True) as db:
            rows = db.execute("SELECT count(*) FROM passages WHERE owner=? AND filename=?",
                              (args.user_id, args.filename)).fetchone()[0]
        if rows == 0:
            parser.error("This owner/PDF has no lexical rows; verify IDs and re-index the PDF")
    prior = {}
    for question in questions:
        if question["id"] not in selected:
            continue
        history = []
        parent = question.get("follow_up_of")
        if parent:
            if parent not in prior or not prior[parent][1]["completed"]:
                print(f"Skipping {question['id']}: prerequisite missing or failed", file=sys.stderr)
                continue
            original, result = prior[parent]
            history = [{"role": "user", "content": original["question"]},
                       {"role": "assistant", "content": result["answer"]}]
        row = collect(question, args, history)
        prior[question["id"]] = (question, row)
        print(json.dumps(row, ensure_ascii=True), flush=True)
        print(f"{question['id']}: {'completed' if row['completed'] else row['error']} ({row['latency_ms']}ms)", file=sys.stderr)
        if not row["completed"]:
            # Stop on provider/network failure to conserve free quota.
            return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
