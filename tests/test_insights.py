"""Insights + mock + gamify pure-logic tests."""
import copy
import datetime as dt
import time

from server import insights, mock, gamify


def _problems():
    return [
        {"slug": "two-sum", "title": "Two Sum", "difficulty": "Easy",
         "neetcode_category": "Arrays & Hashing", "in_library": True},
        {"slug": "3sum", "title": "3Sum", "difficulty": "Medium",
         "neetcode_category": "Two Pointers", "in_library": True},
        {"slug": "valid-anagram", "title": "Valid Anagram", "difficulty": "Easy",
         "neetcode_category": "Arrays & Hashing", "in_library": True},
    ]


def test_review_forecast_buckets_and_overdue():
    today = dt.date(2026, 1, 10)
    reviews = [
        {"slug": "a", "due_date": "2026-01-05"},   # overdue
        {"slug": "b", "due_date": "2026-01-10"},   # today -> bucket 0
        {"slug": "c", "due_date": "2026-01-12"},   # +2
    ]
    f = insights.review_forecast(reviews, days=30, today=today)
    assert f["overdue"] == 1
    assert f["counts"][0] == 1
    assert f["counts"][2] == 1


def test_time_trend_medians():
    today = dt.date(2026, 1, 10)
    base = int(dt.datetime(2026, 1, 5).timestamp())
    attempts = [
        {"slug": "two-sum", "time_taken_sec": 600, "solved_at": base},
        {"slug": "valid-anagram", "time_taken_sec": 1200, "solved_at": base + 100},
    ]
    trend = insights.time_to_solve_trend(_problems(), attempts, today=today)
    assert "Easy" in trend
    # median of 10 and 20 minutes = 15
    assert trend["Easy"][0]["median_min"] == 15.0


def test_pace_projection_positive_rate():
    today = dt.date(2026, 1, 10)
    now = int(dt.datetime(2026, 1, 9).timestamp())
    attempts = [{"slug": "two-sum", "solved_at": now},
                {"slug": "3sum", "solved_at": now}]
    p = insights.pace_projection(_problems(), attempts, today=today)
    assert p["remaining"] == 1
    assert p["eta"] is not None


def test_failure_modes_prefers_overrides():
    enr = [
        {"attempt_id": "1", "mistake_tags": ["off_by_one"],
         "user_overrides": {"tags": ["edge_case"]}},
        {"attempt_id": "2", "mistake_tags": ["off_by_one"]},
    ]
    fm = insights.failure_modes(enr)
    assert fm.get("edge_case") == 1
    assert fm.get("off_by_one") == 1


def test_failure_mode_attempts_newest_first_with_context():
    problems = [
        {**_problems()[0], "url": "https://lc/two-sum"},
        {**_problems()[1], "url": "https://lc/3sum"},
    ]
    attempts = [
        {"id": "old", "slug": "two-sum", "solved_at": 10, "kind": "adhoc",
         "source": "manual", "time_taken_sec": 900, "confidence": 2,
         "independence": "hints", "mistake_note": "missed empty input"},
        {"id": "new", "slug": "3sum", "solved_at": 20, "kind": "drill",
         "source": "auto", "time_taken_sec": 1200, "confidence": 1,
         "independence": "solution", "mistake_note": "index boundary"},
    ]
    enrichments = [
        {"attempt_id": "old", "mistake_tags": ["off_by_one"]},
        {"attempt_id": "new", "mistake_tags": ["off_by_one"]},
    ]

    rows = insights.failure_mode_attempts("off_by_one", problems, attempts, enrichments)

    assert [r["id"] for r in rows] == ["new", "old"]
    assert rows[0] == {
        "id": "new",
        "slug": "3sum",
        "solved_at": 20,
        "kind": "drill",
        "source": "auto",
        "time_taken_sec": 1200,
        "confidence": 1,
        "independence": "solution",
        "mistake_note": "index boundary",
        "mistake_tags": ["off_by_one"],
        "title": "3Sum",
        "difficulty": "Medium",
        "category": "Two Pointers",
        "url": "https://lc/3sum",
    }


def test_failure_mode_attempts_overrides_win_over_model_tags():
    attempts = [{"id": "1", "slug": "two-sum", "solved_at": 1}]
    enrichments = [
        {"attempt_id": "1", "mistake_tags": ["off_by_one"],
         "user_overrides": {"tags": ["edge_case"]}},
    ]

    rows = insights.failure_mode_attempts("off_by_one", _problems(), attempts, enrichments)

    assert rows == []
    assert insights.failure_mode_attempts("edge_case", _problems(), attempts, enrichments)[0]["id"] == "1"


def test_failure_mode_attempts_excludes_non_library_and_missing_problem_attempts():
    problems = [
        {**_problems()[0], "in_library": True},
        {"slug": "candidate", "title": "Candidate", "difficulty": "Easy",
         "neetcode_category": "Stack", "in_library": False},
    ]
    attempts = [
        {"id": "keep", "slug": "two-sum", "solved_at": 3},
        {"id": "drop-non-library", "slug": "candidate", "solved_at": 2},
        {"id": "drop-missing", "slug": "missing", "solved_at": 1},
    ]
    enrichments = [
        {"attempt_id": "keep", "mistake_tags": ["off_by_one"]},
        {"attempt_id": "drop-non-library", "mistake_tags": ["off_by_one"]},
        {"attempt_id": "drop-missing", "mistake_tags": ["off_by_one"]},
        {"attempt_id": "no-attempt", "mistake_tags": ["off_by_one"]},
    ]

    rows = insights.failure_mode_attempts("off_by_one", problems, attempts, enrichments)

    assert [r["id"] for r in rows] == ["keep"]


def test_failure_mode_attempts_unknown_tag_empty():
    attempts = [{"id": "1", "slug": "two-sum", "solved_at": 1}]
    enrichments = [{"attempt_id": "1", "mistake_tags": ["off_by_one"]}]

    rows = insights.failure_mode_attempts("unknown", _problems(), attempts, enrichments)

    assert rows == []


def test_prediction_accuracy_overall():
    problems = _problems()
    attempts = [{"id": "1", "slug": "two-sum"}, {"id": "2", "slug": "3sum"}]
    enr = [
        {"attempt_id": "1", "prediction_verdict": "correct"},
        {"attempt_id": "2", "prediction_verdict": "wrong"},
    ]
    acc = insights.prediction_accuracy(problems, attempts, enr)
    assert acc["graded"] == 2
    assert acc["overall_correct_rate"] == 0.5


def test_reconcile_plan_complexity_hit():
    rec = insights.reconcile_plan(
        {"complexity_target_time": "O(n)", "complexity_target_space": "O(1)"},
        {"inferred_time": "O(n)", "inferred_space": "O(1)"},
    )

    assert rec["complexity_time_hit"] is True
    assert rec["complexity_space_hit"] is True
    assert "hit" in rec["complexity_summary"]


def test_reconcile_plan_complexity_miss():
    rec = insights.reconcile_plan(
        {"complexity_target_time": "O(n)", "complexity_target_space": "O(1)"},
        {"inferred_time": "O(n log n)", "inferred_space": "O(n)"},
    )

    assert rec["complexity_time_hit"] is False
    assert rec["complexity_space_hit"] is False


def test_reconcile_plan_no_enrichment_unknowns():
    rec = insights.reconcile_plan({"planned_edge_cases": []}, None)

    assert rec["complexity_time_hit"] is None
    assert rec["complexity_space_hit"] is None
    assert rec["planned_edge_cases"] == []
    assert rec["edge_case_status"] == "unknown"


def test_reconcile_plan_edge_cases_caught_without_edge_signal():
    rec = insights.reconcile_plan(
        {"planned_edge_cases": [" duplicates ", "duplicates", "empty input"]},
        {"mistake_tags": ["implementation"]},
    )

    assert rec["planned_edge_cases"] == ["duplicates", "empty input"]
    assert rec["edge_case_status"] == "caught"


def test_reconcile_plan_edge_cases_missed_with_edge_signal():
    rec = insights.reconcile_plan(
        {"planned_edge_cases": ["duplicates"], "mistake_note": "Missed edge case"},
        {"mistake_tags": ["edge_case"], "mistake_summary": "empty input failed"},
    )

    assert rec["edge_case_status"] == "missed"
    assert "edge-case mistake" in rec["edge_case_summary"]


def test_prediction_accuracy_includes_sprint_verdicts_by_canonical_category():
    problems = _problems()
    attempts = [
        {"id": "s1", "slug": "two-sum", "kind": "sprint",
         "predicted_category": "Two Pointers"},
        {"id": "a1", "slug": "3sum", "kind": "adhoc",
         "predicted_category": "Arrays & Hashing"},
    ]
    enr = [
        {"attempt_id": "s1", "prediction_verdict": "wrong"},
        {"attempt_id": "a1", "prediction_verdict": "correct"},
    ]

    acc = insights.prediction_accuracy(problems, attempts, enr)

    assert acc["graded"] == 2
    assert acc["sprint_graded"] == 1
    assert acc["by_category"]["Arrays & Hashing"]["wrong"] == 1
    assert acc["by_category"]["Two Pointers"]["correct"] == 1
    assert acc["by_kind"]["sprint"]["wrong"] == 1


def test_prediction_accuracy_includes_plan_quality_metrics():
    attempts = [
        {"id": "1", "slug": "two-sum", "kind": "adhoc",
         "complexity_target_time": "O(n)", "complexity_target_space": "O(1)",
         "planned_edge_cases": ["empty"]},
        {"id": "2", "slug": "3sum", "kind": "sprint",
         "complexity_target_time": "O(n^2)", "planned_edge_cases": ["duplicates"]},
    ]
    enr = [
        {"attempt_id": "1", "prediction_verdict": "correct",
         "inferred_time": "O(n)", "inferred_space": "O(n)"},
        {"attempt_id": "2", "prediction_verdict": "wrong",
         "inferred_time": "O(n^2)", "mistake_tags": ["edge_case"]},
    ]

    acc = insights.prediction_accuracy(_problems(), attempts, enr)

    assert set(["by_category", "overall_correct_rate", "graded", "by_kind",
                "sprint_graded"]).issubset(acc)
    assert acc["plan_quality"]["complexity"]["compared"] == 3
    assert acc["plan_quality"]["complexity"]["hits"] == 2
    assert acc["plan_quality"]["complexity"]["hit_rate"] == 0.667
    assert acc["plan_quality"]["edge_cases"] == {
        "planned": 2, "caught": 1, "missed": 1, "unknown": 0,
    }


def test_confidence_calibration_detects_overconfident_category_and_top():
    attempts = [
        {"id": "1", "slug": "two-sum", "solved_at": 1, "confidence": 3,
         "independence": "solo", "solution_grade": {"score": 0}},
        {"id": "2", "slug": "valid-anagram", "solved_at": 2, "confidence": 3,
         "independence": "solo", "solution_grade": {"score": 1}},
        {"id": "3", "slug": "3sum", "solved_at": 3, "confidence": 2,
         "independence": "hints", "solution_grade": {"score": 4}},
    ]

    cal = insights.confidence_calibration(_problems(), attempts)

    assert cal["status"] == "ok"
    assert cal["graded_attempts"] == 3
    assert cal["min_graded_attempts"] == 3
    assert cal["most_overrated_topic"]["category"] == "Arrays & Hashing"
    assert cal["categories"][0] == {
        "category": "Arrays & Hashing",
        "self_quality": 5.0,
        "objective_quality": 1.5,
        "gap": 3.5,
        "graded_attempts": 2,
        "review_failures": 0,
        "leech_count": 0,
        "overconfident": True,
        "examples": [
            {
                "slug": "two-sum",
                "title": "Two Sum",
                "self_quality": 5,
                "objective_quality": 1,
                "gap": 4,
                "source": "solution_grade",
            },
            {
                "slug": "valid-anagram",
                "title": "Valid Anagram",
                "self_quality": 5,
                "objective_quality": 2,
                "gap": 3,
                "source": "solution_grade",
            },
        ],
    }
    assert cal["categories"][1]["category"] == "Two Pointers"
    assert cal["categories"][1]["overconfident"] is False


def test_confidence_calibration_uses_solution_grade_mapping():
    attempts = [
        {"id": "1", "slug": "two-sum", "solved_at": 1, "confidence": 3,
         "independence": "solo", "solution_grade": {"score": 3}},
        {"id": "2", "slug": "valid-anagram", "solved_at": 2, "confidence": 3,
         "independence": "solo", "solution_grade": {"score": 5}},
        {"id": "3", "slug": "3sum", "solved_at": 3, "confidence": 3,
         "independence": "solo", "solution_grade": {"score": 0}},
    ]

    cal = insights.confidence_calibration(_problems(), attempts)

    arrays = next(r for r in cal["categories"] if r["category"] == "Arrays & Hashing")
    assert arrays["objective_quality"] == 4.5
    assert arrays["gap"] == 0.5
    two_pointers = next(r for r in cal["categories"] if r["category"] == "Two Pointers")
    assert two_pointers["objective_quality"] == 1.0


def test_confidence_calibration_uses_recall_grade_mapping():
    attempts = [
        {"id": "1", "slug": "two-sum", "solved_at": 1, "confidence": 3,
         "independence": "solo", "recall_grade": {"grade": 0}},
        {"id": "2", "slug": "valid-anagram", "solved_at": 2, "confidence": 3,
         "independence": "solo", "recall_grade": {"grade": 3}},
        {"id": "3", "slug": "3sum", "solved_at": 3, "confidence": 3,
         "independence": "solo", "recall_grade": {"grade": 2}},
    ]

    cal = insights.confidence_calibration(_problems(), attempts)

    arrays = next(r for r in cal["categories"] if r["category"] == "Arrays & Hashing")
    assert arrays["objective_quality"] == 3.0
    two_pointers = next(r for r in cal["categories"] if r["category"] == "Two Pointers")
    assert two_pointers["objective_quality"] == 3.0  # missing the key step reads as Hard


def test_confidence_calibration_averages_multiple_objective_signals_per_attempt():
    attempts = [
        {"id": "1", "slug": "two-sum", "solved_at": 1, "confidence": 3,
         "independence": "solo", "solution_grade": {"score": 0},
         "recall_grade": {"grade": 3}},
        {"id": "2", "slug": "valid-anagram", "solved_at": 2, "confidence": 3,
         "independence": "solo", "solution_grade": {"score": 4}},
        {"id": "3", "slug": "3sum", "solved_at": 3, "confidence": 3,
         "independence": "solo", "solution_grade": {"score": 4}},
    ]

    cal = insights.confidence_calibration(_problems(), attempts)

    arrays = next(r for r in cal["categories"] if r["category"] == "Arrays & Hashing")
    assert arrays["objective_quality"] == 4.0
    assert arrays["gap"] == 1.0


def test_confidence_calibration_ignores_unusable_attempts():
    attempts = [
        {"id": "ungraded", "slug": "two-sum", "solved_at": 1, "confidence": 3,
         "independence": "solo"},
        {"id": "missing-self", "slug": "two-sum", "solved_at": 2,
         "solution_grade": {"score": 0}},
        {"id": "missing-category", "slug": "unknown", "solved_at": 3, "confidence": 3,
         "independence": "solo", "solution_grade": {"score": 0}},
        {"id": "sprint", "slug": "two-sum", "solved_at": 4, "confidence": 3,
         "independence": "solo", "kind": "sprint", "solution_grade": {"score": 0}},
        {"id": "unsolved", "slug": "two-sum", "confidence": 3,
         "independence": "solo", "solution_grade": {"score": 0}},
        {"id": "included", "slug": "3sum", "solved_at": 5, "confidence": 3,
         "independence": "solo", "solution_grade": {"score": 4}},
    ]

    cal = insights.confidence_calibration(_problems(), attempts)

    assert cal["graded_attempts"] == 1
    assert cal["categories"] == [{
        "category": "Two Pointers",
        "self_quality": 5.0,
        "objective_quality": 5.0,
        "gap": 0.0,
        "graded_attempts": 1,
        "review_failures": 0,
        "leech_count": 0,
        "overconfident": False,
    }]


def test_confidence_calibration_sparse_data_keeps_rows_without_top():
    attempts = [
        {"id": "1", "slug": "two-sum", "solved_at": 1, "confidence": 3,
         "independence": "solo", "solution_grade": {"score": 0}},
        {"id": "2", "slug": "3sum", "solved_at": 2, "confidence": 3,
         "independence": "solo", "solution_grade": {"score": 0}},
    ]

    cal = insights.confidence_calibration(_problems(), attempts)

    assert cal["status"] == "not_enough_data"
    assert cal["graded_attempts"] == 2
    assert len(cal["categories"]) == 2
    assert all(r["overconfident"] for r in cal["categories"])
    assert cal["most_overrated_topic"] is None


def test_confidence_calibration_review_failures_make_topic_more_overrated():
    attempts = [
        {"id": "1", "slug": "two-sum", "solved_at": 1, "confidence": 3,
         "independence": "solo", "solution_grade": {"score": 5}},
        {"id": "2", "slug": "valid-anagram", "solved_at": 2, "confidence": 3,
         "independence": "solo", "solution_grade": {"score": 5}},
        {"id": "3", "slug": "3sum", "solved_at": 3, "confidence": 3,
         "independence": "solo", "solution_grade": {"score": 5}},
    ]
    reviews = [
        {"slug": "two-sum", "fail_count": 2, "leech": 0},
        {"slug": "valid-anagram", "fail_count": 1, "leech": 1},
    ]

    base = insights.confidence_calibration(_problems(), attempts)
    adjusted = insights.confidence_calibration(_problems(), attempts, reviews)

    base_arrays = next(r for r in base["categories"] if r["category"] == "Arrays & Hashing")
    adjusted_arrays = next(r for r in adjusted["categories"]
                           if r["category"] == "Arrays & Hashing")
    assert base_arrays["gap"] == 0.0
    assert adjusted_arrays["review_failures"] == 3
    assert adjusted_arrays["leech_count"] == 1
    assert adjusted_arrays["objective_quality"] == 3.0
    assert adjusted_arrays["gap"] == 2.0


def test_confidence_calibration_examples_ordering_cap_and_sources():
    problems = [
        {"slug": "alpha", "title": "Alpha", "neetcode_category": "Arrays & Hashing"},
        {"slug": "bravo", "title": "Bravo", "neetcode_category": "Arrays & Hashing"},
        {"slug": "charlie", "title": "Charlie", "neetcode_category": "Arrays & Hashing"},
        {"slug": "delta", "title": "Delta", "neetcode_category": "Arrays & Hashing"},
        {"slug": "echo", "title": "Echo", "neetcode_category": "Arrays & Hashing"},
    ]
    attempts = [
        {"id": "1", "slug": "delta", "kind": "adhoc", "solved_at": 100,
         "confidence": 3, "independence": "solo", "solution_grade": {"score": 1}},
        {"id": "2", "slug": "alpha", "kind": "adhoc", "solved_at": 200,
         "confidence": 3, "independence": "solo", "solution_grade": {"score": 0}},
        {"id": "3", "slug": "bravo", "kind": "adhoc", "solved_at": 300,
         "confidence": 3, "independence": "solo", "solution_grade": {"score": 0}},
        {"id": "4", "slug": "charlie", "kind": "recall", "solved_at": 300,
         "confidence": 3, "independence": "solo", "recall_grade": {"grade": 0}},
        {"id": "5", "slug": "echo", "kind": "adhoc", "solved_at": 400,
         "confidence": 3, "independence": "solo", "solution_grade": {"score": 5}},
    ]

    cal = insights.confidence_calibration(problems, attempts)
    examples = cal["categories"][0]["examples"]

    assert len(examples) == 3
    assert [e["slug"] for e in examples] == ["bravo", "charlie", "alpha"]
    assert [e["source"] for e in examples] == [
        "solution_grade", "recall_grade", "solution_grade"
    ]


def test_confidence_calibration_examples_include_review_failure_without_private_fields():
    attempts = [
        {"id": "1", "slug": "two-sum", "solved_at": 1, "confidence": 3,
         "independence": "solo", "solution_grade": {"score": 5},
         "code": "secret code", "notes": "private notes",
         "llm_analysis": "private analysis"},
        {"id": "2", "slug": "valid-anagram", "solved_at": 2, "confidence": 3,
         "independence": "solo", "solution_grade": {"score": 5}},
        {"id": "3", "slug": "3sum", "solved_at": 3, "confidence": 3,
         "independence": "solo", "solution_grade": {"score": 5}},
    ]
    reviews = [{"slug": "two-sum", "fail_count": 1, "leech": 1}]

    cal = insights.confidence_calibration(_problems(), attempts, reviews)
    arrays = next(r for r in cal["categories"] if r["category"] == "Arrays & Hashing")
    review_example = next(e for e in arrays["examples"] if e["source"] == "review_failure")

    assert review_example == {
        "slug": "two-sum",
        "title": "Two Sum",
        "self_quality": 5,
        "objective_quality": 1,
        "gap": 4,
        "source": "review_failure",
    }
    assert set(review_example) == {
        "slug", "title", "self_quality", "objective_quality", "gap", "source"
    }


def test_confidence_calibration_does_not_mutate_inputs():
    problems = copy.deepcopy(_problems())
    attempts = [
        {"id": "1", "slug": "two-sum", "solved_at": 1, "confidence": 3,
         "independence": "solo", "solution_grade": {"score": 0}},
        {"id": "2", "slug": "valid-anagram", "solved_at": 2, "confidence": 3,
         "independence": "solo", "recall_grade": {"grade": 0}},
        {"id": "3", "slug": "3sum", "solved_at": 3, "confidence": 2,
         "independence": "hints", "solution_grade": {"score": 4}},
    ]
    reviews = [
        {"slug": "two-sum", "fail_count": 2, "leech": 0},
        {"slug": "valid-anagram", "fail_count": 1, "leech": 1},
    ]
    before = {
        "problems": copy.deepcopy(problems),
        "attempts": copy.deepcopy(attempts),
        "reviews": copy.deepcopy(reviews),
    }

    insights.confidence_calibration(problems, attempts, reviews)

    assert problems == before["problems"]
    assert attempts == before["attempts"]
    assert reviews == before["reviews"]


def test_build_does_not_mutate_store_loaded_practice_data(store):
    for problem in _problems():
        store.upsert_problem(copy.deepcopy(problem))
    aid = store.add_attempt({
        "slug": "two-sum", "solved_at": 1, "confidence": 3,
        "independence": "solo", "solution_grade": {"score": 0},
    })
    store.upsert_review("two-sum", {
        "slug": "two-sum", "due_date": "2026-01-01",
        "fail_count": 1, "leech": 1,
    })
    store.upsert_enrichment(aid, {
        "slug": "two-sum", "mistake_tags": ["edge_case"],
        "user_overrides": {"tags": ["math"]},
    })
    before = {
        "problems": copy.deepcopy(store.problems),
        "attempts": copy.deepcopy(store.attempts),
        "reviews": copy.deepcopy(store.reviews),
        "enrichments": copy.deepcopy(store.enrichments),
    }

    insights.build(store, today=dt.date(2026, 1, 10))

    assert store.problems == before["problems"]
    assert store.attempts == before["attempts"]
    assert store.reviews == before["reviews"]
    assert store.enrichments == before["enrichments"]


def test_confidence_calibration_self_only_category_stays_insufficient():
    attempts = [
        {"id": "self-only", "slug": "two-sum", "solved_at": 1, "confidence": 3,
         "independence": "solo"},
        {"id": "graded", "slug": "3sum", "solved_at": 2, "confidence": 3,
         "independence": "solo", "solution_grade": {"score": 5}},
    ]
    reviews = [{"slug": "valid-anagram", "fail_count": 0, "leech": 0}]

    cal = insights.confidence_calibration(_problems(), attempts, reviews)

    assert cal["status"] == "not_enough_data"
    assert cal["graded_attempts"] == 1
    assert [r["category"] for r in cal["categories"]] == ["Two Pointers"]
    assert cal["categories"][0]["review_failures"] == 0
    assert cal["most_overrated_topic"] is None


def test_mock_assemble_three(store):
    for p in _problems():
        store.upsert_problem(p)
    picks = mock.assemble(store)
    assert len(picks) >= 1
    assert all("slug" in p for p in picks)


def test_mock_score(store):
    for p in _problems():
        store.upsert_problem(p)
    m = mock.start(store)
    # solve two of the three solo/hints inside the window
    slugs = [p["slug"] for p in m["problems"]]
    now = m["started_at"] + 100
    store.add_attempt({"slug": slugs[0], "solved_at": now, "independence": "solo", "kind": "mock"})
    if len(slugs) > 1:
        store.add_attempt({"slug": slugs[1], "solved_at": now, "independence": "hints", "kind": "mock"})
    res = mock.finish(store, m["id"])
    assert res["score"] > 0
    assert res["status"] == "finished"


def test_mastery_moment_fires_once(store):
    store.upsert_problem({"slug": "two-sum", "title": "Two Sum", "difficulty": "Easy",
                          "neetcode_category": "Arrays & Hashing", "in_library": True})
    # one solo high-confidence solve -> full coverage, high mastery
    store.add_attempt({"slug": "two-sum", "confidence": 3, "independence": "solo",
                       "solved_at": int(time.time())})
    first = gamify.check_mastery_moments(store)
    assert any(m["category"] == "Arrays & Hashing" for m in first)
    second = gamify.check_mastery_moments(store)
    assert second == []  # doesn't fire twice


def test_pace_counts_first_library_solves_only():
    today = dt.date(2026, 1, 10)
    old = int(dt.datetime(2025, 12, 1).timestamp())
    recent = int(dt.datetime(2026, 1, 9).timestamp())
    attempts = [
        {"slug": "two-sum", "solved_at": recent},  # repeated solve
        {"slug": "two-sum", "solved_at": old},
        {"slug": "3sum", "solved_at": recent, "kind": "recall"},
        {"slug": "valid-anagram", "solved_at": recent, "kind": "sprint"},
        {"slug": "outside-library", "solved_at": recent},
    ]
    pace = insights.pace_projection(_problems(), attempts, today=today)
    assert pace["solved"] == 1
    assert pace["remaining"] == 2
    assert pace["rate_per_week"] == 0
    assert pace["eta"] is None

    attempts.append({"slug": "3sum", "solved_at": recent})
    pace = insights.pace_projection(_problems(), attempts, today=today)
    assert pace["solved"] == 2
    assert pace["rate_per_week"] == 0.5
    assert pace["days_left"] == 14


def test_reconcile_plan_uses_graded_plan_and_normalized_complexity():
    rec = insights.reconcile_plan(
        {"complexity_target_time": "O(nm)", "planned_edge_cases": ["duplicates"]},
        {"inferred_time": "O(mA), where m = coins", "plan_grade": {
            "edge_cases": [{"case": "duplicates", "covered": True},
                           {"case": "empty", "covered": False}]}},
    )
    assert rec["complexity_time_hit"] is True
    assert rec["edge_case_status"] == "missed"


def test_planning_stats_overall_categories_and_weakest():
    attempts = [
        {"id": "1", "slug": "two-sum", "plan_status": "planned",
         "predicted_approach": "hash", "complexity_target_time": "O(n)",
         "plan_held": "held", "plan_time_sec": 60},
        {"id": "2", "slug": "valid-anagram", "plan_status": "planned",
         "predicted_approach": "sort", "complexity_target_time": "O(n log n)",
         "plan_held": "tweaked", "plan_time_sec": 120},
        {"id": "3", "slug": "3sum", "plan_status": "blank", "plan_time_sec": 400},
        {"id": "4", "slug": "3sum", "plan_status": "planned",
         "predicted_approach": "window", "complexity_target_time": "O(n)",
         "plan_held": "pivoted", "plan_time_sec": 300},
        {"id": "5", "slug": "3sum", "plan_status": "skipped"},
        {"id": "6", "slug": "two-sum", "kind": "sprint", "predicted_category": "X"},
        {"id": "7", "slug": "two-sum"},
    ]
    enr = [
        {"attempt_id": "1", "plan_grade": {"approach_verdict": "viable", "optimal_time": "O(n)"}},
        {"attempt_id": "2", "plan_grade": {"approach_verdict": "partial", "optimal_time": "O(n)"}},
        {"attempt_id": "4", "plan_grade": {"approach_verdict": "wrong", "optimal_time": "O(n^2)"}},
    ]
    out = insights.planning_stats(_problems(), attempts, enr)
    o = out["overall"]
    assert (o["starts"], o["plans"], o["blanks"], o["skips"]) == (5, 3, 1, 1)
    assert o["held_rate"] == round(1 / 3, 3)
    assert o["optimal_rate"] == round(1 / 3, 3)
    assert o["median_plan_sec"] == 210
    assert o["ready_rate"] == round(1 / 3, 3)  # one viable of three graded
    # Over each problem's own limit: only the 400s blank on a Medium (6 min).
    assert o["over_limit_rate"] == 0.25
    arrays = next(c for c in out["categories"] if c["category"] == "Arrays & Hashing")
    assert arrays["plans"] == 2 and arrays["scored"] == 2
    # Two Pointers: one blank (0) and one pivoted wrong plan (0) — the weakest.
    assert out["weakest"]["category"] == "Two Pointers"
    assert out["weakest"]["blanks"] == 1


def test_planning_stats_empty():
    out = insights.planning_stats(_problems(), [{"id": "1", "slug": "two-sum"}], [])
    assert out["overall"]["starts"] == 0
    assert out["weakest"] is None


def test_confidence_calibration_skips_coach_graded_recalls():
    """A coach-graded recall writes its grade into `confidence`: counted, it was
    compared with itself, and a failed one (0) read as a medium self-rating."""
    attempts = [
        {"id": "1", "slug": "two-sum", "kind": "recall", "solved_at": 1,
         "confidence": 0, "independence": "solo", "recall_grade": {"grade": 0}},
        {"id": "2", "slug": "valid-anagram", "kind": "recall", "solved_at": 2,
         "confidence": 3, "independence": "solo", "recall_grade": {"grade": 3}},
        {"id": "3", "slug": "3sum", "solved_at": 3, "confidence": 3,
         "independence": "solo", "solution_grade": {"score": 5}},
    ]

    cal = insights.confidence_calibration(_problems(), attempts)

    assert cal["graded_attempts"] == 1
    assert [r["category"] for r in cal["categories"]] == ["Two Pointers"]


def test_solve_habits_read_recorded_solves_and_pace():
    from server import insights
    problems = [{"slug": "a", "difficulty": "Easy", "neetcode_category": "DP"},
                {"slug": "b", "difficulty": "Medium", "neetcode_category": "DP"},
                {"slug": "c", "difficulty": "Easy", "neetcode_category": "Trees"}]
    rec = lambda **kw: {"runs": 1, "first_run_ms": 120_000, "first_submit_ms": 300_000,
                        "first_edit_ms": 30_000, "failed_submits": 0, "idle_ms": 0,
                        "away_ms": 0, "duration_ms": 600_000, **kw}
    attempts = [
        {"id": "1", "slug": "a", "time_taken_sec": 600, "recording": rec(idle_ms=300_000)},
        # submitted before its first run, and never ran at all
        {"id": "2", "slug": "b", "time_taken_sec": 2000,
         "recording": rec(runs=0, first_run_ms=None, failed_submits=2, idle_ms=120_000)},
        {"id": "3", "slug": "c", "time_taken_sec": 1000,
         "recording": rec(first_run_ms=400_000)},
        {"id": "4", "slug": "c", "time_taken_sec": 100},  # LeetCode-side solve: pace only
        {"id": "5", "slug": "a", "kind": "sprint", "recording": rec()},
    ]
    enrichments = [
        {"attempt_id": "1", "process_review": {"missed_edge_cases": ["Empty input", "zero"]}},
        {"attempt_id": "2", "process_review": {"missed_edge_cases": ["empty  input"]}},
    ]
    h = insights.solve_habits(problems, attempts, enrichments,
                              {"Easy": 900, "Medium": 1500})
    assert h["recorded"] == 3
    assert h["submit_unrun_rate"] == round(2 / 3, 3)
    assert h["median_first_run_sec"] == 260
    assert h["median_first_edit_sec"] == 30
    assert h["failed_submits_per_solve"] == 0.67
    assert h["stall_category"] == {"category": "DP", "idle_share": 0.35, "count": 2}
    assert h["edge_misses"][0] == {"case": "empty input", "count": 2}
    assert (h["over_pace_rate"], h["timed"]) == (0.5, 4)
    assert insights.solve_habits(problems, [], [], {})["recorded"] == 0


def test_planning_counts_against_pace_and_the_solve_time_trend():
    from server import insights
    problems = [{"slug": "a", "difficulty": "Easy"}]
    # 12 minutes of code fits a 15m Easy; with 5 of planning before it, it doesn't.
    attempts = [{"id": "1", "slug": "a", "solved_at": 1_700_000_000, "time_taken_sec": 720,
                 "plan_status": "planned", "plan_time_sec": 300}]
    h = insights.solve_habits(problems, attempts, [], {"Easy": 900})
    assert (h["over_pace_rate"], h["timed"]) == (1.0, 1)
    trend = insights.time_to_solve_trend(problems, attempts)
    assert [pt["median_min"] for pt in trend["Easy"]] == [17.0]


def test_stuck_notes_ranks_algorithm_mistakes_and_skips_sql():
    problems = [{"slug": "car-fleet", "title": "Car Fleet", "neetcode_category": "Stack"},
                {"slug": "network-delay-time", "title": "Network Delay Time", "neetcode_category": "Advanced Graphs"},
                {"slug": "rising-temperature", "title": "Rising Temperature", "neetcode_category": "SQL Joins"}]
    attempts = [{"id": "a1", "slug": "car-fleet", "solved_at": 100},
                {"id": "a2", "slug": "network-delay-time", "solved_at": 200},
                {"id": "a3", "slug": "car-fleet", "solved_at": 300},
                {"id": "a4", "slug": "rising-temperature", "solved_at": 400}]
    enrichments = [
        {"attempt_id": "a1", "mistake_tags": ["wrong_pattern"], "mistake_summary": "Forgot to sort by position."},
        {"attempt_id": "a2", "mistake_tags": ["wrong_pattern", "tle"], "mistake_summary": "DFS instead of Dijkstra.",
         "plan_grade": {"missing_step": "a min-heap of arrival times"}},
        {"attempt_id": "a3", "mistake_tags": ["edge_case", "syntax"], "mistake_summary": None},
        {"attempt_id": "a4", "mistake_tags": ["impl_bug", "impl_bug"], "mistake_summary": "join on the date"},
    ]
    drills = [{"slug": "car-fleet", "at": 500, "grade": {"missing_step": "sort by position first"}},
              {"slug": "rising-temperature", "at": 600, "grade": {"missing_step": "self join"}}]
    out = insights.stuck_notes(problems, attempts, enrichments, drills)
    assert [t["tag"] for t in out["tags"]] == ["wrong_pattern", "edge_case", "tle"]
    top = out["tags"][0]
    assert top["count"] == 2 and top["text"] == "Reaching for the wrong pattern"
    assert [e["title"] for e in top["examples"]] == ["Network Delay Time", "Car Fleet"]
    assert out["tags"][1]["examples"] == []
    assert out["missed_steps"] == [{"title": "Car Fleet", "step": "sort by position first"},
                                   {"title": "Network Delay Time", "step": "a min-heap of arrival times"}]


def test_stuck_notes_empty():
    assert insights.stuck_notes([], [], []) == {"tags": [], "missed_steps": []}


def test_week_summary_splits_runs_time_help_and_design():
    now = 1_000_000_000
    day = 86400
    problems = [{'slug': 'two-sum', 'neetcode_category': 'Arrays & Hashing'},
                {'slug': 'big-countries', 'neetcode_category': 'SQL - Select'}]
    attempts = [
        {'slug': 'two-sum', 'kind': 'new', 'solved_at': now - day,
         'recording': {'duration_ms': 1_200_000, 'away_ms': 600_000},
         'assistance_events': [{'kind': 'conceptual_hint'}, {'kind': 'clarification'}]},
        {'slug': 'big-countries', 'kind': 'review', 'solved_at': now - 2 * day,
         'assistance_events': [{'kind': 'conceptual_hint'}, {'kind': 'conceptual_hint'}]},
        {'slug': 'two-sum', 'kind': 'sprint', 'solved_at': now - 3 * day},
        {'slug': 'two-sum', 'kind': 'review', 'solved_at': now - 9 * day,
         'recording': {'duration_ms': 300_000}},
    ]
    design = [{'kind': 'session', 'updated_at': now - day, 'elapsed_sec': 1800},
              {'kind': 'session', 'updated_at': now - 20 * day, 'elapsed_sec': 600}]
    w = insights.week_summary(problems, attempts, design, now=now)
    assert w['runs'] == {'new': 1, 'review': 1, 'sprint': 1, 'recall': 0}
    assert w['prev_runs']['new'] == 1
    assert (w['active_min'], w['away_min'], w['prev_active_min']) == (10, 10, 5)
    assert w['help'] == {'algorithm': 1, 'knowledge': 2}
    assert w['new_topics'] == [{'category': 'SQL - Select', 'count': 1}]   # two-sum was first tried nine days ago
    assert w['design'] == {'sessions': 1, 'minutes': 30, 'last_at': now - day}


def test_week_summary_empty():
    w = insights.week_summary([], [], now=10 ** 9)
    assert w['runs']['new'] == 0 and w['design'] == {'sessions': 0, 'minutes': 0, 'last_at': None}
