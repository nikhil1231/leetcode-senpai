"""The LeetCode problem index (catalog.py) and the core/explored split in topic stats."""
import pytest

from server import catalog, leetcode, scheduler


def row(slug, likes, dislikes, difficulty="Medium", category="Two Pointers", paid=False, id=1):
    return {"id": id, "slug": slug, "title": slug.replace("-", " ").title(), "difficulty": difficulty,
            "paid": paid, "ac_rate": 50.0, "tags": [], "likes": likes, "dislikes": dislikes, "category": category}


ROWS = [
    row("gem", 20000, 1500, id=10),            # 93%, many votes
    row("tiny-gem", 290, 10, id=11),           # 97%, few votes
    row("bad", 100, 900, id=12),
    row("locked", 9000, 300, paid=True, id=13),
    row("core-one", 5000, 100, id=14),
    row("done-on-lc", 5000, 100, id=15),
    row("tried-here", 5000, 100, id=16),
    row("hard-one", 8000, 200, difficulty="Hard", id=17),
]
PROBLEMS = [
    {"slug": "core-one", "in_library": True, "packs": ["neetcode150"], "neetcode_category": "Two Pointers"},
    {"slug": "tried-here", "in_library": False, "packs": [], "neetcode_category": "Two Pointers"},
]
ATTEMPTS = [{"id": "a1", "slug": "tried-here", "solved_at": 1, "confidence": 3, "independence": "solo"}]
STATUS = {"ac": ["done-on-lc"], "tried": []}


def annotated():
    return catalog.annotate(ROWS, PROBLEMS, ATTEMPTS, STATUS)


def test_wilson_discounts_small_samples():
    assert catalog.wilson(20000, 1500) > catalog.wilson(29, 1)
    assert catalog.wilson(0, 0) == 0.0


def test_annotate_marks_where_each_problem_stands():
    by = {r["slug"]: r for r in annotated()}
    assert by["core-one"]["pool"] == "core" and not by["core-one"]["fresh"]
    assert by["tried-here"]["pool"] == "explored" and by["tried-here"]["attempted"]
    assert by["done-on-lc"]["leetcode"] == "solved" and not by["done-on-lc"]["fresh"]
    assert by["gem"]["fresh"] and by["gem"]["like_ratio"] == pytest.approx(0.9302, abs=1e-3)


def test_search_fresh_applies_the_quality_bar_and_ranks_by_score():
    res = catalog.search(annotated(), min_ratio=0.85, min_votes=500)
    slugs = [r["slug"] for r in res["rows"]]
    assert set(slugs) == {"gem", "locked", "hard-one"}   # under the bar, or already seen, are out
    scores = [r["score"] for r in res["rows"]]
    assert scores == sorted(scores, reverse=True)
    assert res["total"] == 3


def test_search_premium_filter():
    rows = annotated()
    assert all(not r["paid"] for r in catalog.search(rows, premium="hide")["rows"])
    assert [r["slug"] for r in catalog.search(rows, premium="only")["rows"]] == ["locked"]
    assert "locked" in [r["slug"] for r in catalog.search(rows, premium="any")["rows"]]


def test_search_by_name_or_number_ignores_the_bar():
    rows = annotated()
    assert [r["slug"] for r in catalog.search(rows, q="tiny", min_ratio=0.9, min_votes=1000)["rows"]] == ["tiny-gem"]
    assert [r["slug"] for r in catalog.search(rows, q="#12", show="all")["rows"]] == ["bad"]


def test_search_show_explored_and_saved():
    rows = annotated()
    assert [r["slug"] for r in catalog.search(rows, show="explored")["rows"]] == ["tried-here"]
    saved = catalog.annotate(ROWS, PROBLEMS + [{"slug": "gem", "in_library": False, "saved": True}], [], {})
    assert [r["slug"] for r in catalog.search(saved, show="saved")["rows"]] == ["gem"]


def test_search_pages():
    rows = annotated()
    first = catalog.search(rows, show="all", sort="number", limit=3)
    second = catalog.search(rows, show="all", sort="number", limit=3, offset=3)
    assert [r["id"] for r in first["rows"] + second["rows"]] == [10, 11, 12, 13, 14, 15]
    assert first["total"] == len(ROWS)


def test_pick_is_best_fresh_in_category():
    got = catalog.pick(annotated(), category="Two Pointers", difficulty="Medium", min_ratio=0.85,
                       min_votes=500, premium="hide")
    assert got["slug"] == "gem"
    assert catalog.pick(annotated(), category="Graphs") is None


def test_is_unseen():
    assert catalog.is_unseen("gem", PROBLEMS, ATTEMPTS, STATUS)
    assert not catalog.is_unseen("core-one", PROBLEMS, ATTEMPTS, STATUS)
    assert not catalog.is_unseen("tried-here", PROBLEMS, ATTEMPTS, STATUS)
    assert not catalog.is_unseen("done-on-lc", PROBLEMS, ATTEMPTS, STATUS)


def test_focus_category_prefers_weakest_started():
    topics = [{"category": "Graphs", "solved": 0}, {"category": "Trees", "solved": 2}]
    assert catalog.focus_category(topics) == "Trees"
    assert catalog.focus_category([{"category": "Graphs", "solved": 0}]) == "Graphs"


async def test_refresh_builds_index_and_status(store, monkeypatch):
    pages = {0: {"total": 2, "rows": [
        {"id": 1, "slug": "two-sum", "title": "Two Sum", "difficulty": "Easy", "ac_rate": 50.0, "paid": False,
         "tags": ["Array", "Hash Table"], "status": "ac"},
        {"id": 2, "slug": "locked", "title": "Locked", "difficulty": "Hard", "ac_rate": 30.0, "paid": True,
         "tags": ["Graph"], "status": None}]}}

    async def fake_page(skip, auth=None, client=None):
        return pages[skip]

    async def fake_votes(slugs, auth=None, client=None):
        return {"two-sum": (100, 5)}
    monkeypatch.setattr(leetcode, "problem_index_page", fake_page)
    monkeypatch.setattr(leetcode, "votes", fake_votes)
    res = await catalog.refresh(store, {"session": "x"})
    assert res["error"] is None
    cat = store.get_catalog()
    assert cat["meta"]["count"] == 2 and cat["meta"]["voted"] == 1 and cat["meta"]["premium"] == 1
    by = {r["slug"]: r for r in cat["rows"]}
    assert by["locked"]["paid"] is True and by["locked"]["category"] == "Graphs"
    assert store.get_catalog_status()["ac"] == ["two-sum"]
    assert not catalog.is_stale(cat["meta"])


async def test_refresh_keeps_old_index_when_listing_fails(store, monkeypatch):
    store.put_catalog({"version": catalog.VERSION, "fetched_at": 1, "count": 1}, [row("gem", 1, 1)])

    async def boom(skip, auth=None, client=None):
        raise RuntimeError("down")
    monkeypatch.setattr(leetcode, "problem_index_page", boom)
    monkeypatch.setattr(catalog, "_retry", lambda call, delay: call())
    res = await catalog.refresh(store, None)
    assert res["error"] and store.get_catalog()["rows"][0]["slug"] == "gem"


# ---- core vs all in topic stats ---------------------------------------------------
LIB = [{"slug": f"core-{i}", "in_library": True, "packs": ["neetcode150"], "neetcode_category": "Graphs"}
       for i in range(4)]
EXPLORED = [{"slug": "new-graph", "in_library": False, "packs": [], "neetcode_category": "Graphs"},
            {"slug": "odd-one", "in_library": False, "packs": [], "neetcode_category": "Unclassified"},
            {"slug": "browsed", "in_library": False, "packs": [], "neetcode_category": "Graphs"}]


def att(slug, i, conf=3, ind="solo", **kw):
    return {"id": f"a{i}", "slug": slug, "solved_at": 1000 + i, "confidence": conf, "independence": ind,
            "submission_id": i, "source": "auto", "kind": "adhoc", **kw}


ATTS = [att("core-0", 1, conf=1, ind="solution"), att("new-graph", 2, unseen=True), att("odd-one", 3)]


def test_core_scope_is_unchanged_by_explored_solves():
    core = {t["category"]: t for t in scheduler.topic_stats(LIB + EXPLORED, ATTS)}
    before = {t["category"]: t for t in scheduler.topic_stats(LIB + EXPLORED, ATTS[:1])}
    assert core["Graphs"] == before["Graphs"]
    assert "explored_solved" not in core["Graphs"] and "Unclassified" not in core


def test_all_scope_counts_explored_toward_mastery_not_coverage():
    core = {t["category"]: t for t in scheduler.topic_stats(LIB + EXPLORED, ATTS)}["Graphs"]
    every = {t["category"]: t for t in scheduler.topic_stats(LIB + EXPLORED, ATTS, scope="all")}
    g = every["Graphs"]
    assert (g["total"], g["solved"], g["coverage"]) == (core["total"], core["solved"], core["coverage"])
    assert g["explored_solved"] == 1 and g["unseen_solved"] == 1 and g["explored_tried"] == 1
    assert g["mastery"] > core["mastery"]
    assert every["Unclassified"]["explored_solved"] == 1 and every["Unclassified"]["total"] == 0


def test_all_scope_tree_puts_unclassified_in_other():
    fams = {f["family"]: f for f in scheduler.topic_tree(LIB + EXPLORED, [att("odd-one", 3)], scope="all")}
    assert fams["Other"]["topics"][0]["category"] == "Unclassified"
    assert fams["Other"]["explored_solved"] == 1
    assert "Other" not in {f["family"] for f in scheduler.topic_tree(LIB + EXPLORED, [att("odd-one", 3)])}


def test_explored_slugs_needs_an_attempt_or_a_save():
    problems = LIB + EXPLORED + [{"slug": "kept", "in_library": False, "saved": True}]
    assert scheduler.explored_slugs(problems, [att("new-graph", 1)]) == {"new-graph", "kept"}


def test_overview_header_counts_the_core_library_only():
    reviews = [{"slug": "core-0", "due_date": "2026-01-01"}, {"slug": "new-graph", "due_date": "2026-01-01"}]
    import datetime as dt
    ov = scheduler.overview(LIB + EXPLORED, ATTS, reviews, today=dt.date(2026, 2, 1))
    assert (ov["solved"], ov["total_problems"], ov["due_reviews"]) == (1, 4, 1)
