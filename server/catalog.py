"""LeetCode's algorithm problems as a local, searchable index: what Discover searches.

A refresh pages the problem list (100 a page) and asks for likes and dislikes in
aliased batches of 100, about 90 requests in all, then stores one compact row per
problem through store.put_catalog. With the cookie, the account's solved and tried
status comes along and is kept per user, so "never seen" also leaves out problems
done on leetcode.com before this app knew about them.

Rows: {id, slug, title, difficulty, paid, ac_rate, tags, likes, dislikes, category}.
`paid` is LeetCode Premium. Searching and picking are pure functions over rows plus
the user's problems, attempts and status, so they test without I/O.
"""
import asyncio
import math
import time

import httpx

from . import curriculum, leetcode, scheduler

VERSION = 1
STALE_DAYS = 14
POLITE_DELAY = 0.4  # between LeetCode calls; tests set 0
SORTS = ("score", "ratio", "votes", "acceptance", "number")
SHOWS = ("fresh", "all", "explored", "saved")
PREMIUM = ("any", "hide", "only")

_state = {"running": False, "phase": None, "done": 0, "total": 0, "error": None, "finished_at": None}


def progress():
    return dict(_state)


# ---- pure ------------------------------------------------------------------------
def votes_of(row):
    return (row.get("likes") or 0) + (row.get("dislikes") or 0)


def like_ratio(row):
    n = votes_of(row)
    return round(row["likes"] / n, 4) if n and row.get("likes") is not None else None


def wilson(likes, dislikes, z=1.96):
    """Lower bound of the 95% interval on the like ratio. A 97% problem with 30
    votes ranks below a 93% one with 20,000, because the first could easily be worse."""
    n = (likes or 0) + (dislikes or 0)
    if not n:
        return 0.0
    p = likes / n
    centre = p + z * z / (2 * n)
    spread = z * math.sqrt(p * (1 - p) / n + z * z / (4 * n * n))
    return round((centre - spread) / (1 + z * z / n), 4)


def is_stale(meta, now=None):
    if not meta or meta.get("version") != VERSION:
        return True
    return (now or time.time()) - (meta.get("fetched_at") or 0) > STALE_DAYS * 86400


def annotate(rows, problems, attempts, status=None):
    """Each row with where it stands for you: `pool` core/explored/None, `leetcode`
    solved/tried/None (from your account), `saved`, `attempted` here, and `fresh`
    (none of those: a problem you have never seen)."""
    status = status or {}
    by_slug = {p["slug"]: p for p in problems}
    explored = scheduler.explored_slugs(problems, attempts)
    tried_here = {a.get("slug") for a in attempts}
    ac, tried = set(status.get("ac") or ()), set(status.get("tried") or ())
    out = []
    for r in rows:
        slug = r["slug"]
        p = by_slug.get(slug)
        pool = "core" if p and scheduler._in_library(p) else "explored" if slug in explored else None
        lc = "solved" if slug in ac else "tried" if slug in tried else None
        attempted = slug in tried_here
        out.append({**r, "category": (p or {}).get("neetcode_category") or r.get("category"),
                    "pool": pool, "leetcode": lc, "attempted": attempted,
                    "saved": bool(p and p.get("saved")),
                    "fresh": pool is None and lc is None and not attempted,
                    "like_ratio": like_ratio(r), "votes": votes_of(r),
                    "score": wilson(r.get("likes"), r.get("dislikes"))})
    return out


def _sort_key(sort):
    if sort == "ratio":
        return lambda r: (-(r["like_ratio"] or 0), -r["votes"])
    if sort == "votes":
        return lambda r: -r["votes"]
    if sort == "acceptance":
        return lambda r: -(r.get("ac_rate") or 0)
    if sort == "number":
        return lambda r: r.get("id") or 10 ** 6
    return lambda r: (-r["score"], -r["votes"])


def search(rows, q="", category="", difficulty="", min_ratio=0.0, min_votes=0,
           show="fresh", premium="any", sort="score", limit=50, offset=0):
    """Filter annotated rows. `show`: fresh (never seen), all, explored, saved.
    `premium`: any, hide or only. Returns {total, rows} for one page."""
    q = (q or "").strip().lower()
    num = int(q.lstrip("#")) if q.lstrip("#").isdigit() else None

    def keep(r):
        if q and not (num is not None and r.get("id") == num) \
                and q not in r["title"].lower() and q not in r["slug"]:
            return False
        if category and r.get("category") != category:
            return False
        if difficulty and r.get("difficulty") != difficulty:
            return False
        if premium == "hide" and r.get("paid") or premium == "only" and not r.get("paid"):
            return False
        if show == "fresh" and not r["fresh"]:
            return False
        if show == "explored" and r["pool"] != "explored":
            return False
        if show == "saved" and not r["saved"]:
            return False
        # The quality bar applies to browsing; a problem looked up by name always shows.
        if not q and ((r["like_ratio"] or 0) < min_ratio or r["votes"] < min_votes):
            return False
        return True
    hits = sorted((r for r in rows if keep(r)), key=_sort_key(sort))
    return {"total": len(hits), "rows": hits[offset:offset + limit]}


def pick(rows, category="", difficulty="", min_ratio=0.0, min_votes=0, premium="any"):
    """The best-rated problem you have never seen that clears the bar, or None."""
    hits = search(rows, category=category, difficulty=difficulty, min_ratio=min_ratio,
                  min_votes=min_votes, show="fresh", premium=premium, limit=1)["rows"]
    return hits[0] if hits else None


def focus_category(topics):
    """Where "something new" goes by default: the weakest core topic you have
    started (topic_stats is weakest first), else the first one."""
    started = [t for t in topics if t.get("solved")]
    return (started or topics or [{}])[0].get("category") or ""


def is_unseen(slug, problems, attempts, status=None):
    """True when starting `slug` now would be a first look: outside the core
    library, never attempted here, and not solved or tried on LeetCode."""
    p = next((x for x in problems if x["slug"] == slug), None)
    if p and scheduler._in_library(p):
        return False
    if any(a.get("slug") == slug for a in attempts):
        return False
    status = status or {}
    return slug not in set(status.get("ac") or ()) and slug not in set(status.get("tried") or ())


# ---- refresh (I/O) -----------------------------------------------------------------
def _row(q):
    return {"id": q["id"], "slug": q["slug"], "title": q["title"], "difficulty": q["difficulty"],
            "paid": q["paid"], "ac_rate": q["ac_rate"], "tags": q["tags"],
            "likes": None, "dislikes": None,
            "category": curriculum.classify(q["slug"], q["tags"])["neetcode_category"]}


async def _retry(call, delay):
    try:
        return await call()
    except Exception:
        await asyncio.sleep(max(delay, 1.0) * 3)
        return await call()


async def refresh(store, auth=None, delay=None):
    """Rebuild the index. One at a time per process; a failed list fetch keeps the
    old index, a failed vote batch keeps that batch's old counts."""
    if _state["running"]:
        return progress()
    delay = POLITE_DELAY if delay is None else delay
    _state.update(running=True, phase="list", done=0, total=0, error=None)
    try:
        old = {r["slug"]: r for r in store.get_catalog()["rows"]}
        rows, ac, tried = [], [], []
        async with httpx.AsyncClient() as client:
            skip = 0
            while True:
                page = await _retry(lambda: leetcode.problem_index_page(skip, auth, client), delay)
                _state["total"] = page["total"] or 0
                for q in page["rows"]:
                    rows.append(_row(q))
                    if q["status"] == "ac":
                        ac.append(q["slug"])
                    elif q["status"] == "notac":
                        tried.append(q["slug"])
                _state["done"] = len(rows)
                skip += leetcode.INDEX_PAGE
                if not page["rows"] or skip >= _state["total"]:
                    break
                await asyncio.sleep(delay)
            _state.update(phase="votes", done=0, total=len(rows))
            for i in range(0, len(rows), leetcode.INDEX_PAGE):
                batch = rows[i:i + leetcode.INDEX_PAGE]
                slugs = [r["slug"] for r in batch]
                try:
                    got = await _retry(lambda: leetcode.votes(slugs, auth, client), delay)
                except Exception:
                    got = {}
                for r in batch:
                    likes, dislikes = got.get(r["slug"]) or (
                        (old.get(r["slug"]) or {}).get("likes"), (old.get(r["slug"]) or {}).get("dislikes"))
                    r["likes"], r["dislikes"] = likes, dislikes
                _state["done"] = i + len(batch)
                await asyncio.sleep(delay)
        if not rows:
            raise RuntimeError("LeetCode returned no problems")
        voted = sum(1 for r in rows if r["likes"] is not None)
        store.put_catalog({"version": VERSION, "fetched_at": int(time.time()), "count": len(rows),
                           "voted": voted, "premium": sum(1 for r in rows if r["paid"])}, rows)
        if leetcode.has_auth(auth):
            store.put_catalog_status({"ac": ac, "tried": tried, "fetched_at": int(time.time())})
        _state["finished_at"] = int(time.time())
    except Exception as e:
        _state["error"] = f"Index refresh failed: {e}"
    finally:
        _state.update(running=False, phase=None)
    return progress()
