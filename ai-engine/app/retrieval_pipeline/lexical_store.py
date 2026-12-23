"""Small, persistent BM25 index. Every read/write is scoped to owner and file."""
import re
import sqlite3
import math
from functools import lru_cache
from collections import Counter
from contextlib import closing
from pathlib import Path

from app.core.config import config

_STOP = {"what", "the", "and", "how", "why", "with", "from", "explain", "compare",
         "give", "example", "does", "is", "are", "for", "this", "that", "which", "about",
         "can", "name", "of", "who", "please", "tell", "me", "a", "an", "in", "to"}


def _words(text):
    return re.findall(r"[^\W_]+", text)


@lru_cache(maxsize=1)
def _mongo_collection():
    from pymongo import MongoClient
    if not config.MONGO_URI:
        raise ValueError("MONGO_URI required for cloud lexical storage")
    return MongoClient(config.MONGO_URI, serverSelectionTimeoutMS=5000).get_default_database(default="test").docubrain_lexical


def _mongo_rows(owner, filenames):
    rows = []
    for document in _mongo_collection().find({"owner": owner, "filename": {"$in": list(filenames)}}):
        rows.extend({"filename": document["filename"], **row} for row in document["rows"])
    return rows


def _mongo_bm25(owner, filenames, question, limit):
    terms = set(w.lower() for w in _words(question) if len(w) >= 2 and w.lower() not in _STOP)
    if not terms:
        return []
    rows = _mongo_rows(owner, filenames)
    if not rows:
        return []
    counts = [Counter(w.lower() for w in _words(row["text"])) for row in rows]
    lengths = [sum(c.values()) for c in counts]
    avg = max(1, sum(lengths) / len(lengths))
    idf = {t: math.log(1 + (len(rows) - sum(t in c for c in counts) + 0.5) /
                       (sum(t in c for c in counts) + 0.5)) for t in terms}
    matches = []
    for i, counts_i in enumerate(counts):
        score = sum(idf[t] * counts_i[t] * 2.2 /
                    (counts_i[t] + 1.2 * (0.25 + 0.75 * lengths[i] / avg))
                    for t in terms if counts_i[t])
        if score > 0:
            matches.append((score, i))
    matches.sort(reverse=True)
    return [rows[i] for _, i in matches[:limit]]


def _one_edit(a, b):
    """One insertion, deletion, substitution or adjacent transposition."""
    if a == b or abs(len(a) - len(b)) > 1:
        return False
    if len(a) == len(b):
        differences = [i for i, (x, y) in enumerate(zip(a, b)) if x != y]
        return len(differences) == 1 or (
            len(differences) == 2 and differences[1] == differences[0] + 1
            and a[differences[0]] == b[differences[1]] and a[differences[1]] == b[differences[0]]
        )
    short, long = sorted((a, b), key=len)
    return any(long[:i] + long[i + 1:] == short for i in range(len(long)))


def recover_query(owner, filename, question):
    """Suggest a close document term only; never silently change the user's question."""
    tokens = _words(question)
    if not 1 <= len(tokens) <= 12:
        return question
    if config.LEXICAL_STORAGE == "mongo":
        rows = [(row["text"],) for row in _mongo_rows(owner, (filename,))]
    else:
        if not Path(config.LEXICAL_DB_PATH).exists():
            return question
        with closing(_connect()) as db:
            rows = db.execute("SELECT text FROM passages WHERE owner=? AND filename=? LIMIT ?",
                              (owner, filename, config.MAX_PDF_CHUNKS)).fetchall()
    vocabulary, acronym, nearby = Counter(), set(), {}
    context = {t.lower() for t in tokens if t.lower() not in _STOP}
    for (text,) in rows:
        words = _words(text)
        lowered = [w.lower() for w in words]
        vocabulary.update(lowered)
        acronym.update(w.lower() for w in words if w.isupper() and 3 <= len(w) <= 6)
        for i, word in enumerate(lowered):
            if context.intersection(lowered[max(0, i - 3):i] + lowered[i + 1:i + 4]):
                nearby[word] = nearby.get(word, 0) + 1
    replacements = {}
    for original in tokens:
        word = original.lower()
        if word in _STOP or word in vocabulary or len(word) < 3:
            continue
        pool = acronym if original.isupper() else vocabulary if len(word) >= 4 else ()
        choices = [c for c in pool if _one_edit(word, c)]
        if not choices:
            continue
        choices.sort(key=lambda c: (nearby.get(c, 0), vocabulary[c]), reverse=True)
        # Ambiguous candidates are left alone unless nearby question context picks a clear winner.
        if len(choices) > 1 and nearby.get(choices[0], 0) <= nearby.get(choices[1], 0):
            continue
        candidate = choices[0]
        replacements[word] = candidate.upper() if original.isupper() else candidate
    return re.sub(r"[^\W_]+", lambda m: replacements.get(m.group().lower(), m.group()), question)


def front_matter(owner, filename, limit=4):
    """Return original cover/title excerpts of only the open document."""
    if config.LEXICAL_STORAGE == "mongo":
        rows = [(r["filename"], str(r["page_number"]), r["parent_id"], r["parent_text"], r["text"])
                for r in _mongo_rows(owner, (filename,)) if str(r["page_number"]) in ("1", "2")]
        rows.sort(key=lambda r: int(r[1]))
    elif not Path(config.LEXICAL_DB_PATH).exists():
        return []
    else:
        with closing(_connect()) as db:
            rows = db.execute(
                "SELECT filename,page,parent_id,parent_text,text FROM passages "
                "WHERE owner=? AND filename=? AND page IN ('1','2') "
                "ORDER BY CAST(page AS INTEGER), rowid LIMIT ?", (owner, filename, limit * 8)
            ).fetchall()
    seen, result = set(), []
    for f, p, pid, parent, snippet in rows:
        if (p, pid or parent) in seen:
            continue
        seen.add((p, pid or parent))
        result.append({"filename": f, "page_number": p, "parent_id": pid,
                       "parent_text": parent, "text": snippet, "level": 0})
        if len(result) == limit:
            break
    return result


def _connect():
    path = Path(config.LEXICAL_DB_PATH)
    path.parent.mkdir(parents=True, exist_ok=True)
    db = sqlite3.connect(path, timeout=5)
    try:
        db.execute("""CREATE VIRTUAL TABLE IF NOT EXISTS passages USING fts5(
            owner UNINDEXED, filename UNINDEXED, page UNINDEXED,
            parent_id UNINDEXED, parent_text UNINDEXED, text,
            tokenize='porter unicode61')""")
        return db
    except Exception:
        db.close()
        raise


def replace_document(owner, filename, chunks):
    if config.LEXICAL_STORAGE == "mongo":
        rows = [{"page_number": str(c.get("metadata", {}).get("page_number", c.get("page_number", ""))),
                 "parent_id": c.get("metadata", {}).get("parent_id", ""),
                 "parent_text": c.get("metadata", {}).get("parent_text") or c["text"],
                 "text": c["text"], "level": 0} for c in chunks]
        _mongo_collection().replace_one({"_id": f"{owner}:{filename}"},
            {"_id": f"{owner}:{filename}", "owner": owner, "filename": filename, "rows": rows}, upsert=True)
        return
    with closing(_connect()) as db, db:
        db.execute("DELETE FROM passages WHERE owner=? AND filename=?", (owner, filename))
        db.executemany("INSERT INTO passages VALUES (?,?,?,?,?,?)", [
            (owner, filename, str(c.get("metadata", {}).get("page_number", c.get("page_number", ""))),
             c.get("metadata", {}).get("parent_id", ""),
             c.get("metadata", {}).get("parent_text") or c["text"], c["text"])
            for c in chunks
        ])


def delete_document(owner, filename):
    if config.LEXICAL_STORAGE == "mongo":
        _mongo_collection().delete_one({"_id": f"{owner}:{filename}", "owner": owner, "filename": filename})
        return
    if Path(config.LEXICAL_DB_PATH).exists():
        with closing(_connect()) as db, db:
            db.execute("DELETE FROM passages WHERE owner=? AND filename=?", (owner, filename))


def search(owner, filenames, question, limit):
    if config.LEXICAL_STORAGE == "mongo":
        return _mongo_bm25(owner, filenames, question, limit) if filenames else []
    if not filenames or not Path(config.LEXICAL_DB_PATH).exists():
        return []
    words = list(dict.fromkeys(w for w in re.findall(r"[^\W_]+", question.lower()) if len(w) >= 2 and w not in _STOP))[:24]
    if not words:
        return []
    expression = " OR ".join('"' + w + '"' for w in words)
    placeholders = ",".join("?" for _ in filenames)
    with closing(_connect()) as db:
        rows = db.execute(
            f"SELECT filename,page,parent_id,parent_text,text FROM passages "
            f"WHERE passages MATCH ? AND owner=? AND filename IN ({placeholders}) "
            "ORDER BY bm25(passages) LIMIT ?",
            (expression, owner, *filenames, limit),
        ).fetchall()
    return [{"filename": f, "page_number": p, "parent_id": pid,
             "parent_text": parent, "text": snippet, "level": 0}
            for f, p, pid, parent, snippet in rows]
