"""Blind starts ("Surprise me"), the plan drill and the stuck notes endpoint. No network, no LLM unless faked."""
from tests.test_editor_api import client, _start  # noqa: F401  (the fixture)
from server import main, scheduler


def test_surprise_pool_is_unattempted_core_dsa_only():
    problems = [{"slug": "a", "difficulty": "Easy", "neetcode_category": "Arrays & Hashing", "in_library": True},
                {"slug": "b", "difficulty": "Easy", "neetcode_category": "Arrays & Hashing", "in_library": True},
                {"slug": "c", "difficulty": "Easy", "neetcode_category": "Arrays & Hashing", "in_library": False},
                {"slug": "d", "difficulty": "Easy", "neetcode_category": "SQL Basics", "in_library": True}]
    pool = scheduler.surprise_pool(problems, [{"slug": "a", "kind": "new"}])
    assert [p["slug"] for p in pool] == ["b"]


def test_surprise_gives_only_a_title_and_the_run_hides_difficulty_and_pace(client):
    r = client.get("/api/surprise").json()
    assert r == {"slug": "two-sum", "title": "Two Sum", "left": 1}
    active = client.post("/api/session/start", json={"slug": "two-sum", "surface": "editor", "blind": True}).json()["active"]
    assert active["blind"] is True and active["difficulty"] is None and active["par_sec"] is None
    assert active["knowledge"] is False
    assert client.get("/api/session/active").json()["active"]["difficulty"] is None


def test_an_ordinary_run_still_shows_difficulty(client):
    active = client.post("/api/session/start", json={"slug": "two-sum", "surface": "editor"}).json()["active"]
    assert active["blind"] is False and active["difficulty"] == "Easy"


def test_sql_runs_skip_the_stuck_checklist(client):
    client.store.upsert_problem({"slug": "big-countries", "title": "Big Countries", "difficulty": "Easy",
                                 "neetcode_category": "SQL Basics", "in_library": True, "url": "u"})
    active = client.post("/api/session/start", json={"slug": "big-countries"}).json()["active"]
    assert active["knowledge"] is True


def test_a_plan_drill_without_an_llm_keeps_the_plan_and_schedules_nothing(client, monkeypatch):
    monkeypatch.setattr(main.llm, "enabled", lambda settings=None: False)
    client.store.upsert_problem({"slug": "two-sum", "canonical_summary": {"key_ideas": ["map each value to its index"], "time": "O(n)"}})
    nxt = client.get("/api/plan-drill/next").json()
    assert nxt == {"slug": "two-sum", "title": "Two Sum"}
    r = client.post("/api/plan-drill", json={"slug": "two-sum", "approach": "hash map of seen values", "complexity_time": "O(n)"}).json()
    assert r["grade"] is None and r["llm"] is False and r["key_ideas"] == ["map each value to its index"]
    assert r["difficulty"] == "Easy"
    drills = client.store.list_knowledge("plan_drills")
    assert len(drills) == 1 and drills[0]["approach"] == "hash map of seen values"
    assert client.store.list_attempts() == [] and client.store.list_reviews() == []
    # Still new: Surprise me can still pick it.
    assert client.get("/api/surprise").json()["slug"] == "two-sum"


def test_a_plan_drill_is_graded_like_a_solve_plan_and_feeds_the_stuck_notes(client, monkeypatch):
    async def extract_or_error(task, payload, settings=None):
        assert task == "grade_plan" and payload["code"] is None and payload["predicted_approach"] == "two loops"
        return {"approach_verdict": "partial", "pattern_verdict": "unknown", "missing_step": "a hash map of complements",
                "note": "Right idea for correctness, but quadratic."}, None

    async def canonical(store, slug):
        return {"key_ideas": ["complement lookup"], "time": "O(n)", "space": "O(n)"}
    monkeypatch.setattr(main.llm, "enabled", lambda settings=None: True)
    monkeypatch.setattr(main.enrich.llm, "extract_or_error", extract_or_error)
    monkeypatch.setattr(main.enrich.coach, "ensure_canonical", canonical)
    r = client.post("/api/plan-drill", json={"slug": "two-sum", "approach": "two loops"}).json()
    assert r["grade"]["approach_verdict"] == "partial" and r["key_ideas"] == ["complement lookup"]
    notes = client.get("/api/stuck-notes").json()
    assert notes["missed_steps"] == [{"title": "Two Sum", "step": "a hash map of complements"}]
