"""Pack import + discover engine tests (LeetCode client mocked)."""
import pytest

from server import importer, leetcode, packs


@pytest.fixture
def fake_lc(monkeypatch):
    async def fake_question(slug, auth=None):
        table = {
            "two-sum": dict(likes=50000, dislikes=1600, ac="Easy", tags=["Array", "Hash Table"]),
            "3sum": dict(likes=30000, dislikes=2800, ac="Medium", tags=["Array", "Two Pointers"]),
            "some-bad-problem": dict(likes=100, dislikes=900, ac="Hard", tags=["Array"]),
            "hidden-gem": dict(likes=9000, dislikes=200, ac="Medium", tags=["Two Pointers"]),
        }
        d = table.get(slug)
        if not d:
            return None
        votes = d["likes"] + d["dislikes"]
        return {
            "frontend_id": 1, "title": slug.replace("-", " ").title(),
            "difficulty": d["ac"], "tags": d["tags"], "paid_only": False,
            "likes": d["likes"], "dislikes": d["dislikes"],
            "like_ratio": round(d["likes"] / votes, 4), "ac_rate": 50.0,
            "similar_slugs": [],
        }
    monkeypatch.setattr(leetcode, "question", fake_question)


def test_pack_registry_has_expected():
    assert "neetcode150" in packs.pack_names()
    assert "blind75" in packs.pack_names()
    assert len(packs.get_pack("neetcode150")["slugs"]) == 150


def test_category_from_tags_fallback():
    assert packs.category_from_tags(["Two Pointers"]) == "Two Pointers"
    assert packs.category_from_tags(["Nonsense"]) == "Unclassified"


async def test_import_pack_marks_library(store, fake_lc):
    res = await importer.import_pack(store, "blind75", auth=None, fetch_metadata=True)
    assert res["total"] == len(packs.BLIND_75)
    p = store.get_problem("two-sum")
    assert p["in_library"] is True
    assert "blind75" in p["packs"]


async def test_import_pack_unions_packs(store, fake_lc):
    await importer.import_pack(store, "blind75", fetch_metadata=True)
    await importer.import_pack(store, "grind75", fetch_metadata=True)
    p = store.get_problem("two-sum")
    assert "blind75" in p["packs"] and "grind75" in p["packs"]


async def test_import_problem_single(store, fake_lc):
    res = await importer.import_problem(store, "hidden-gem")
    assert res["category"] == "Two Pointers"
    assert store.get_problem("hidden-gem")["in_library"] is True
