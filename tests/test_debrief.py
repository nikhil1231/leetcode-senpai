"""The debrief after a solve: what the prompt is built from (breaks out, his own words, recent solves), how the reply
is read, and writing it through LocalRouter only, versioned and retried while LocalRouter is offline."""
import json

from server import debrief, enrich, llm, model_areas, recording
from tests.fake_store import FakeStore

CODE = "class Solution:\n    pass\n"
FIXED = "class Solution:\n    def f(self):\n        return 1\n"
OPUS = "anthropic/claude-opus-5.5"
REPLY = {"debrief": "You had the idea early, which is lovely.\n\nThe time went on one step.",
         "went_well": ["Asked about the parent edge"], "next_time": "Write what each step returns before coding it.",
         "pattern": "", "missed_edge_cases": ["empty input"]}


def ev(t, k, **kw):
    return {"t": t, "k": k, **kw}


EVENTS = [ev(0, "c", code=""), ev(30_000, "d", f=0, to=0, s=CODE), ev(60_000, "blur"), ev(660_000, "focus"),
          ev(700_000, "run", code=CODE, result={"correct": 0, "total": 1, "stdout": "path [1, 2]",
                                                "wrong": {"input": "[1]", "output": "null", "expected": "1"}}),
          ev(760_000, "pause"), ev(3_760_000, "resume"),
          ev(3_800_000, "giveup", step=1, text="Keep the DFS; return the closing node."),
          ev(3_900_000, "sub", code=FIXED, result={"status": "Accepted", "correct": 3, "total": 3})]


def test_breaks_are_merged_and_taken_out_of_active_time():
    assert recording.break_spans(EVENTS) == [(60_000, 660_000), (760_000, 3_760_000)]
    assert recording.active_ms(EVENTS) == 3_900_000 - 600_000 - 3_000_000
    overlapping = [ev(0, "c", code=""), ev(10, "pause"), ev(20, "blur"), ev(50, "resume"), ev(70, "focus"), ev(100, "c", code="")]
    assert recording.break_spans(overlapping) == [(10, 70)] and recording.active_ms(overlapping) == 40


def test_the_timeline_marks_breaks_shows_what_was_printed_and_every_change_between_runs():
    text = recording.timeline_for_llm(EVENTS, run_diffs=True)
    assert "no edits or runs for 11m10s, mostly away from the tab or paused (a break)" in text
    assert 'printed: "path [1, 2]"' in text
    assert "+        return 1" in text   # the change between the run and the submit
    assert "+        return 1" not in recording.timeline_for_llm(EVENTS)   # only after failed submits by default


def test_a_run_keeps_what_it_printed():
    run = recording.compact_run({"status": "Finished", "cases": [
        {"input": "1", "output": "2", "expected": "2", "stdout": ""},
        {"input": "3", "output": "4", "expected": "5", "stdout": "x=" + "9" * 500}]})
    assert run["printed"] and run["stdout"].startswith("x=99") and len(run["stdout"]) <= 401
    assert recording.compact_run({"cases": [{"output": "1", "expected": "1"}]})["stdout"] is None


def test_the_conversation_keeps_his_own_words_and_the_latest_when_long():
    chat = [{"role": "me", "text": "my idea: dfs with a parent"}, {"role": "coach", "text": "Yes, and the cycle?"},
            {"role": "user", "content": "  "}]
    assert debrief.conversation(chat) == "You: my idea: dfs with a parent\nCoach: Yes, and the cycle?"
    long = debrief.conversation([{"role": "me", "text": f"turn {i} " + "x" * 200} for i in range(100)], max_chars=1000)
    assert long.startswith("…") and "turn 99" in long and "turn 0 " not in long


def test_history_uses_active_time_when_known_and_carries_each_next_time():
    attempts = [{"id": "a", "slug": "graph-valid-tree", "solved_at": 300, "time_taken_sec": 9000, "hint_level_used": 2},
                {"id": "b", "slug": "two-sum", "solved_at": 200, "time_taken_sec": 600, "gave_up": True},
                {"id": "c", "slug": "two-sum", "solved_at": 100, "kind": "sprint"},
                {"id": "d", "slug": "later", "solved_at": 900}]
    past = debrief.recent(attempts, before=500)
    assert [a["id"] for a in past] == ["a", "b"]
    problems = {"graph-valid-tree": {"title": "Graph Valid Tree", "difficulty": "Medium", "neetcode_category": "Graphs"}}
    enr = {"a": {"debrief": {"next_time": "Trace a small case first."}}, "b": {"process_review": {"takeaway": "Old one."}}}
    text = debrief.history(past, enr, problems, "two-sum", {"Medium": 1500}, active_sec={"a": 1200})
    first, second = text.splitlines()
    assert "Graph Valid Tree (Medium, Graphs): about 20m active against 25m pace, 2 hints" in first
    assert first.endswith("Next time it said: Trace a small case first.")
    assert "[this problem, an earlier go]" in second and "10m on the clock" in second and "approach explained" in second
    assert second.endswith("Old one.")
    assert debrief.history([], {}, {}, "x", {}) == "(no earlier solves)"


def test_the_prompt_holds_the_rules_and_the_whole_record():
    attempt = {"slug": "redundant-connection", "code": FIXED, "lang": "python3", "hint_level_used": 3, "gave_up": True,
               "predicted_approach": "DFS, find the cycle", "plan_time_sec": 60}
    msgs = debrief.messages(attempt, {"title": "Redundant Connection", "difficulty": "Medium"}, EVENTS, [],
                            [{"role": "me", "text": "pass the parent"}], {"approach_verdict": "viable"},
                            {"score": 4, "optimal": True, "analysis": "Clean."}, "(no earlier solves)", 1500)
    system, user = msgs[0]["content"], msgs[1]["content"]
    for rule in ("breaks", "looking at what his code was doing", "don't credit those fixes as his own",
                 "Never compare him with other people", "next problem"):
        assert rule in system
    assert "Active time about 6m against 25m interview pace" in user   # 5m recorded + 1m planning
    assert "gave up and was walked through the rest" in user and "You: pass the parent" in user
    assert "plan graded viable" in user and "Solution grade: 4/5, optimal. Clean." in user
    assert "{voice}" not in system and '"next_time"' in system


def test_the_reply_is_read_from_json_or_kept_whole():
    parsed = debrief.parse("Here you go:\n```json\n" + json.dumps({**REPLY, "next_time": "Plan — then code."}) + "\n```")
    assert parsed["debrief"].startswith("You had the idea early") and parsed["next_time"] == "Plan: then code."
    assert parsed["went_well"] == ["Asked about the parent edge"] and parsed["missed_edge_cases"] == ["empty input"]
    assert debrief.parse("Just prose, no JSON.") == {"debrief": "Just prose, no JSON.", "went_well": [], "next_time": "",
                                                       "pattern": "", "missed_edge_cases": []}
    assert debrief.parse("") is None and debrief.parse('{"debrief": ""}') is None


def _store(solved_at=10**10):
    store = FakeStore()
    store.upsert_problem({"slug": "two-sum", "title": "Two Sum", "difficulty": "Easy", "neetcode_category": "Arrays"})
    store.save_recording("sess1", {"events": recording.dump(EVENTS)})
    store.add_session({"slug": "two-sum", "chat": [{"role": "me", "text": "hash map?"}]})
    sid = store.list_sessions()[0]["id"]
    store.save_recording(sid, {"events": recording.dump(EVENTS)})
    aid = store.add_attempt({"slug": "two-sum", "solved_at": solved_at, "code": FIXED, "lang": "python3",
                             "recording_id": sid, "confidence": 2})
    return store, aid


def _local(monkeypatch, serves=True, reply=None, fail=None):
    seen = []

    def chat(model, messages, options=None):
        seen.append((model, messages, options))
        if fail:
            raise fail
        return {"content": json.dumps(reply or REPLY), "model": model}
    monkeypatch.setattr(llm, "_local_models", lambda: frozenset({OPUS}) if serves else frozenset())
    monkeypatch.setattr(llm, "_raw_chat", chat)
    model_areas.apply({})
    return seen


async def test_a_debrief_is_written_on_localrouter_only_and_stamped(monkeypatch):
    store, aid = _store()
    seen = _local(monkeypatch)
    doc, err = await enrich.write_debrief(store, aid)
    assert err is None and doc["debrief"]["next_time"] == REPLY["next_time"]
    assert doc["debrief_prompt_version"] == debrief.PROMPT_VERSION and doc["debrief_model"] == OPUS
    model, messages, options = seen[0]
    assert model == OPUS and options["fallback"] is False and "You: hash map?" in messages[1]["content"]
    assert enrich.needs_debrief(store, now=10**10) == []


async def test_while_localrouter_is_offline_nothing_is_stamped_so_it_is_tried_again(monkeypatch):
    store, aid = _store()
    seen = _local(monkeypatch, serves=False)
    doc, err = await enrich.write_debrief(store, aid)
    assert "LocalRouter is offline" in err and not seen and doc is None
    assert enrich.needs_debrief(store, now=10**10) == [aid]
    _local(monkeypatch, fail=RuntimeError("LocalRouter request failed (HTTP 429)"))
    _, err = await enrich.write_debrief(store, aid)
    assert "tried again" in err and enrich.needs_debrief(store, now=10**10) == [aid]


async def test_the_sweep_debriefs_recent_rated_solves_and_leaves_old_ones(monkeypatch):
    store, recent = _store(solved_at=10**10)
    _, old = _store(solved_at=10**10 - 30 * 86_400)
    monkeypatch.setattr(enrich.llm, "enabled", lambda *a, **k: True)

    async def nothing(*a, **k):
        return None
    monkeypatch.setattr(enrich.llm, "extract", nothing)
    monkeypatch.setattr(enrich.time, "time", lambda: 10**10)
    _local(monkeypatch)
    await enrich.sweep(store)
    assert store.get_enrichment(recent)["debrief"]["debrief"].startswith("You had the idea")
    assert not (store.get_enrichment(old) or {}).get("debrief")


def test_a_failed_localrouter_call_without_fallback_never_reaches_openrouter(monkeypatch):
    monkeypatch.setattr(llm, "_local_models", lambda: frozenset({OPUS}))
    monkeypatch.setattr(llm, "_raw_local_chat", lambda *a, **k: (_ for _ in ()).throw(RuntimeError("HTTP 429")))
    monkeypatch.setattr(llm, "_post_openrouter_chat", lambda *a, **k: (_ for _ in ()).throw(AssertionError("OpenRouter")))
    try:
        llm._raw_chat(OPUS, [{"role": "user", "content": "hi"}], options={"fallback": False})
    except RuntimeError as e:
        assert "429" in str(e)
    else:
        raise AssertionError("expected the LocalRouter error")


def test_the_next_run_opens_with_the_debrief_s_next_time_over_an_old_review():
    from server import plans
    attempts = [{"id": "a", "slug": "two-sum", "solved_at": 1}, {"id": "b", "slug": "two-sum", "solved_at": 2}]
    enr = {"a": {"process_review": {"takeaway": "Old."}},
           "b": {"debrief": {"next_time": "New."}, "process_review": {"takeaway": "Older."}}}
    assert plans.last_takeaway(attempts, enr, "two-sum")["text"] == "New."
