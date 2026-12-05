"""Run the real API on an in-memory FakeStore seeded with a plausible history. No Firestore, no network, no LLM.

    uv run scripts/dev_fake_server.py            # http://127.0.0.1:8000
    FAKE_CHAT=1 uv run scripts/dev_fake_server.py   # chats (and the debrief) answer with canned replies, streamed slowly
    REAL_CHAT=1 LOCALROUTER_URL=http://127.0.0.1:8787/api/v1 uv run scripts/dev_fake_server.py   # real chat via LocalRouter
    CONCURRENCY_JSON='/tmp/q_*.json' uv run scripts/dev_fake_server.py   # with generated concurrency questions
    FAKE_SPRINT_AI=1 uv run scripts/dev_fake_server.py   # pattern sprint AI questions from canned, slow model replies

Auth is bypassed and nothing is persisted, so it is the safe thing to point `web/` (or a browser) at while
building UI. Model calls are rejected, so every LLM feature shows its non-LLM state. With FAKE_CHAT the plain chats
(page coach, tutor) answer with a canned reply instead, never touching the network, to build and check chat UI.
"""
import asyncio
import os
import sys
import tempfile

os.environ.setdefault("AUTH_MODE", "local")
sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

import uvicorn  # noqa: E402
from fastapi.testclient import TestClient  # noqa: E402

from server import auth, catalog, config, connectivity, llm, main, packs, poller  # noqa: E402
from server.neetcode150 import NEETCODE_150  # noqa: E402
from tests.fake_store import FakeStore  # noqa: E402

DIFFICULTY = ["Easy", "Medium", "Medium", "Hard"]
PREMIUM = ("graph-valid-tree", "meeting-rooms", "meeting-rooms-ii", "alien-dictionary", "walls-and-gates",
           "encode-and-decode-strings", "number-of-connected-components-in-an-undirected-graph")


def seed(store):
    n = 0
    for category, slugs in NEETCODE_150.items():
        for i, slug in enumerate(slugs):
            n += 1
            store.upsert_problem({
                "slug": slug, "title": slug.replace("-", " ").title(), "difficulty": DIFFICULTY[(n + i) % 4],
                "neetcode_category": category, "in_library": True, "frontend_id": n,
                "packs": ["neetcode150"], "url": f"https://leetcode.com/problems/{slug}/", "similar_slugs": [],
            })
    for slug in PREMIUM:   # judged locally (server/premium), as with no LeetCode Premium
        if store.get_problem(slug):
            store.upsert_problem({"slug": slug, "paid_only": True})
    for name in ("concurrency", "sql"):   # practice for the Fundamentals lessons
        for slug, category in packs.get_pack(name)["category_map"].items():
            n += 1
            store.upsert_problem({
                "slug": slug, "title": slug.replace("-", " ").title(), "difficulty": DIFFICULTY[n % 2],
                "neetcode_category": category, "in_library": True, "frontend_id": n,
                "packs": [name], "url": f"https://leetcode.com/problems/{slug}/", "similar_slugs": [],
            })


EXTRA_TOPICS = ["Two Pointers", "Graphs", "1-D DP", "Trees", "Sliding Window", "Greedy"]


def seed_catalog(store):
    """A small offline problem index for Discover: the seeded library plus 60 made-up problems outside it,
    with a spread of likes, a few Premium, one your LeetCode account has already solved and one with no tag."""
    import time
    rows = [{**{k: p.get(k) for k in ("slug", "title", "difficulty")}, "id": p["frontend_id"], "paid": False,
             "ac_rate": 55.0, "tags": [], "likes": 4000 + 37 * i, "dislikes": 150 + 11 * i, "category": p["neetcode_category"]}
            for i, p in enumerate(store.list_problems())]
    for i in range(60):
        cat = EXTRA_TOPICS[i % len(EXTRA_TOPICS)] if i != 59 else "Unclassified"
        rows.append({"id": 1000 + i, "slug": f"explore-problem-{i}", "title": f"Explore Problem {i}",
                     "difficulty": DIFFICULTY[i % 4], "paid": i % 7 == 3, "ac_rate": 30.0 + i % 40,
                     "tags": [], "likes": 300 + (i * 977) % 15000, "dislikes": 40 + (i * 313) % 2500, "category": cat})
    store.put_catalog({"version": catalog.VERSION, "fetched_at": int(time.time()) - 3 * 86400, "count": len(rows),
                       "voted": len(rows), "premium": sum(r["paid"] for r in rows)}, rows)
    store.put_catalog_status({"ac": ["explore-problem-1"], "tried": [], "fetched_at": int(time.time())})
    by_slug = {r["slug"]: r for r in rows}

    async def fake_refresh(store, auth=None, delay=None):   # the real one pages leetcode.com
        cat = store.get_catalog()
        store.put_catalog({**cat["meta"], "fetched_at": int(time.time())}, cat["rows"])
        return catalog.progress()
    catalog.refresh = fake_refresh

    async def fake_import(store, slug, auth=None, pack_name="custom"):   # the real one asks LeetCode for metadata
        r = by_slug.get(slug)
        if not r:
            return None
        existing = store.get_problem(slug) or {}
        have = list(existing.get("packs") or [])
        if pack_name and pack_name not in have:
            have.append(pack_name)
        store.upsert_problem({"slug": slug, "title": r["title"], "difficulty": r["difficulty"], "frontend_id": r["id"],
                              "neetcode_category": r["category"], "url": f"https://leetcode.com/problems/{slug}/",
                              "packs": have, "in_library": bool(have), "similar_slugs": []})
        return {"slug": slug, "title": r["title"], "category": r["category"], "difficulty": r["difficulty"]}
    main.importer.import_problem = fake_import


def log_history(client):
    """Solve the first few problems of each category, with a spread of confidence and independence."""
    plan = [(3, "solo"), (2, "hints"), (1, "solution"), (3, "solo"), (2, "solo")]
    k = 0
    for slugs in NEETCODE_150.values():
        for i, slug in enumerate(slugs[:4]):
            conf, ind = plan[(k + i) % len(plan)]
            res = client.post("/api/attempt/manual", json={
                "slug": slug, "time_taken_sec": 300 + 137 * ((k + i) % 7), "confidence": conf, "independence": ind,
                "approach": "Hash map" if i % 2 else "Two pointers",
                "complexity_time": "O(n)", "complexity_space": "O(n)",
            })
            client.post(f"/api/attempt/{res.json()['attempt_id']}/dismiss-annotation")   # nothing waits to be annotated
        k += 1


TUTOR_REPLY = """Good start.<private>He has the miss storm but not the fix.</private> When every key changes at once, **every read misses** and goes to the database together.

- The cache is cold for all keys at the same moment.
- The database sees the whole read load, not the usual 5%.

[[note knows mass misses]]Here is the picture:

```diagram
title: Cold cache
nodes:
  - {id: app, label: App, at: [0, 0]}
  - {id: db, label: Database, at: [2, 0]}
edges:
  - [app, db, every read]
```

What would you do to stop the stampede? Try this one.
[[activity b1]]"""
COACH_REPLY = """`exp >>= 1` halves the exponent, so each loop **consumes one bit**. Your `exp -= 1` only removes one multiplication.

```python
while exp:
    if exp & 1:
        result *= base
    base *= base
    exp >>= 1
```

That is why it runs in O(log n) rather than O(n)."""


DEBRIEF_REPLY = {
    "debrief": "Finding the cycle with a DFS and then taking its last edge in input order is a lovely idea, and you had "
               "it in the conversation before writing any code. Passing the parent in so the edge you came along "
               "isn't read as a cycle was exactly the right next step.\n\nMost of the active time went on turning "
               "\"I've found the cycle\" into the list of its edges. Your printed runs show you checking the path at "
               "each step, which is a good way to debug, and the finish was guided once the approach was explained.",
    "went_well": ["The cycle idea came early, in your own words", "Printing the path to see what the DFS was doing"],
    "next_time": "When a plan has a few moving parts, write each step as one line saying what it returns before "
                 "coding it.",
    "pattern": "In your last few graph solves the idea came quickly and the time went on pinning down one step.",
    "missed_edge_cases": [],
}


def fake_reply(messages):
    """The tutor's prompt asks for <private> notes and markers, the debrief for JSON; every other chat gets a plain
    reply."""
    if '"next_time"' in messages[0]["content"]:
        import json
        return json.dumps(DEBRIEF_REPLY)
    return TUTOR_REPLY if "<private>" in messages[0]["content"] else COACH_REPLY


def seed_recorded_solve(store):
    """An Accepted from the editor waiting for its post-solve modal: a recording with a break and printed runs, and a
    coach conversation, so the debrief has something to read."""
    import time as _time
    from server import recording
    code0, code1 = "class Solution:\n    pass\n", "class Solution:\n    def f(self):\n        return 1\n"
    events = [{"t": 0, "k": "c", "code": code0}, {"t": 40_000, "k": "d", "f": 0, "to": 0, "s": "# dfs\n"},
              {"t": 90_000, "k": "blur"}, {"t": 690_000, "k": "focus"},
              {"t": 720_000, "k": "run", "code": code0, "result": {"correct": 0, "total": 1, "stdout": "path [1, 2, 3]",
                                                                    "wrong": {"input": "[[1,2]]", "output": "null", "expected": "[2,3]"}}},
              {"t": 1_500_000, "k": "sub", "code": code1, "result": {"status": "Accepted", "correct": 40, "total": 40}}]
    sid = store.add_session({"slug": "redundant-connection", "status": "completed", "chat": [
        {"role": "me", "text": "dfs from a node, track the path, the first node seen twice closes the cycle"},
        {"role": "coach", "text": "Yes. How will you tell the edge you came along apart from a real cycle?"}]})
    store.save_recording(sid, {"events": recording.dump(events)})
    store.add_attempt({"slug": "redundant-connection", "solved_at": int(_time.time()), "time_taken_sec": 1500,
                       "via": "editor", "lang": "python3", "code": code1, "recording_id": sid,
                       "recording": recording.summary(events), "source": "editor"})


async def fake_stream(model, messages, options=None):
    text = fake_reply(messages)
    for i in range(0, len(text), 6):
        await asyncio.sleep(0.03)
        yield {"text": text[i:i + 6]}
    yield {"model": "fake/chat", "usage": {}}


def fake_sprint_ai():
    """Sprint AI questions written by canned replies (1.5 s each), through the real checks: every third question is
    misread by the "checker" once, so the repair round runs too."""
    import re
    import time
    import types
    from server import sprint_gen
    from server.coding import model_io
    state = {"n": 0, "pattern": None}

    def ask_json(area, system, user, **kw):
        time.sleep(1.5)
        if system == sprint_gen.WRITER:
            state["n"] += 1
            state["pattern"] = re.search(r'the pattern "([^"]+)"', user).group(1)
            n = state["n"]
            html = (f"<p>A warehouse robot logs {n} kinds of parcel as an array <code>loads</code>. Return the fewest moves "
                    "needed so that no two neighbouring shelves hold the same kind, or -1 if it cannot be done.</p>"
                    "<p><strong>Example 1:</strong></p><pre>Input: loads = [1,1,2]\nOutput: 1\nExplanation: move one parcel.</pre>"
                    "<p><strong>Example 2:</strong></p><pre>Input: loads = [3]\nOutput: 0</pre>"
                    "<p><strong>Constraints:</strong></p><ul><li><code>1 &lt;= loads.length &lt;= 10^5</code></li></ul>")
            data = {"title": f"Parcel Shelves {n}", "statement_html": html, "signal": "Neighbouring states only depend on the previous shelf.",
                    "approach": "Scan once, keeping the best cost for each last kind.", "complexity": "O(n) time, O(1) space", "tags": ["Array"]}
        else:
            misread = state["n"] % 3 == 0 and "Correct" not in user and not state.get("repaired")
            state["repaired"] = misread
            data = {"pattern": "Greedy" if misread and state["pattern"] != "Greedy" else state["pattern"], "also": [],
                    "difficulty": "Medium", "examples": [{"n": 1, "matches": True}, {"n": 2, "matches": True}], "well_posed": True,
                    "issues": [], "approach": "One pass."}
        if kw.get("check"):
            kw["check"](data)
        return data, "fake/sprint"
    sprint_gen.model_io = types.SimpleNamespace(ask_json=ask_json, ModelError=model_io.ModelError,
                                                OutputLimitError=model_io.OutputLimitError, available=lambda: True)


def build():
    store = FakeStore("dev")
    seed(store)
    if os.environ.get("CAREER_JSON"):   # a Job Scout /api/senpai/context export, for the Experience pages
        import json, time
        ctx = json.load(open(os.environ["CAREER_JSON"]))
        store.put_senpai("senpai_career", "material", {k: ctx.get(k) or [] for k in ("stories", "questions", "general_answers", "applications")}
                         | {"fetched_at": time.time()})
    if os.environ.get("CONCURRENCY_JSON"):   # a glob of generated questions (one JSON each) for the custom concurrency list
        import glob, json
        from server.concurrency import queue as concurrency_queue
        for path in sorted(glob.glob(os.environ["CONCURRENCY_JSON"])):
            q = json.load(open(path))
            store.put_track_record(concurrency_queue.QK, q["id"], q)
    for name, module in list(sys.modules.items()):   # modules import get_store by name, so patch each binding
        if name.startswith("server") and hasattr(module, "get_store"):
            module.get_store = lambda uid: store
    connectivity.online = lambda: True
    config.PRACTICE_OFFLINE_PATH = os.path.join(tempfile.mkdtemp(prefix="senpai-fake-"), "practice_offline.json")
    config.OPENROUTER_API_KEY = None
    # A small offline catalog, so Settings > AI models has something to offer without calling OpenRouter.
    llm._catalog, llm._catalog_expires = [
        {"id": m, "supported_parameters": ["structured_outputs"],
         "architecture": {"input_modalities": ["text", "image"], "output_modalities": out}}
        for m, out in (("openai/gpt-6.1-terra", ["text"]), ("openai/gpt-6-luna", ["text"]), ("openai/gpt-6.2-sol", ["text"]), ("openai/gpt-6.2-astra", ["text"]),
                       ("deepseek/deepseek-v4.1-flash", ["text"]), ("google/gemini-nano-banana-2.1", ["image", "text"]))], float("inf")

    def reject(*args, **kwargs):
        raise RuntimeError("Model calls are off in the fake dev server")
    for name in ("_raw_generate", "_raw_transcribe", "_raw_image", "_raw_look"):
        setattr(llm, name, reject)
    if os.environ.get("REAL_CHAT") and config.LOCALROUTER_URL:
        # Real chat through LocalRouter (free) for trying conversation features; nothing is generated in the background.
        from server.coding import queue as coding_queue

        async def no_refill(*args, **kwargs):
            return None
        coding_queue.refill = no_refill
        # Opening a Premium problem writes its tests for real (server/premium), so the local judge can be tried.
    elif os.environ.get("FAKE_CHAT"):
        config.OPENROUTER_API_KEY = "fake"
        llm._raw_chat = lambda model, messages, options=None: {"content": fake_reply(messages), "model": "fake/chat", "usage": {}}
        llm._raw_chat_stream = fake_stream
        llm._local_models = lambda: frozenset({"anthropic/claude-opus-5.5"})   # so the debrief can be "written"
    else:
        llm._raw_chat = reject

    if os.environ.get("FAKE_SPRINT_AI"):
        fake_sprint_ai()

    async def no_leetcode(*args, **kwargs):   # the real poller would ask leetcode.com about a real account
        return []
    poller.check_active_sessions = poller.sweep_untracked_solves = no_leetcode
    main.app.dependency_overrides[auth.require_user] = lambda: "dev"
    main.app.dependency_overrides[auth.leetcode_auth] = lambda: None
    log_history(TestClient(main.app))
    seed_catalog(store)
    if os.environ.get("FAKE_CHAT"):
        seed_recorded_solve(store)
    return main.app


if __name__ == "__main__":
    uvicorn.run(build(), host="127.0.0.1", port=int(os.environ.get("PORT", "8000")), log_level="warning")
