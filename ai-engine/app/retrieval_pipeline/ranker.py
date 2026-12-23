"""Dependency-free parent passage rank fusion."""

def page_number(value):
    if type(value) is int and value > 0:
        return value
    if type(value) is float and value.is_integer() and value > 0:
        return int(value)
    if isinstance(value, str) and len(value) <= 15 and value.isascii() and value.isdigit() and int(value) > 0:
        return int(value)
    return None


def _parent_key(meta):
    return (meta.get("filename"), meta.get("parent_id") or
            (meta.get("page_number"), meta.get("parent_text") or meta.get("text")))


def fuse_rankings(rankings, active_filename, related, top_k):
    """Reciprocal rank fusion over unique parent passages; reserve topic coverage."""
    scores, metadata, leaders = {}, {}, []
    for dense, sparse in rankings:
        local = {}
        for candidates in (dense, sparse):
            seen = set()
            for meta in candidates:
                key = _parent_key(meta)
                if key in seen or page_number(meta.get("page_number")) is None:
                    continue
                if not (meta.get("parent_text") or meta.get("text")):
                    continue
                seen.add(key)
                contribution = 1 / (20 + len(seen))
                scores[key] = scores.get(key, 0) + contribution
                local[key] = local.get(key, 0) + contribution
                metadata.setdefault(key, meta)
        if local:
            leaders.append(max(local, key=local.get))
    ordered = sorted(scores, key=lambda k: scores[k] *
                     (1.15 if related and k[0] == active_filename else 1), reverse=True)
    # For multi-question requests, protect a leading passage for each query.
    leaders = list(dict.fromkeys(leaders))[:top_k]
    selected = set(leaders + [k for k in ordered if k not in leaders][:max(0, top_k-len(leaders))])
    return [(scores[k], metadata[k]) for k in ordered if k in selected] + [
        (scores[k], metadata[k]) for k in ordered if k not in selected]



