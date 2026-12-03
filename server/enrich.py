"""Attempt enrichment pipeline — turns raw annotation text + code into
structured, queryable signal via the LLM.

Rules (from the plan):
  * Raw text is the source of truth; everything here is derived data, stamped
    with PROMPT_VERSION so it can be cheaply re-run when prompts improve.
  * Never in the critical path: callers fire this via BackgroundTasks after the
    attempt is already saved. Any failure leaves a null/partial enrichment.
  * user_overrides (set when the user corrects a tag) always win over LLM values
    downstream — see scheduler.mistake_density and insights.

Bump PROMPT_VERSION whenever a prompt/schema changes; the sweep endpoint will
re-enrich anything older.

Plan grading (did the pre-solve plan hold up?) is its own step with its own
PLAN_PROMPT_VERSION: it runs when a solve is rated, merges into the same
enrichment doc, and survives a re-enrichment of the rest. The process review
(how a solve recorded in the in-app editor went between plan and final code)
works the same way under PROCESS_PROMPT_VERSION.
"""
import time

from . import coach, config, llm, plans, recording

PROMPT_VERSION = 1
PLAN_PROMPT_VERSION = 2
PROCESS_PROMPT_VERSION = 3
# Enrichment fields owned by plan grading; a full re-enrichment carries them over.
PLAN_KEYS = ("plan_grade", "plan_prompt_version", "plan_grading_error")
PROCESS_KEYS = ("process_review", "process_prompt_version", "process_review_error")


def _prev_code(store, attempt):
    """Most recent prior accepted code for the same slug (for diff/analysis)."""
    prior = [a for a in store.attempts_for_slug(attempt["slug"])
             if a.get("code") and (a.get("solved_at") or 0) < (attempt.get("solved_at") or 0)]
    prior.sort(key=lambda a: a.get("solved_at") or 0)
    return prior[-1]["code"] if prior else None


async def enrich_attempt(store, attempt_id):
    """Run all applicable LLM tasks for one attempt and persist a single
    enrichment doc. Returns the doc (or None if nothing ran / LLM disabled)."""
    settings = store.get_settings()
    if not llm.enabled(settings):
        return None
    attempt = store.get_attempt(attempt_id)
    if not attempt:
        return None
    problem = store.get_problem(attempt["slug"]) or {}
    pctx = {
        "title": problem.get("title", attempt["slug"]),
        "difficulty": problem.get("difficulty"),
        "category": problem.get("neetcode_category"),
    }
    selected = llm.current_model(settings)
    doc = {
        "slug": attempt["slug"], "prompt_version": PROMPT_VERSION,
        "provider": selected["provider"], "model": selected["model"],
        "created_at": int(time.time()),
        "status": "ok",
    }

    # 1. Mistake classification — only when there is signal.
    note = attempt.get("mistake_note")
    indep = attempt.get("independence")
    if note or indep in ("hints", "solution"):
        mistake = await llm.extract("classify_mistake", {
            **pctx, "note": note, "approach": attempt.get("approach"), "independence": indep,
        }, settings=settings)
        if mistake:
            doc.update({
                "mistake_tags": mistake["tags"], "mistake_phase": mistake["phase"],
                "severity": mistake["severity"], "mistake_summary": mistake["summary"],
            })

    # 2. Code analysis (pattern used + complexity check + diff).
    code = attempt.get("code")
    if code:
        analysis = await llm.extract("analyze_code", {
            **pctx, "code": code, "lang": attempt.get("lang"),
            "prev_code": _prev_code(store, attempt),
            "claim_time": attempt.get("complexity_time"),
            "claim_space": attempt.get("complexity_space"),
        }, settings=settings)
        if analysis:
            doc.update({
                "pattern_used": analysis["pattern_used"],
                "inferred_time": analysis["inferred_time"],
                "inferred_space": analysis["inferred_space"],
                "complexity_verdict": analysis["complexity_verdict"],
                "diff_summary": analysis["diff_summary"],
            })

    # 3. Prediction grading (did their up-front pattern guess match?). A solve
    # that started from a plan has its guess graded with the rest of that plan.
    predicted = attempt.get("predicted_category")
    if predicted and not attempt.get("plan_status"):
        pred = await llm.extract("grade_prediction", {
            **pctx, "predicted_category": predicted,
            "predicted_approach": attempt.get("predicted_approach"),
            "pattern_used": doc.get("pattern_used"),
        }, settings=settings)
        if pred:
            doc.update({"prediction_verdict": pred["verdict"],
                        "prediction_note": pred["note"]})

    existing = store.get_enrichment(attempt_id) or {}
    doc["user_overrides"] = existing.get("user_overrides", {})
    for k in PLAN_KEYS + PROCESS_KEYS + ("prediction_verdict", "prediction_note"):
        if k in existing and k not in doc:
            doc[k] = existing[k]
    store.upsert_enrichment(attempt_id, doc)
    return doc


def _short(items, limit=5, width=80):
    out = []
    for item in items or []:
        text = " ".join(str(item or "").split())[:width]
        if text and text.lower() not in {o.lower() for o in out}:
            out.append(text)
    return out[:limit]


def normalize_plan_grade(res):
    """The stored shape of a plan grade, from the flat model response.

    Version 2 grades the plan as an interviewer would (is it ready to code?) and
    no longer checks edge cases or failing tests, which the plan never asks for;
    version 1 grades may still carry `edge_cases` and `failure_case`.
    """
    verdict = res.get("approach_verdict") or "unknown"
    return {
        "pattern_verdict": res.get("pattern_verdict") or "unknown",
        "approach_verdict": verdict,
        "held": res.get("held") if res.get("held") in plans.HELD_VALUES else None,
        "missing_step": "" if verdict == "viable" else " ".join(str(res.get("missing_step") or "").split())[:100],
        "optimal_time": (res.get("optimal_time") or "")[:60],
        "optimal_space": (res.get("optimal_space") or "")[:60],
        "solution_time": (res.get("solution_time") or "")[:60],
        "solution_space": (res.get("solution_space") or "")[:60],
        "note": (res.get("note") or "")[:400],
    }


def _merge_enrichment(store, attempt, fields):
    """Read-modify-write, with no await between, so a concurrent full
    enrichment of the same attempt can't drop these fields or have its own
    dropped. A plan grade alone doesn't make an attempt enriched: without a
    prompt_version the sweep still runs the rest."""
    existing = store.get_enrichment(attempt["id"]) or {
        "slug": attempt["slug"], "created_at": int(time.time()),
        "user_overrides": {},
    }
    existing.pop("attempt_id", None)
    store.upsert_enrichment(attempt["id"], {**existing, **fields})
    return {**existing, **fields}


async def grade_plan(store, attempt_id):
    """Grade a solve's pre-solve plan and persist it. Returns (enrichment, error).

    Never raises. (None, None) when there is nothing to grade or no LLM; the
    solve and its schedule never wait on this.
    """
    settings = store.get_settings()
    if not llm.enabled(settings):
        return None, None
    attempt = store.get_attempt(attempt_id)
    if not attempt or not plans.has_plan(attempt):
        return None, None
    problem = store.get_problem(attempt["slug"]) or {}
    canonical = await coach.ensure_canonical(store, attempt["slug"])
    res, err = await llm.extract_or_error("grade_plan", {
        "title": problem.get("title", attempt["slug"]),
        "difficulty": problem.get("difficulty"),
        "category": problem.get("neetcode_category"),
        "canonical": ", ".join((canonical or {}).get("key_ideas", [])) or None,
        "canon_time": (canonical or {}).get("time"),
        "canon_space": (canonical or {}).get("space"),
        "predicted_category": attempt.get("predicted_category"),
        "predicted_approach": attempt.get("predicted_approach"),
        "complexity_target_time": attempt.get("complexity_target_time"),
        "complexity_target_space": attempt.get("complexity_target_space"),
        "plan_held": attempt.get("plan_held"),
        "note": attempt.get("mistake_note"),
        "code": attempt.get("code"), "lang": attempt.get("lang"),
    }, settings=settings)
    # Stamped either way, so a prompt that keeps failing isn't re-sent on every
    # sweep; the retry button re-runs it on demand.
    fields = {"plan_prompt_version": PLAN_PROMPT_VERSION}
    if not res:
        fields["plan_grading_error"] = err or "grading returned no result"
        return _merge_enrichment(store, attempt, fields), fields["plan_grading_error"]
    grade = normalize_plan_grade(res)
    fields.update({"plan_grade": grade, "plan_grading_error": None})
    if attempt.get("predicted_category") and grade["pattern_verdict"] != "unknown":
        fields["prediction_verdict"] = grade["pattern_verdict"]
        fields["prediction_note"] = grade["note"][:120]
    return _merge_enrichment(store, attempt, fields), None


async def grade_drill_plan(store, slug, approach, time_target=None, space_target=None):
    """Grade a plan-drill plan (no code follows it) with the same grader as a
    solve's plan. Returns (grade, canonical, error); grade is None without an
    LLM, and canonical is whatever key ideas are cached or can be made."""
    settings = store.get_settings()
    problem = store.get_problem(slug) or {}
    canonical = await coach.ensure_canonical(store, slug) if llm.enabled(settings) else problem.get("canonical_summary")
    if not llm.enabled(settings):
        return None, canonical, None
    res, err = await llm.extract_or_error("grade_plan", {
        "title": problem.get("title", slug), "difficulty": problem.get("difficulty"),
        "category": problem.get("neetcode_category"),
        "canonical": ", ".join((canonical or {}).get("key_ideas", [])) or None,
        "canon_time": (canonical or {}).get("time"), "canon_space": (canonical or {}).get("space"),
        "predicted_approach": approach,
        "complexity_target_time": time_target, "complexity_target_space": space_target,
        "plan_held": None, "note": None, "code": None, "lang": None,
    }, settings=settings)
    return (normalize_plan_grade(res) if res else None), canonical, (None if res else err or "grading returned no result")


def normalize_process_review(res):
    return {
        "diagnosis": (res.get("diagnosis") or "")[:400],
        "stuck_points": _short(res.get("stuck_points"), 3, 160),
        "fixes": _short(res.get("fixes"), 5, 160),
        "missed_edge_cases": _short(res.get("missed_edge_cases"), 5, 80),
        "testing_habit": (res.get("testing_habit") or "")[:200],
        "takeaway": (res.get("takeaway") or "")[:300],
    }


async def review_process(store, attempt_id):
    """Review how a solve recorded in the in-app editor went — the stretch
    between the plan and the final code, which plan and solution grading only
    see the two ends of. Returns (enrichment, error).

    Never raises. (None, None) with no LLM or no recording; the solve and its
    schedule never wait on this.
    """
    settings = store.get_settings()
    if not llm.enabled(settings):
        return None, None
    attempt = store.get_attempt(attempt_id)
    rec = attempt and attempt.get("recording_id") and store.get_recording(attempt["recording_id"])
    if not rec:
        return None, None
    problem = store.get_problem(attempt["slug"]) or {}
    canonical = await coach.ensure_canonical(store, attempt["slug"])
    res, err = await llm.extract_or_error("review_process", {
        "title": problem.get("title", attempt["slug"]),
        "difficulty": problem.get("difficulty"),
        "category": problem.get("neetcode_category"),
        "canonical": ", ".join((canonical or {}).get("key_ideas", [])) or None,
        "predicted_approach": attempt.get("predicted_approach"),
        "planned_edge_cases": plans.planned_edge_cases(attempt),
        "plan_grade": _plan_grade_line((store.get_enrichment(attempt_id) or {}).get("plan_grade")),
        "note": attempt.get("mistake_note"),
        "timeline": _process_timeline(attempt, rec, problem.get("difficulty")),
        "code": attempt.get("code"), "lang": attempt.get("lang"),
    }, settings=settings)
    fields = {"process_prompt_version": PROCESS_PROMPT_VERSION}
    if not res:
        fields["process_review_error"] = err or "review returned no result"
        return _merge_enrichment(store, attempt, fields), fields["process_review_error"]
    fields.update({"process_review": normalize_process_review(res), "process_review_error": None})
    return _merge_enrichment(store, attempt, fields), None


def _plan_grade_line(grade):
    """The plan grade in a line for the process review, or None before grading."""
    if not grade:
        return None
    bits = [f"approach {grade.get('approach_verdict') or 'unknown'}"]
    if grade.get("held"):
        bits.append(f"plan {grade['held']}")
    if grade.get("missing_step"):
        bits.append(f"missing: {grade['missing_step']}")
    if grade.get("note"):
        bits.append(grade["note"])
    return "; ".join(bits)


def _process_timeline(attempt, rec, difficulty=None):
    speech = rec.get("speech") or []
    text = recording.timeline_for_llm(recording.parse(rec.get("events")),
                                      offset_ms=plans.plan_sec(attempt) * 1000, speech=speech)
    if speech:
        text = (f"The learner thought aloud for {recording.mmss(recording.talk_ms(speech))}; "
                "transcripts are machine-made and may include background speech.\n" + text)
    if rec.get("speech_failed_ms"):
        text = (f"About {recording.mmss(rec['speech_failed_ms'])} of speech was heard but not "
                "transcribed.\n" + text)
    par = config.SOLVE_PAR_SEC.get(difficulty)
    taken = plans.solve_sec(attempt)
    if par and taken is not None:
        verdict = "over" if taken > par else "within"
        planned = plans.plan_sec(attempt)
        split = (f" ({recording.mmss(planned * 1000)} planning, then the coding below, "
                 "whose times continue the same clock)"
                 if planned else "")
        text = (f"Interview pace for {difficulty} is {par // 60}m; this solve took "
                f"{recording.mmss(taken * 1000)} of clock time{split} ({verdict} pace).\n" + text)
    if attempt.get("interview"):
        text = (f"Solved in interview mode: no syntax highlighting and at most "
                f"{config.INTERVIEW_RUN_LIMIT} Runs, so few Runs is by design — judge how "
                "the code was checked by hand.\n" + text)
    if rec.get("truncated"):
        text = ("The log hit its size limit partway: later edits (and possibly judgings) "
                "are missing.\n" + text)
    if attempt.get("finished_on") == "leetcode":
        # The log stops where the editor was left; the AC came from LeetCode's site.
        at = recording.mmss((attempt.get("time_taken_sec") or 0) * 1000)
        text += (f"\n[{at}] accepted on LeetCode's own site — the editor was left before "
                 "then, so anything tried there is not in this log")
    return text


def needs_process_review(store):
    """Rated (or dismissed) recorded solves whose process review is missing or stale."""
    enr = {e["attempt_id"]: e for e in store.list_enrichments()}
    return [a["id"] for a in store.list_attempts()
            if a.get("recording_id")
            and (a.get("confidence") is not None or a.get("annotation_dismissed_at"))
            and (enr.get(a["id"]) or {}).get("process_prompt_version", 0) < PROCESS_PROMPT_VERSION]


def needs_plan_grade(store):
    """Rated (or dismissed) planned solves whose plan grade is missing or stale."""
    enr = {e["attempt_id"]: e for e in store.list_enrichments()}
    out = []
    for a in store.list_attempts():
        if not plans.has_plan(a) or a.get("kind") in ("sprint", "recall"):
            continue
        if a.get("confidence") is None and not a.get("annotation_dismissed_at"):
            continue  # graded when it's rated, with the user's own read of it
        if (enr.get(a["id"]) or {}).get("plan_prompt_version", 0) < PLAN_PROMPT_VERSION:
            out.append(a["id"])
    return out


def needs_enrichment(store):
    """Attempt ids whose enrichment is missing or stale (older PROMPT_VERSION)."""
    enr = {e["attempt_id"]: e for e in store.list_enrichments()}
    out = []
    for a in store.list_attempts():
        if a.get("source") == "backfill" and not a.get("mistake_note"):
            continue  # nothing to enrich on a bare backfill
        e = enr.get(a["id"])
        if not e or e.get("prompt_version", 0) < PROMPT_VERSION:
            out.append(a["id"])
    return out


async def sweep(store, limit=10):
    """Enrich up to `limit` attempts that are missing/stale. This is also the
    re-run mechanism after a prompt improvement (bump PROMPT_VERSION)."""
    settings = store.get_settings()
    if not llm.enabled(settings):
        return {"enriched": 0, "remaining": 0, "llm": False}
    ids = needs_enrichment(store)
    todo = ids[:limit]
    done = 0
    for aid in todo:
        if await enrich_attempt(store, aid):
            done += 1
    plan_ids = needs_plan_grade(store)
    plan_todo = plan_ids[:max(0, limit - len(todo))]
    for aid in plan_todo:
        doc, _ = await grade_plan(store, aid)
        if doc:
            done += 1
    for aid in needs_process_review(store)[:max(0, limit - len(todo) - len(plan_todo))]:
        doc, _ = await review_process(store, aid)
        if doc:
            done += 1
    remaining = (len(needs_enrichment(store)) + len(needs_plan_grade(store))
                 + len(needs_process_review(store)))
    return {"enriched": done, "remaining": remaining, "llm": True}


def set_override(store, attempt_id, overrides):
    """User corrects the LLM's read (e.g. fixes mistake tags). Stored under
    user_overrides, which analytics prefer."""
    e = store.get_enrichment(attempt_id) or {"slug": None, "prompt_version": PROMPT_VERSION}
    merged = {**e.get("user_overrides", {}), **overrides}
    e["user_overrides"] = merged
    store.upsert_enrichment(attempt_id, e)
    return e
