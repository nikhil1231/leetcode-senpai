"""FastAPI app: the authenticated REST API (V2). The frontend is web/.

Firestore-only. The LeetCode session cookie and CSRF token are stored on the
user document and shared by every device; the last save wins. The LLM-powered
coaching layer (enrichment, hints, recall grading,
weekly reports, playbooks) degrades gracefully when the selected provider's API
key is unset; most coaching jobs run off the critical path, while recall grading
intentionally waits so the review is scheduled immediately.
"""
import asyncio
import contextlib
import datetime as dt
import json
import logging
import os
import random
import re
import secrets
import threading
import time
from concurrent.futures import ThreadPoolExecutor
from typing import Literal, Optional

from fastapi import BackgroundTasks, Body, Depends, FastAPI, HTTPException, Request
from fastapi.middleware.gzip import GZipMiddleware
from fastapi.responses import JSONResponse, StreamingResponse
from pydantic import BaseModel, Field

from . import (assessment, auth, catalog, chat_stream, coach, config, connectivity, enrich, gamify, importer, insights,
               leetcode, llm, log_events, mock, neetcode150, packs, page_coach, page_notes, plans, poller, practice,
               practice_offline, practice_queue, recording, scheduler, learning_evidence, curriculum, learning_sequences, voice)
from . import debrief, model_areas
from . import sprint, sprint_catalog, sprint_gen, sprint_patterns, sprint_signals
from . import store as store_mod
from .store import get_store

log_events.install()
from .timed_sessions import router as timed_sessions_router, timed_start, activities as timed_activities
from .system_design import router as system_design_router
from .system_design_learning import router as system_design_learning_router
from .system_design_numbers import router as system_design_numbers_router
from .system_design_items import router as system_design_items_router
from .system_design_papers import router as system_design_papers_router
from .system_design_drills import router as system_design_drills_router
from .system_design_session import router as system_design_session_router
from .sd_live_api import router as sd_live_router
from .activity import router as activity_router
from .tracks.api import router as tracks_router
from .coding.api import router as coding_router
from .concurrency import api as concurrency
from .premium import api as premium
from .readiness import router as readiness_router
from .knowledge_base.api import router as knowledge_router
from .tutor.api import router as tutor_router
from .ripple_ops import router as ripple_router
from .night_shift import router as night_shift_router
from .drip import bot as drip_bot
from .feed import router as feed_router
from .wall import router as wall_router
from . import wall_gen
from .drip.api import router as drip_router
from .fasanara_page import router as fasanara_router
from .podcast import router as podcast_router
from .study_prompt import router as study_prompt_router
from .handover import router as handover_router
from .senpai import jobscout as senpai_jobscout, service as senpai_service, worker as senpai_worker
from .senpai.api import router as senpai_router, daily_router as senpai_daily_router
from .search_index import router as search_router

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
log = logging.getLogger(__name__)


def _load_voice():
    """The voice saved in Settings, for every prompt this process builds. Single-user: the owner's."""
    try:
        saved = get_store(config.DEV_UID if config.local_mode() else config.ACCESS_UID).get_settings()
        voice.apply(saved)
        model_areas.apply(saved)
    except Exception:  # the built-in voice stands
        log.warning("could not load the saved voice", exc_info=True)


@contextlib.asynccontextmanager
async def lifespan(_app):
    """Warm the store caches off the request path.

    Only in local mode, where the uid is known up front and Firestore is a WAN
    hop away; deployed, Firestore is in-region and the first request is cheap
    anyway. Runs on a thread so the server starts serving immediately.
    """
    if config.local_mode():
        threading.Thread(target=store_mod.warm, args=(config.DEV_UID,),
                         daemon=True).start()
        # Quickfire answers saved while offline in an earlier run.
        _practice_store(config.DEV_UID).flush_in_background()
    threading.Thread(target=_load_voice, daemon=True).start()
    review_worker = asyncio.create_task(senpai_worker.run())
    drip = asyncio.create_task(drip_bot.run(get_store)) if drip_bot.configured() else None
    # Posters cost money, so only the deployed app makes them: a dev server would double up.
    posters = asyncio.create_task(wall_gen.run(get_store)) if llm.enabled() and not config.local_mode() else None
    try:
        yield
    finally:
        for task in (review_worker, drip, posters):
            if task:
                task.cancel()
                with contextlib.suppress(asyncio.CancelledError):
                    await task


app = FastAPI(title="Leetcode Senpai V2", lifespan=lifespan)
app.include_router(system_design_router)
app.include_router(system_design_learning_router)
app.include_router(system_design_numbers_router)
app.include_router(system_design_items_router)
app.include_router(system_design_papers_router)
app.include_router(system_design_drills_router)
app.include_router(system_design_session_router)
app.include_router(sd_live_router)
app.include_router(activity_router)
app.include_router(tracks_router)
app.include_router(coding_router)
app.include_router(concurrency.router)
app.include_router(premium.router)
app.include_router(timed_sessions_router)
app.include_router(readiness_router)
app.include_router(search_router)
app.include_router(senpai_router)
app.include_router(knowledge_router)
app.include_router(tutor_router)
app.include_router(ripple_router)
app.include_router(night_shift_router)
app.include_router(feed_router)
app.include_router(wall_router)
app.include_router(drip_router)
app.include_router(fasanara_router)
app.include_router(podcast_router)
app.include_router(study_prompt_router)
app.include_router(handover_router)
# The daily review API, under its old path (kept for compatibility) and under Senpai's.
app.include_router(senpai_daily_router, prefix="/api/coach/daily")
app.include_router(senpai_daily_router, prefix="/api/senpai/daily")

# Responses are JSON and highly compressible — the problem catalog alone is
# ~130KB of repetitive text. Costs nothing on loopback, matters a lot over wifi.
app.add_middleware(GZipMiddleware, minimum_size=1024)


# ---- request models -------------------------------------------------------------
class StartSession(BaseModel):
    slug: str
    kind: str = "adhoc"
    predicted_category: str | None = None
    predicted_approach: str | None = None
    complexity_target_time: str | None = None
    complexity_target_space: str | None = None
    planned_edge_cases: list[str] = Field(default_factory=list)
    # How the run began (see plans.py) and how long planning took. Absent from
    # older clients, which leaves the row reading exactly as it used to.
    plan_status: Literal["planned", "blank", "skipped"] | None = None
    plan_time_sec: int | None = Field(default=None, ge=0)
    # Where the solve happens. Older clients always opened LeetCode's tab.
    surface: Literal["editor", "leetcode"] = "leetcode"
    # A plain editor with capped Runs (config.INTERVIEW_RUN_LIMIT). Mocks always.
    interview: bool = False
    # Started from "Surprise me": the run hides the difficulty and its pace, as an interview would.
    blind: bool = False


class PauseSession(BaseModel):
    paused: bool


class HintRequest(BaseModel):
    code: Optional[str] = Field(None, max_length=60000)
    # Something the candidate said in the coach chat; the reply answers it.
    message: Optional[str] = Field(None, max_length=4000)


class PageChatTurn(BaseModel):
    role: Literal["me", "coach"]
    text: str = Field(max_length=2000)
    page: str = Field(default="", max_length=160)


class PageChatRequest(BaseModel):
    message: str = Field(min_length=1, max_length=4000)
    page: str = Field(max_length=160)
    section: Literal["leetcode", "system-design", "companies"]
    context: str = Field(default="", max_length=12000)
    history: list[PageChatTurn] = Field(default_factory=list, max_length=8)


class PageNoteContext(BaseModel):
    passage: str = Field(default="", max_length=2000)
    section: str = Field(default="", max_length=4000)
    headings: list[str] = Field(default_factory=list, max_length=8)
    outline: list[str] = Field(default_factory=list, max_length=40)


class PageNoteAsk(BaseModel):
    id: Optional[str] = Field(None, max_length=40)       # a follow-up in an existing note
    message: str = Field(min_length=1, max_length=2000)
    path: str = Field(default="", max_length=300)
    page: str = Field(default="", max_length=160)
    quote: str = Field(default="", max_length=1200)
    anchor: dict[str, str] = Field(default_factory=dict)  # {exact, prefix, suffix}: web/src/lib/page-anchor.ts
    context: PageNoteContext = Field(default_factory=PageNoteContext)


class GiveUpRequest(HintRequest):
    # How many steps the client has on screen: a repeat of the same ask (a
    # double click, a retry) gets the step it already made, not another.
    seen: int = Field(0, ge=0)


class EditorOptimize(BaseModel):
    attempt_id: str


class EditorLog(BaseModel):
    session_id: str
    seq: int = Field(ge=1)
    events: list[dict] = Field(default_factory=list, max_length=500)


class EditorSpeech(BaseModel):
    session_id: str
    t: int                      # on the run's clock; negative while planning
    dur: int = Field(ge=1, le=recording.SPEECH_MAX_CLIP_MS)
    audio: str = Field(max_length=8_000_000)   # base64 WAV: 120 s at 16 kHz mono is ~5 MB


class EditorLang(BaseModel):
    session_id: str
    lang: str = Field(max_length=20)


class EditorJudge(BaseModel):
    session_id: str
    code: str = Field(max_length=recording.MAX_TEXT)
    data_input: str = Field(default="", max_length=recording.MAX_TEXT)
    t: int = Field(ge=0)
    # Deltas not yet sent ride along, so the log holds them before this judging.
    seq: int | None = Field(default=None, ge=1)
    events: list[dict] = Field(default_factory=list, max_length=500)


class PracticeExposure(BaseModel):
    exposed_at: int | None = Field(None, ge=0)
    question_id: str = Field(max_length=100)
    choices: bool = False


class PracticeAnswer(BaseModel):
    timing_uncertain: bool = False
    answered_at: int | None = Field(None, ge=0)
    exposed_at: int | None = Field(None, ge=0)
    elapsed_sec: float | None = Field(None, ge=0, le=604800)
    assisted: bool = False
    recall: bool = False
    question_id: str = Field(max_length=100)
    answer: str | None = Field(default=None, max_length=300)
    reveal: bool = False


class Annotate(BaseModel):
    demonstrated_skill_ids: list[str] | None = Field(None, max_length=20)
    confidence: int
    # Inferred from the run when absent (assessment.inferred_independence); the
    # modal only sends "solution" for an answer looked at outside the app.
    independence: str | None = None
    mistake_note: str | None = None
    approach: str | None = None
    complexity_time: str | None = None
    complexity_space: str | None = None
    # Whether the pre-solve plan survived contact with the code.
    plan_held: Literal["held", "tweaked", "pivoted"] | None = None
    # Only sent for a solve with no session clock (one the sweep detected).
    # A session-timed attempt keeps its measured time; see api_annotate.
    time_taken_sec: int | None = Field(default=None, ge=0)


class ManualAttempt(BaseModel):
    slug: str
    time_taken_sec: int | None = Field(default=None, ge=0)
    confidence: int = Field(default=2, ge=1, le=3)
    independence: Literal["solo", "hints", "solution"] = "solo"
    mistake_note: str | None = None
    approach: str | None = None
    complexity_time: str | None = None
    complexity_space: str | None = None


class RecallSubmit(BaseModel):
    elapsed_sec: float | None = Field(None, ge=0, le=604800)
    slug: str
    recall_text: str
    complexity_time: str | None = None
    complexity_space: str | None = None
    confidence: int | None = None  # user's confirmed self-grade (overrides LLM)
    hints: list[str] = Field(default_factory=list)


class RecallHintRequest(BaseModel):
    slug: str
    recall_text: str = Field("", max_length=8000)
    previous: list[str] = Field(default_factory=list)


class RecallSelfGrade(BaseModel):
    confidence: int


class SprintStart(BaseModel):
    limit: int | None = None
    exclude_slugs: list[str] = Field(default_factory=list)
    prefs: dict | None = None
    only_keys: list[str] = Field(default_factory=list)


class SprintSubmit(BaseModel):
    round_id: str
    slug: str
    predicted_pattern: str = ""
    predicted_category: str = ""     # before patterns: a NeetCode category (or a pattern's label)
    why: str = ""
    self_verdict: str | None = None
    time_taken_sec: int | None = None
    skipped: bool = False


class SprintGrade(BaseModel):
    round_id: str


class SprintPrepare(BaseModel):
    prefs: dict | None = None


class SprintSeen(BaseModel):
    round_id: str
    index: int


class SprintDiscard(BaseModel):
    key: str
    reason: str = Field(default="", max_length=200)


class OverrideTags(BaseModel):
    tags: list[str]


class SettingsUpdate(BaseModel):
    log_toast_level: Literal["none", "error", "warning", "info"] | None = None
    target_job: str | None = Field(default=None, max_length=4000)
    daily_coach_enabled: bool | None = Field(default=None, strict=True)
    daily_coach_timezone: str | None = None
    fasanara_focus: bool | None = Field(default=None, strict=True)
    daily_coach_time: str | None = None
    senpai_charter: str | None = Field(default=None, max_length=3000)
    voice_tutor: str | None = Field(default=None, max_length=3000)
    voice_feedback: str | None = Field(default=None, max_length=3000)
    senpai_weekly_minutes: int | None = Field(default=None, ge=30, le=3000)
    senpai_session_minutes: int | None = Field(default=None, ge=10, le=240)
    senpai_mode: Literal["mixed", "retrieval", "learn", "interview"] | None = None
    senpai_depth: Literal["balanced", "deep", "broad"] | None = None
    senpai_focus_note: str | None = Field(default=None, max_length=1000)
    interview_date: str | None = Field(default=None, max_length=10)   # YYYY-MM-DD, or blank to clear
    senpai_weekly_day: int | None = Field(default=None, ge=1, le=7)
    senpai_learning_rate: float | None = Field(default=None, ge=0, le=1)
    senpai_max_weekly_shift: float | None = Field(default=None, ge=0, le=0.5)
    senpai_max_focus: int | None = Field(default=None, ge=1, le=6)
    senpai_focus_cooldown_days: int | None = Field(default=None, ge=0, le=60)
    senpai_min_evidence_weeks: int | None = Field(default=None, ge=1, le=8)
    username: str | None = None
    poll_interval_seconds: int | None = None
    review_limit: int | None = None
    new_limit: int | None = None
    drill_limit: int | None = None
    drill_min_signal: float | None = None
    weakness_weight: float | None = None
    breadth_weight: float | None = None
    mistake_weight: float | None = None
    goal_reviews_per_week: int | None = None
    goal_new_per_week: int | None = None
    discover_min_like_ratio: float | None = None
    discover_min_votes: int | None = None
    llm_provider: str | None = None
    llm_model: str | None = None


class LeetCodeCookieUpdate(BaseModel):
    # A blank field keeps the stored value, so updating just one half of the
    # pair does not silently drop the other.
    session: str | None = Field(default=None, max_length=10000)
    csrf: str | None = Field(default=None, max_length=10000)


class ImportPack(BaseModel):
    pack: str
    fetch_metadata: bool = True


class ImportProblem(BaseModel):
    slug: str


class SaveProblem(BaseModel):
    saved: bool = True


class ResolveProblem(BaseModel):
    query: str = Field(max_length=300)


class DeleteProblem(BaseModel):
    confirm_slug: str


class HistoryOpts(BaseModel):
    limit: int = 20


class SweepOpts(BaseModel):
    limit: int = 10


class FollowupGrade(BaseModel):
    question: str
    answer: str


class RecallClarify(BaseModel):
    question: str


# ---- helpers --------------------------------------------------------------------
def _problem_map(store):
    return {p["slug"]: p for p in store.list_problems()}


def _enrichment_map(store):
    return {e["attempt_id"]: e for e in store.list_enrichments()}


def _reviews(store):
    """Review cards as the queue should see them: recalls done since count."""
    reviews, approach = _gather(store.list_reviews, store.list_approach_reviews)
    return scheduler.with_recall_progress(reviews, approach)


def _gather(*fns):
    """Run independent (blocking Firestore) reads concurrently, preserving order.

    The dashboard endpoints each pull several whole collections; issued serially
    that's a chain of round-trips. Fanning them out across a small threadpool
    collapses the chain to roughly the single slowest read.
    """
    with ThreadPoolExecutor(max_workers=len(fns)) as ex:
        return [f.result() for f in [ex.submit(fn) for fn in fns]]


def _effective_tags(e):
    return (e.get("user_overrides") or {}).get("tags") or e.get("mistake_tags") or []


# Un-annotated attempts older than this stay in History instead of re-opening
# the "Solved!" modal on every page load. Lives in config because the sweep for
# untracked solves is bounded by the same window.
PENDING_MAX_AGE_SEC = config.PENDING_MAX_AGE_SEC

# Bump to re-generate stored solution grades after a prompt/schema change.
SOLUTION_PROMPT_VERSION = 3
DRILL_CACHE_FLAG = "pattern_sprint_drills"
DRILL_CACHE_TARGET = 3


def _pending(store, dismissed=False):
    """Recent solves still waiting for a rating. `dismissed` also returns the ones
    closed unrated, which Today offers to rate: until rated, a solve can't move its card."""
    pm = _problem_map(store)
    cutoff = time.time() - PENDING_MAX_AGE_SEC
    out = []
    attempts = store.list_attempts()
    enrichments = None
    for a in attempts:
        if a.get("kind") in ("recall", "sprint") or a.get("source") in ("recall", "sprint"):
            continue
        if a.get("confidence") is not None or a.get("source") == "backfill":
            continue
        if a.get("annotation_dismissed_at") and not dismissed:
            continue
        if (a.get("solved_at") or 0) < cutoff:
            continue
        p = pm.get(a["slug"], {})
        out.append({
            **a, "title": p.get("title", a["slug"]),
            'available_skills': curriculum.skill_options(
                curriculum.classify(a['slug'], p.get('leetcode_tags'), p)['skill_ids']),
            "frontend_id": p.get("frontend_id"), "difficulty": p.get("difficulty"),
            "neetcode_category": p.get("neetcode_category"), "url": p.get("url"),
            "par_sec": config.SOLVE_PAR_SEC.get(p.get("difficulty")),
            # A swept solve can be for a problem outside the library, so the
            # modal can offer to adopt it rather than leaving it unscheduled.
            "in_library": scheduler._in_library(p) if p else False,
        })
        if plans.plan_status(a):
            if enrichments is None:
                enrichments = _enrichment_map(store)
            out[-1]["plan"] = plans.plan_review(
                a, enrichments.get(a["id"]), p.get("canonical_summary"), p.get("difficulty"))
            out[-1]["previous_plan"] = plans.previous_plan(
                attempts, enrichments, a["slug"], a.get("solved_at") or 0, exclude_id=a["id"])
    out.sort(key=lambda a: a.get("solved_at") or 0, reverse=True)
    return out


def _today_iso():
    return dt.date.today().isoformat()


def _is_sprint_attempt(a):
    return a.get("kind") == "sprint" or a.get("source") == "sprint"


def _problem_mastery_state(attempt_count, review, today):
    if review.get("leech"):
        return "leech"
    due_date = review.get("due_date")
    if attempt_count == 0:
        return "unattempted"
    if due_date and due_date <= today:
        return "review_due"
    if due_date:
        return "reviewing"
    return "learning"


def _problem_due_status(review, today):
    due_date = review.get("due_date")
    if not due_date:
        return "unscheduled"
    return "due" if due_date <= today else "upcoming"


def _problem_sort_key(sort):
    difficulty_order = {"Easy": 0, "Medium": 1, "Hard": 2}

    def number_key(p):
        return (p.get("frontend_id") is None, p.get("frontend_id") or 9999,
                p.get("title", "").lower(), p.get("slug", ""))

    if sort == "title":
        return lambda p: (p.get("title", "").lower(), number_key(p))
    if sort == "difficulty":
        return lambda p: (difficulty_order.get(p.get("difficulty"), 99), number_key(p))
    if sort == "acceptance":  # LeetCode's % solved, highest (easiest) first; unknown last
        return lambda p: (p.get("ac_rate") is None, -(p.get("ac_rate") or 0), number_key(p))
    if sort == "due_date":
        return lambda p: (p.get("due_date") is None, p.get("due_date") or "", number_key(p))
    if sort == "last_attempt":
        return lambda p: (p.get("last_attempt_at") is None,
                          -(p.get("last_attempt_at") or 0), number_key(p))
    if sort == "attempts":
        return lambda p: (-p.get("attempt_count", 0), number_key(p))
    return number_key


def _facet_rows(counts, order):
    indexed = {value: i for i, value in enumerate(order)}
    return [
        {"value": value, "count": count}
        for value, count in sorted(
            counts.items(),
            key=lambda item: (
                indexed.get(item[0], len(indexed)),
                item[0].lower(),
            ),
        )
    ]


def _drill_exclude_slugs(store, queue):
    exclude = {
        item["slug"] for item in queue.get("reviews", []) + queue.get("new", [])
        if item.get("slug")
    }
    active = store.latest_active_session()
    if active and active.get("slug"):
        exclude.add(active["slug"])
    for item in _pending(store):
        if item.get("slug"):
            exclude.add(item["slug"])
    # Recently-drilled problems are on cooldown — keep them out of the cached drill
    # lane too, so a just-completed drill can't linger for the rest of the day.
    settings = store.get_settings()
    recent_drills = [a for a in store.list_attempts() if a.get("kind") == "drill"]
    exclude |= scheduler._recently_attempted_slugs(
        recent_drills, dt.date.today(), settings.get("drill_cooldown_days", 7))
    return exclude


def _build_drills(store, exclude_slugs):
    problems, attempts, reviews, enrichments, settings = _gather(
        store.list_problems, store.list_attempts, lambda: _reviews(store),
        store.list_enrichments, store.get_settings)
    return scheduler.build_drill_lane(
        problems, attempts, reviews, settings, enrichments=enrichments,
        exclude_slugs=exclude_slugs,
    )


def _cached_drills(store, exclude_slugs):
    cache = store.get_flags().get(DRILL_CACHE_FLAG) or {}
    drills = [
        item for item in cache.get("drills", [])
        if item.get("slug") and item["slug"] not in exclude_slugs
    ]
    fresh = cache.get("date") == _today_iso()
    return drills, fresh


def _store_drill_cache(store, drills):
    """Persist today's drill lane — but only when it differs from what's stored.

    /api/today is a read endpoint, yet it owns this cache. Rewriting an
    identical flag on every load churns the revision counters the client watches
    to decide whether anything changed, which would defeat its view cache
    outright for anyone whose drill lane is legitimately empty.
    """
    payload = drills[:DRILL_CACHE_TARGET]
    cache = store.get_flags().get(DRILL_CACHE_FLAG) or {}
    if cache.get("date") == _today_iso() and cache.get("drills") == payload:
        return
    store.set_flag(DRILL_CACHE_FLAG, {
        "date": _today_iso(),
        "refreshed_at": int(time.time()),
        "drills": payload,
    })


def _refresh_drill_cache(uid, exclude_slugs=None):
    store = get_store(uid)
    _store_drill_cache(store, _build_drills(store, set(exclude_slugs or ())))


def _replace_completed_drill_cache(uid, completed_slug):
    store = get_store(uid)
    cache = store.get_flags().get(DRILL_CACHE_FLAG) or {}
    cached = [d for d in cache.get("drills", []) if d.get("slug") != completed_slug]
    target = max(len(cache.get("drills", [])), DRILL_CACHE_TARGET)

    problems, attempts, reviews, enrichments, settings = _gather(
        store.list_problems, store.list_attempts, lambda: _reviews(store),
        store.list_enrichments, store.get_settings)
    queue = scheduler.build_daily_queue(
        problems, attempts, reviews, settings, enrichments=enrichments,
    )
    exclude = _drill_exclude_slugs(store, queue) | {d["slug"] for d in cached}
    replacements = scheduler.build_drill_lane(
        problems, attempts, reviews, settings, enrichments=enrichments,
        exclude_slugs=exclude | {completed_slug},
    )
    if len(cached) + len(replacements) < target:
        replacements += scheduler.build_drill_lane(
            problems, attempts, reviews, settings, enrichments=enrichments,
            exclude_slugs=exclude,
        )

    seen = {d["slug"] for d in cached}
    for item in replacements:
        slug = item.get("slug")
        if not slug or slug in seen:
            continue
        cached.append(item)
        seen.add(slug)
        if len(cached) >= target:
            break

    store.set_flag(DRILL_CACHE_FLAG, {
        "date": _today_iso(),
        "refreshed_at": int(time.time()),
        "drills": cached[:target],
    })


async def _enrich_bg(uid, attempt_id):
    store = get_store(uid)
    await enrich.enrich_attempt(store, attempt_id)
    # Usually already done at Accepted, for the post-solve modal.
    done = (store.get_enrichment(attempt_id) or {}).get("debrief_prompt_version", 0)
    if done < debrief.PROMPT_VERSION:
        await enrich.write_debrief(store, attempt_id)


async def _recover_code(store, attempt, lc):
    """Fetch the code a detected solve was logged without.

    Code is captured once, at detection, and a cookie that was dead at that
    moment used to leave the solve ungradable for good. Grading asks again with
    the cookie the browser holds now. Returns (attempt, problem): problem is None
    once the code is in hand, else a grade-response dict saying why it isn't —
    "needs_cookie" when the cookie is missing or LeetCode rejects it, so the
    modal can take a fresh one and try again in place. Nothing is persisted for
    a missing cookie: that's a state of this browser, not of the solve.
    """
    def needs(state):
        return {"grading_status": "needs_cookie", "cookie_state": state,
                "graded": None, "grading_error": None}

    def failed(err):
        store.update_attempt(attempt["id"], {
            "solution_grading_status": "failed", "solution_grading_error": err})
        return {"grading_status": "failed", "graded": None, "grading_error": err}

    if not leetcode.has_auth(lc):
        return attempt, needs("missing")
    try:
        details = await leetcode.submission_details(attempt["submission_id"], lc)
    except Exception:
        details = None
    if details and details.get("code"):
        fields = {"code": details["code"]}
        # Only blanks: the rest describes the same submission, so filling in
        # what detection missed never overwrites anything it did capture.
        for k in ("runtime_percentile", "memory_percentile", "lang"):
            if attempt.get(k) is None and details.get(k) is not None:
                fields[k] = details[k]
        store.update_attempt(attempt["id"], fields)
        return {**attempt, **fields}, None
    # No code back. Only a signed-out answer means the cookie; anything else —
    # LeetCode down, a submission it won't show — must not ask for a new one.
    try:
        username = await leetcode.signed_in_as(lc)
    except Exception:
        return attempt, failed("Couldn't reach LeetCode to fetch your code. Try again.")
    if not username:
        return attempt, needs("expired")
    return attempt, failed("LeetCode didn't return the code for this submission.")


async def _grade_solution(store, attempt, lc=None):
    """Grade an attempt's code and persist the result. Returns the response dict
    the modal expects: {grading_status, graded, grading_error[, cookie_state]}.
    Never raises."""
    if not config.LEARNING_FEATURES['assessment']:
        return {'grading_status': 'skipped', 'graded': None, 'grading_error': None}
    if not attempt.get("code") and attempt.get("submission_id"):
        attempt, problem = await _recover_code(store, attempt, lc)
        if problem:
            return problem
    code = attempt.get("code")
    if not code:
        store.update_attempt(attempt["id"], {"solution_grading_status": "skipped"})
        return {"grading_status": "skipped", "graded": None, "grading_error": None}
    try:
        # Graded as soon as it's Accepted, before any rating: the claim is the
        # plan's target, or a complexity typed on an older solve.
        custom = concurrency.is_custom(store.get_problem(attempt["slug"]))
        graded, err = await (concurrency.grade_solution(store, attempt) if custom else coach.grade_solution(
            store, attempt["slug"], code, attempt.get("lang"),
            attempt.get("complexity_time") or attempt.get("complexity_target_time"),
            attempt.get("complexity_space") or attempt.get("complexity_target_space"),
            execution_status=assessment.observed(attempt),
            asked=attempt.get("followups_asked"),
        ))
    except Exception as exc:  # defensive; coach already swallows LLM errors
        graded, err = None, str(exc)
    if not graded:
        store.update_attempt(attempt["id"], {
            "solution_grading_status": "failed",
            "solution_grading_error": err or "grading returned no result",
        })
        return {"grading_status": "failed", "graded": None,
                "grading_error": err or "grading returned no result"}
    if graded.get("negatives") and not graded.get("improvements"):
        graded = {**graded, "improvements": graded.get("negatives") or []}
    latest = store.get_attempt(attempt['id']) or {}
    if assessment.code_identity(latest.get('code')) != assessment.code_identity(code):
        return {'grading_status': 'skipped', 'graded': None, 'grading_error': 'Submission changed during grading; grade the saved revision again.'}
    normalized = assessment.normalize(attempt, store.get_problem(attempt['slug']) or {}, graded)
    if attempt['slug'] == 'sort-colors':
        problem = store.get_problem(attempt['slug']) or {}
        normalized['correctness_objections'] = [await assessment.verify_sort_colors(
            attempt, claim, problem.get('question_id'), lc) for claim in normalized['correctness_objections']]
    if assessment.code_identity((store.get_attempt(attempt['id']) or {}).get('code')) != assessment.code_identity(code):
        return {'grading_status': 'skipped', 'graded': None, 'grading_error': 'Submission changed during verification'}
    graded = {**graded, 'assessment': normalized}
    history = list(latest.get("assessment_history") or [])
    if attempt.get("solution_grade"):
        history.append({"grade": attempt["solution_grade"], "assessment": attempt.get("assessment"), "replaced_at": int(time.time())})
    store.update_attempt(attempt["id"], {
        "assessment": normalized,
        "assessment_history": history,
        'assessment_revision': latest.get('assessment_revision', 0) + 1,
        "solution_grade": {**graded, "prompt_version": SOLUTION_PROMPT_VERSION},
        "solution_grading_status": "viewed", "solution_grading_error": None,
    })
    return {"grading_status": "viewed", "graded": graded, "grading_error": None}


async def _prep_problem_bg(uid, slug):
    store = get_store(uid)
    await coach.ensure_hint_ladder(store, slug)
    await coach.ensure_canonical(store, slug)


def _latest_recall_by_slug(store):
    latest = {}
    for a in store.list_attempts():
        if a.get("kind") != "recall":
            continue
        slug = a.get("slug")
        if not slug:
            continue
        prev = latest.get(slug)
        if not prev or (a.get("solved_at") or 0) >= (prev.get("solved_at") or 0):
            latest[slug] = a
    return latest


def _is_today(ts):
    if not ts:
        return False
    return time.strftime("%Y-%m-%d", time.localtime(ts)) == time.strftime("%Y-%m-%d")


def _decorate_recall_items(items, latest):
    """Attach in-flight recall state to review items, dropping ones already
    recalled today. Shared by the daily queue and the full review board."""
    out = []
    for item in items:
        if item.get("mode") != "recall":
            out.append(item)
            continue
        attempt = latest.get(item["slug"])
        if not attempt:
            out.append(item)
            continue
        status = attempt.get("grading_status")
        if status in ("ready", "viewed") and _is_today(attempt.get("solved_at")):
            continue
        if status in ("pending", "failed", "ready"):
            item["recall_attempt_id"] = attempt.get("id")
            item["grading_status"] = status
        out.append(item)
    return out


def _with_recall_state(queue, store):
    have = {r['slug'] for r in queue.get('reviews', [])}
    for review in store.list_approach_reviews():
        if review.get('due_date', '9999') <= _today_iso() and review['slug'] not in have:
            p = store.get_problem(review['slug']) or {}
            if p:
                item = scheduler.review_card(review, p, 0)
                item.update(mode='recall', reason='Approach recall', evidence_dimension='approach')
                queue.setdefault('reviews', []).append(item)
                have.add(review['slug'])
    queue["reviews"] = _decorate_recall_items(
        queue.get("reviews", []), _latest_recall_by_slug(store))
    return queue


def _recall_attempt_payload(store, attempt_id):
    attempt = store.get_attempt(attempt_id)
    if not attempt or attempt.get("kind") != "recall":
        return None
    prob = store.get_problem(attempt["slug"]) or {}
    return {
        **attempt,
        "title": prob.get("title", attempt["slug"]),
        "difficulty": prob.get("difficulty"),
        "category": prob.get("neetcode_category"),
        "url": prob.get("url"),
    }


async def _hydrate_problem_content(store, slug, lc):
    p = store.get_problem(slug)
    if not p:
        return None
    if not p.get("content_html"):
        try:
            meta = await leetcode.question(slug, lc)
        except Exception:
            meta = None
        if meta and meta.get("content_html"):
            store.upsert_problem({
                "slug": slug,
                "content_html": meta.get("content_html"),
                "frontend_id": meta.get("frontend_id") or p.get("frontend_id"),
                "title": meta.get("title") or p.get("title"),
                "difficulty": meta.get("difficulty") or p.get("difficulty"),
                "leetcode_tags": meta.get("tags") or p.get("leetcode_tags", []),
                "likes": meta.get("likes"),
                "dislikes": meta.get("dislikes"),
                "like_ratio": meta.get("like_ratio"),
                "ac_rate": meta.get("ac_rate"),
                "paid_only": meta.get("paid_only"),
                "similar_slugs": meta.get("similar_slugs") or p.get("similar_slugs", []),
            })
            p = store.get_problem(slug) or p
    return p


def _one_line(text):
    return " ".join((text or "").splitlines()).strip()


def _canonical_key_ideas(problem):
    canonical = (problem or {}).get("canonical_summary") or {}
    return [str(i) for i in (canonical.get("key_ideas") or []) if str(i).strip()]


def _sprint_fallback(actual_category, key_ideas=None, grading_error=None):
    return {
        "status": "needs_self_grade",
        "actual_category": actual_category,
        "key_ideas": key_ideas or [],
        "message": "LLM grading unavailable; compare your prediction to the actual category.",
        "grading_error": grading_error,
    }


# ---- dashboard ------------------------------------------------------------------
@app.get("/api/rev")
def api_rev(uid: str = Depends(auth.require_user)):
    """Cheap freshness check — no Firestore, answered from process memory.

    The client caches each rendered tab against this snapshot. An identical
    snapshot proves nothing it is displaying has changed, so it can skip the
    refetch entirely instead of guessing at a staleness window. `date` is in
    here because the daily queue turns over at midnight without any write.
    `writes` counts every write and `boot` names this process: the client's
    cached GET responses are only reused while both are unchanged.
    """
    return {"rev": get_store(uid).revisions(), "date": _today_iso(),
            "writes": store_mod.write_count(), "boot": store_mod.BOOT}


@app.get("/api/logs/warnings")
def api_log_warnings(since: int = 0, boot: Optional[str] = None, uid: str = Depends(auth.require_user)):
    """Recent server logs (INFO and above) for frontend toasts."""
    data = log_events.snapshot(since if boot in (None, store_mod.BOOT) else 0)
    return JSONResponse({**data, "boot": store_mod.BOOT}, headers={"Cache-Control": "no-store"})


@app.get("/api/logs/warnings/stream")
async def api_log_warnings_stream(request: Request, since: Optional[int] = None, uid: str = Depends(auth.require_user)):
    """SSE stream of server log warnings and errors."""
    loop = asyncio.get_running_loop()
    q = asyncio.Queue()
    log_events.subscribe(loop, q)

    async def events():
        try:
            yield ": connected\n\n"
            if since is not None:
                for ev in log_events.get_warnings(since=since):
                    yield f"id: {ev['id']}\ndata: {json.dumps(ev)}\n\n"
            while True:
                if await request.is_disconnected():
                    break
                try:
                    ev = await asyncio.wait_for(q.get(), timeout=20.0)
                    yield f"id: {ev['id']}\ndata: {json.dumps(ev)}\n\n"
                except asyncio.TimeoutError:
                    yield ": keepalive\n\n"
        finally:
            log_events.unsubscribe(loop, q)

    return StreamingResponse(events(), media_type="text/event-stream",
                             headers=chat_stream.HEADERS)


def _practice_store(uid):
    """Quickfire needs no network: its results fall back to a local mirror."""
    return practice_offline.OfflinePractice(get_store(uid), uid)


@app.get("/api/practice")
def api_practice(uid: str = Depends(auth.require_user)):
    store = _practice_store(uid)
    return {**practice.catalog(), "storage_scope": uid,
            "status": practice_queue.status(store.list_light_practice()),
            "sync": store.sync_status()}


@app.get("/api/practice/resume/{question_id}")
def api_practice_resume(question_id: str, uid: str = Depends(auth.require_user)):
    """Reconstruct the same variation and reconcile an interrupted answer save."""
    try:
        q = practice.from_id(question_id)
    except ValueError as exc:
        raise HTTPException(404, str(exc)) from exc
    store = _practice_store(uid)
    result = store.get_light_practice(question_id)
    if result:
        result = {**result, "related_problems": practice.practice_skills.related_problems(
            q["template"], store.list_light_practice()), "sync": store.sync_status()}
    return {"question": practice.public_question(q), "result": result}


@app.get("/api/practice/question/{template}")
def api_practice_question(template: str, uid: str = Depends(auth.require_user)):
    try:
        return practice.public_question(practice.question(template, secrets.randbits(32)))
    except ValueError as exc:
        raise HTTPException(404, str(exc)) from exc


@app.get("/api/practice/next")
def api_practice_next(mode: str = "", topic: str = "", recent: str = "", difficulty: str = "",
                      uid: str = Depends(auth.require_user)):
    """The next exercise in a practice run, chosen from saved outcomes.

    recent lists the templates already served in this run (comma-separated),
    so a miss returns after a gap instead of immediately.
    """
    if difficulty not in {"", "foundation", "standard", "stretch"}:
        raise HTTPException(400, "Unknown difficulty")
    metadata = {e["id"]: e for e in practice.catalog()["exercises"]}
    candidates = {e["id"]: e["topic"] for e in metadata.values()
                  if (not mode or e["mode"] == mode) and (not topic or e["topic"] == topic) and (not difficulty or e["difficulty"] == difficulty)}
    try:
        results = _practice_store(uid).scheduling_results()
        template = practice_queue.pick(candidates, results,
                                       recent.split(",")[-50:] if recent else [], int(time.time()),
                                       random.Random(secrets.randbits(64)), metadata=metadata)
    except ValueError as exc:
        raise HTTPException(404, str(exc)) from exc
    if template is None:
        return {'completed': True, 'reason': 'No due, unseen or useful repair exercises match this filter.'}
    question = practice.public_question(practice.question(template, secrets.randbits(32)))
    question['familiar'] = any(r.get('template') == template and not r.get('exposure_only') for r in results)
    return question


@app.post('/api/practice/exposure')
def api_practice_exposure(body: PracticeExposure, uid: str = Depends(auth.require_user)):
    try:
        q = practice.from_id(body.question_id)
    except ValueError as exc:
        raise HTTPException(400, str(exc)) from exc
    _practice_store(uid).record_practice_exposure(q['id'], {
        'question_id': q['id'], 'template': q['template'], 'exposed_at': body.exposed_at if body.exposed_at is not None else int(time.time()),
        'exposure_only': True, 'assisted': body.choices})
    return {'ok': True}


class PracticeTiming(BaseModel):
    question_id: str = Field(max_length=100)
    kind: Literal['feedback', 'abandoned']
    elapsed_sec: float = Field(ge=0, le=604800)
    uncertain: bool = False


@app.post('/api/practice/timing')
def api_practice_timing(body: PracticeTiming, uid: str = Depends(auth.require_user)):
    try:
        practice.from_id(body.question_id)
    except ValueError as exc:
        raise HTTPException(400, str(exc)) from exc
    store = get_store(uid)
    key = 'timing-' + body.kind + '-' + body.question_id
    old = store.get_learning_state(key) or {}
    duration = max(body.elapsed_sec, (old.get('timing') or {}).get('elapsed_sec', 0))
    doc = {'record_kind': body.kind, 'source_question': body.question_id,
           'timing': {'elapsed_sec': duration, 'source': 'measured',
                      'uncertain_sec': duration if body.uncertain else None}}
    store.save_learning_state(key, doc)
    return {'ok': True}


@app.post("/api/practice/guess")
def api_practice_guess(body: PracticeAnswer, uid: str = Depends(auth.require_user)):
    try:
        return _practice_store(uid).mark_light_practice_guess(body.question_id)
    except ValueError as exc:
        raise HTTPException(400, str(exc)) from exc


@app.post("/api/practice/check")
def api_practice_check(body: PracticeAnswer, uid: str = Depends(auth.require_user)):
    """Try a counterexample without revealing the solution or finalizing it."""
    try:
        q = practice.from_id(body.question_id)
        if q["input_type"] != "array":
            raise ValueError("Only counterexamples support checking")
        import json
        return practice.counterexample(q, json.loads(body.answer or ""))
    except (ValueError, TypeError) as exc:
        raise HTTPException(400, str(exc)) from exc


@app.post("/api/practice/answer")
def api_practice_answer(body: PracticeAnswer, uid: str = Depends(auth.require_user)):
    try:
        q = practice.from_id(body.question_id)
        result = practice.grade(q, body.answer, body.reveal, body.recall)
    except ValueError as exc:
        raise HTTPException(400, str(exc)) from exc
    result["assisted"] = body.assisted
    now = int(time.time())
    if body.answered_at is not None and body.answered_at > now + 60:
        raise HTTPException(400, 'Answer timestamp is in the future; check the device clock')
    result["answered_at"] = body.answered_at if body.answered_at is not None else now
    if body.exposed_at is not None:
        if body.exposed_at > result['answered_at']:
            raise HTTPException(400, 'Exposure must precede the answer')
        result['exposed_at'] = body.exposed_at
    result['practice_only'] = not config.LEARNING_FEATURES['quickfire']
    result['skill_id'] = practice.practice_skills.SKILL_IDS.get(practice.practice_skills.concept(q['template']))
    result['timing'] = {'elapsed_sec': body.elapsed_sec, 'source': 'measured' if body.elapsed_sec is not None else 'missing',
                        'uncertain_sec': body.elapsed_sec if body.timing_uncertain else None}
    # A retry after a lost response returns the first saved result, rather than
    # turning a revealed answer into a correct attempt or counting it twice.
    store = _practice_store(uid)
    saved = store.save_light_practice(q["id"], result)
    return {**saved, "related_problems": practice.practice_skills.related_problems(
        q["template"], store.list_light_practice()), "sync": store.sync_status()}


@app.get("/api/overview")
def api_overview(uid: str = Depends(auth.require_user)):
    store = get_store(uid)
    problems, attempts, reviews, settings = _gather(
        store.list_problems, store.list_attempts, lambda: _reviews(store), store.get_settings)
    ov = scheduler.overview(problems, attempts, reviews)
    ov["newly_mastered"] = gamify.check_mastery_moments(store)
    selected = llm.current_model(settings)
    ov["llm_enabled"] = selected["enabled"]
    ov["llm_provider"] = selected["provider"]
    ov["llm_model"] = selected["model"]
    ov["chat_model"] = model_areas.model_for("coach")   # the coach pill shows the page coach's model
    ov["chat_model_free"] = model_areas.free(ov["chat_model"])
    return ov


@app.get("/api/today")
def api_today(bg: BackgroundTasks, uid: str = Depends(auth.require_user)):
    store = get_store(uid)
    problems, attempts, reviews, enrichments, settings = _gather(
        store.list_problems, store.list_attempts, lambda: _reviews(store),
        store.list_enrichments, store.get_settings)
    try:  # Senpai's focus nudges new-problem choice; a missing plan just means no nudge.
        settings = {**settings, "senpai_focus_categories": senpai_service.focus_categories(store)}
    except Exception:
        pass
    queue = scheduler.build_daily_queue(
        problems, attempts, reviews, settings, enrichments=enrichments,
    )
    exclude_slugs = _drill_exclude_slugs(store, queue)
    drills, fresh = _cached_drills(store, exclude_slugs)
    if drills:
        queue["drills"] = drills[:DRILL_CACHE_TARGET]
        if not fresh:
            bg.add_task(_refresh_drill_cache, uid, exclude_slugs)
    else:
        queue["drills"] = scheduler.build_drill_lane(
            problems, attempts, reviews, settings, enrichments=enrichments,
            exclude_slugs=exclude_slugs,
        )
        _store_drill_cache(store, queue["drills"])
    if config.LEARNING_FEATURES['recovery']:
        queue['learning_checks'] = learning_sequences.due_checks(store.list_learning_state(), int(time.time()))
        queue['learning_recovery'] = learning_sequences.recommendation(learning_evidence.project(problems, attempts))
    return _with_recall_state(queue, store)


@app.get("/api/reviews/schedule")
def api_review_schedule(uid: str = Depends(auth.require_user)):
    """The whole review board, segmented by when each card is due.

    /api/today caps reviews at review_limit — the right scope for a day's work,
    but it makes the board look like it only ever holds five cards.
    """
    store = get_store(uid)
    problems, reviews = _gather(store.list_problems, lambda: _reviews(store))
    segments = scheduler.review_schedule(problems, reviews)
    latest = _latest_recall_by_slug(store)
    out = []
    for seg in segments:
        items = _decorate_recall_items(seg["items"], latest)
        if not items:
            continue
        out.append({**seg, "items": items, "count": len(items)})
    return out


Scope = Literal["core", "all"]


@app.get("/api/topics")
def api_topics(scope: Scope = "core", uid: str = Depends(auth.require_user)):
    store = get_store(uid)
    return scheduler.topic_stats(
        store.list_problems(), store.list_attempts(), store.list_enrichments(), scope=scope)


@app.get("/api/topics/tree")
def api_topics_tree(scope: Scope = "core", uid: str = Depends(auth.require_user)):
    store = get_store(uid)
    return scheduler.topic_tree(
        store.list_problems(), store.list_attempts(), store.list_enrichments(), scope=scope)


@app.get("/api/insights")
def api_insights(uid: str = Depends(auth.require_user)):
    return insights.build(get_store(uid))


@app.get("/api/surprise")
def api_surprise(uid: str = Depends(auth.require_user)):
    """A random new core problem, for a blind start: only the slug and title,
    so the client can't show the difficulty or topic before the run."""
    store = get_store(uid)
    pool = scheduler.surprise_pool(store.list_problems(), store.list_attempts())
    if not pool:
        return {"slug": None}
    p = random.choice(pool)
    return {"slug": p["slug"], "title": p.get("title", p["slug"]), "left": len(pool)}


class PlanDrillSubmit(BaseModel):
    slug: str
    approach: str = Field(..., min_length=1, max_length=4000)
    complexity_time: str | None = Field(None, max_length=80)
    complexity_space: str | None = Field(None, max_length=80)
    elapsed_sec: float | None = Field(None, ge=0)


@app.get("/api/plan-drill/next")
def api_plan_drill_next(uid: str = Depends(auth.require_user)):
    """A random new problem to plan, not one drilled in the last 30 days.
    Title only, so the drill is blind like "Surprise me"."""
    store = get_store(uid)
    cutoff = int(time.time()) - 30 * 86400
    recent = {d.get("slug") for d in store.list_knowledge("plan_drills") if (d.get("at") or 0) >= cutoff}
    pool = scheduler.surprise_pool(store.list_problems(), store.list_attempts())
    pool = [p for p in pool if p["slug"] not in recent] or pool
    if not pool:
        return {"slug": None}
    p = random.choice(pool)
    return {"slug": p["slug"], "title": p.get("title", p["slug"])}


@app.post("/api/plan-drill")
async def api_plan_drill(body: PlanDrillSubmit, uid: str = Depends(auth.require_user)):
    """Plan only: write how you'd solve a new problem, have it graded as an
    interviewer would, see the key ideas. Nothing is scheduled and the problem
    stays new; the plan and its grade are kept for your mistake notes."""
    store = get_store(uid)
    prob = store.get_problem(body.slug)
    if not prob:
        raise HTTPException(404, "unknown problem")
    grade, canonical, err = await enrich.grade_drill_plan(
        store, body.slug, body.approach.strip(), body.complexity_time, body.complexity_space)
    now = int(time.time())
    doc = {"slug": body.slug, "at": now, "approach": body.approach.strip(),
           "complexity_time": body.complexity_time, "complexity_space": body.complexity_space,
           "elapsed_sec": body.elapsed_sec, "grade": grade, "grading_error": err}
    store.put_knowledge("plan_drills", f"{now}-{secrets.token_hex(4)}", doc)
    return {"grade": grade, "grading_error": err, "llm": llm.enabled(store.get_settings()),
            "key_ideas": (canonical or {}).get("key_ideas") or [],
            "optimal_time": (canonical or {}).get("time"), "optimal_space": (canonical or {}).get("space"),
            "title": prob.get("title"), "difficulty": prob.get("difficulty"), "category": prob.get("neetcode_category")}


@app.get("/api/stuck-notes")
def api_stuck_notes(uid: str = Depends(auth.require_user)):
    """Your recurring mistakes on algorithm problems and the steps your plans
    lacked: data only, for the solve page's info tip."""
    store = get_store(uid)
    return insights.stuck_notes(store.list_problems(), store.list_attempts(), store.list_enrichments(),
                                store.list_knowledge('plan_drills'))


@app.get("/api/failure-mode/{tag}")
def api_failure_mode(tag: str, uid: str = Depends(auth.require_user)):
    store = get_store(uid)
    pm = _problem_map(store)
    em = _enrichment_map(store)
    attempts = insights.failure_mode_attempts(
        tag, list(pm.values()), store.list_attempts(), list(em.values()))
    return {"tag": tag, "attempts": attempts}


# ---- sessions -------------------------------------------------------------------
@app.post("/api/session/plan-check")
async def api_session_plan_check(uid: str = Depends(auth.require_user)):
    """Critique the active run's plan, on request, while the clock runs.

    Nothing in the start path waits on this: the timer is already going when
    it's asked for, and it's never shown unasked — an unrequested critique of
    a plan is a hint. Asking is recorded on the run and carried to the solve.
    """
    store = get_store(uid)
    s = store.latest_active_session()
    if not s:
        raise HTTPException(400, "no active session")
    if s.get("plan_status") != "planned":
        raise HTTPException(400, "this run has no plan to check")
    settings = store.get_settings()
    if not llm.enabled(settings):
        return {"ok": True, "llm": False, "critique": None}
    critique = s.get("plan_check")
    if not critique:
        prob = store.get_problem(s["slug"]) or {}
        critique, err = await llm.extract_or_error("critique_plan", {
            "slug": s["slug"],
            "title": prob.get("title", s["slug"]),
            "category": prob.get("neetcode_category") or prob.get("category"),
            "difficulty": prob.get("difficulty"),
            "predicted_category": s.get("predicted_category"),
            "predicted_approach": s.get("predicted_approach"),
            "complexity_target_time": s.get("complexity_target_time"),
            "complexity_target_space": s.get("complexity_target_space"),
            "planned_edge_cases": (s.get("planned_edge_cases") or [])[:3],
        }, settings=settings)
        if not critique:
            raise HTTPException(502, err or "plan check unavailable")
    store.update_session(s["id"], {"plan_check": critique, "plan_check_revealed": True})
    return {"ok": True, "llm": True, "critique": critique}


def _active_payload(prob, s, settings):
    """The live-run view of a session, from data the caller already holds.

    Starting a session and then asking /session/active what was started costs a
    second round-trip — and a guaranteed-cold one, since the write just
    invalidated the sessions cache. Both endpoints build the payload from here
    instead, so /session/start can answer with the view the client is about to
    render.
    """
    now = int(time.time())
    paused_at = s.get("paused_at")
    return {
        "session_id": s["id"], "slug": s["slug"], "started_at": s["started_at"],
        "kind": s.get("kind"), "elapsed_sec": poller.run_clock(s, now),
        # The plan's minutes are on the solve's clock too: it shows from there.
        "plan_sec": plans.plan_sec(s),
        "paused_at": paused_at, "paused_sec": s.get("paused_sec", 0) or 0,
        "is_paused": bool(paused_at),
        "title": prob.get("title", s["slug"]), "url": prob.get("url"),
        "difficulty": None if s.get("blind") else prob.get("difficulty"),
        "blind": bool(s.get("blind")),
        # SQL and concurrency test the language: the stuck checklist is for problem solving.
        "knowledge": not insights._algorithmic(prob),
        "hint_level": s.get("hint_level", 0),
        # Only the hints already given, so a reload keeps them on screen.
        "hints": _hints_given(prob, s),
        "hints_available": _hints_available(prob, s, settings),
        "chat": _chat(prob, s),
        "chat_available": _chat_available(s, settings),
        "give_up_available": _assisted(s) and (llm.enabled(settings) or bool(coach.give_up_fallback(prob))),
        "give_up": _walk(s) if s.get("gave_up") else None,
        "end_available": s.get("kind") != "mock",
        'recovery_available': config.LEARNING_FEATURES['recovery'] and not s.get('lesson_declined'),
        "plan_status": s.get("plan_status"),
        "surface": s.get("surface") or "leetcode",
        "interview": bool(s.get("interview")),
        # Optimizing an Accepted isn't a solve against the clock.
        "par_sec": (None if s.get("kind") == "optimize" or s.get("blind")
                    else config.SOLVE_PAR_SEC.get(prob.get("difficulty"))),
        "takeaway": s.get("takeaway"),
        "optimizes": s.get("optimizes"),
        "plan_check_available": s.get("plan_status") == "planned" and llm.enabled(settings),
        # Only once asked for: a critique shown unasked would be a free hint.
        "plan_check": s.get("plan_check") if s.get("plan_check_revealed") else None,
    }


def _assisted(s):
    """Solve assistance and walkthroughs exclude mocks and accepted solves."""
    return s.get("kind") not in ("mock", "optimize")


def _ladder_rung(s):
    # A run from before live hints counted only ladder rungs in hint_level.
    return s.get("ladder_rung", s.get("hint_level", 0) if s.get("hint_log") is None else 0)


def _hints_given(prob, s):
    if s.get("hint_log") is not None:
        return [h["text"] for h in s["hint_log"]]
    return (prob.get("hint_ladder") or [])[:s.get("hint_level", 0)]


def _chat(prob, s):
    """The run's coach chat: what you said and each hint, stamped with the run
    clock. Runs from before the chat hold only their hints, unstamped."""
    if s.get("chat") is not None:
        return s["chat"]
    return [{"role": "coach", "text": t} for t in _hints_given(prob, s)]


def _chat_available(s, settings):
    """Talking to the interviewer needs the editor and an LLM to answer."""
    return s.get("kind") != "mock" and s.get("surface") == "editor" and llm.enabled(settings)


def _hints_available(prob, s, settings):
    """In the editor with an LLM, hints never run out; else it's the ladder's rungs."""
    if s.get("kind") == "optimize":
        return _chat_available(s, settings)
    if not _assisted(s):
        return False
    if s.get("surface") == "editor" and llm.enabled(settings):
        return True
    ladder = prob.get("hint_ladder")
    return _ladder_rung(s) < len(ladder) if ladder else llm.enabled(settings)


@app.post("/api/session/start")
@timed_start('leetcode')
def api_session_start(body: StartSession, bg: BackgroundTasks,
                      uid: str = Depends(auth.require_user),
                      lc=Depends(auth.leetcode_auth)):
    store = get_store(uid)
    prob = store.get_problem(body.slug)
    if not prob:
        raise HTTPException(404, "unknown problem")
    if premium.local(prob):
        prob = premium.overlay(store, uid, prob)
    settings = store.get_settings()
    started = int(time.time())
    takeaway = plans.last_takeaway(store.list_attempts(), _enrichment_map(store), body.slug)
    if takeaway:
        takeaway["title"] = prob.get("title", body.slug)
    doc = {
        "slug": body.slug, "started_at": started, "status": "active",
        "kind": body.kind, "attempt_id": None, "hint_level": 0,
        "paused_at": None, "paused_sec": 0,
        "predicted_category": body.predicted_category,
        "predicted_approach": body.predicted_approach,
        "complexity_target_time": body.complexity_target_time,
        "complexity_target_space": body.complexity_target_space,
        "planned_edge_cases": plans.planned_edge_cases(body.model_dump())[:3],
        "plan_status": body.plan_status,
        "plan_time_sec": body.plan_time_sec,
        "surface": body.surface,
        "lang": _editor_lang(prob, _remembered_langs(settings)) if body.surface == "editor" else None,
        "interview": body.surface == "editor" and (body.interview or body.kind == "mock"),
        "blind": body.blind,
        # A first look at a problem outside the library: evidence you can solve unseen ones.
        "unseen": catalog.is_unseen(body.slug, store.list_problems(), store.list_attempts(),
                                    store.get_catalog_status()),
        # Fixed when the run starts: the lesson it opens with doesn't shift under it.
        "takeaway": takeaway,
    }
    # An editor run opens on the starter code. Recorded here, in the same write
    # as the session, so the editor needn't ask /editor/state for it afterwards.
    starter = _starter(prob, doc.get("lang"))
    first = None
    if (doc["surface"] == "editor" and doc["kind"] != "optimize"
            and prob.get("question_id") and starter):
        first = _first_recording(doc, starter)
    sid = store.start_session(doc, recording=first)
    if llm.enabled(settings):
        bg.add_task(_prep_problem_bg, uid, body.slug)
    s = {**doc, "id": sid}
    return {"session_id": sid, "slug": body.slug, "url": prob["url"], "started_at": started,
            "active": _active_payload(prob, s, settings),
            "editor": _editor_state(s, prob, starter, True, first, lc) if first else None}


@app.get("/api/session/active")
def api_session_active(uid: str = Depends(auth.require_user)):
    store = get_store(uid)
    s = store.latest_active_session()
    if not s:
        return {"active": None}
    prob = store.get_problem(s["slug"]) or {}
    return {"active": _active_payload(prob, s, store.get_settings())}


@app.post("/api/session/pause")
def api_session_pause(body: PauseSession, uid: str = Depends(auth.require_user)):
    store = get_store(uid)
    s = store.latest_active_session()
    if not s:
        raise HTTPException(400, "no active session")
    now = int(time.time())
    paused_sec = s.get("paused_sec", 0) or 0
    paused_at = s.get("paused_at")
    if body.paused:
        if not paused_at:
            store.update_session(s["id"], {"paused_at": now})
            paused_at = now
            _log_server_event(store, s, {"k": "pause"})
    else:
        if paused_at:
            paused_sec += max(0, now - paused_at)
            store.update_session(s["id"], {"paused_at": None, "paused_sec": paused_sec})
            paused_at = None
            _log_server_event(store, s, {"k": "resume"})
    elapsed_sec = poller.run_clock({**s, "paused_at": paused_at, "paused_sec": paused_sec}, now)
    return {"ok": True, "paused_at": paused_at, "paused_sec": paused_sec,
            "elapsed_sec": elapsed_sec,
            "is_paused": bool(paused_at)}


@app.post("/api/session/cancel")
def api_session_cancel(uid: str = Depends(auth.require_user)):
    get_store(uid).cancel_active_sessions()
    return {"ok": True}


@app.post("/api/session/hint")
async def api_session_hint(body: Optional[HintRequest] = None,
                           uid: str = Depends(auth.require_user)):
    """Give the active run a hint, or answer what the candidate said.

    In the editor, with an LLM and either a message or code past the starter,
    it's a live reply: what an interviewer would say to the chat so far and the
    code on screen, with up to two marks pinned to its lines. Otherwise — or if
    that call fails — it's the problem's next ladder rung. Every reply counts
    toward hint_level and is logged; the message and reply join the run's chat.
    """
    store = get_store(uid)
    s = store.latest_active_session()
    if not s:
        raise HTTPException(400, "no active session")
    optimizing = s.get("kind") == "optimize"
    if not _assisted(s) and not optimizing:
        raise HTTPException(400, "no hints on this run")
    settings = store.get_settings()
    prob = store.get_problem(s["slug"]) or {}
    log_ = list(s.get("hint_log") or [{"text": t, "src": "ladder"} for t in _hints_given(prob, s)])
    rung = _ladder_rung(s)
    now = int(time.time())
    clock = poller.run_clock(s, now)
    chat = list(_chat(prob, s))
    message = " ".join((body.message or "").split()) if body else ""
    if message:
        # The stamp is the stopwatch on screen: planning time and all.
        chat.append({"role": "me", "text": message, "t": plans.plan_sec(s) + clock})
        store.update_session(s["id"], {"chat": chat})
    hint = None
    if s.get("surface") == "editor" and llm.enabled(settings):
        doc = store.get_recording(s["id"]) or {}
        code = (body.code if body and body.code is not None else None) or doc.get("code") or ""
        if optimizing and not code:
            code = (store.get_attempt(s.get("optimizes")) or {}).get("code") or ""
        if optimizing or message or not coach.untouched(code, _starter(prob, s.get("lang"))):
            events = recording.parse(doc["events"]) if doc.get("events") else []
            hint = await coach.live_hint(
                prob, s, code, chat, recording.last_judged(events), clock // 60, settings=settings)
            if hint:
                hint["src"] = "live"
    if not hint:
        if optimizing:
            return {"hint": None, "level": s.get("hint_level", 0), "chat": chat,
                    "llm": llm.enabled(settings), "available": _hints_available(prob, s, settings)}
        ladder = await coach.ensure_hint_ladder(store, s["slug"])
        if not ladder or rung >= len(ladder):
            return {"hint": None, "level": s.get("hint_level", 0), "exhausted": True, "chat": chat,
                    "llm": llm.enabled(settings), "available": _hints_available(prob, s, settings)}
        hint = {"text": ladder[rung], "marks": [], "src": "ladder"}
        rung += 1
    # A syntax answer is a lookup, not help with the problem: it's logged as a
    # clarification and doesn't count toward hint_level or independence.
    syntax = bool(hint.get("syntax"))
    level = s.get("hint_level", 0) + (0 if syntax else 1)
    log_.append({"text": hint["text"], "src": hint["src"], **({"syntax": True} if syntax else {})})
    events = list(s.get('assistance_events') or [])
    events.append({'kind': 'clarification' if syntax else 'conceptual_hint', 'source': hint['src'], 'at': int(time.time())})
    store.update_session(s['id'], {'assistance_events': events})
    chat.append({"role": "coach", "text": hint["text"],
                 "t": plans.plan_sec(s) + poller.run_clock(s, int(time.time()))})
    store.update_session(s["id"], {"hint_level": level, "hint_log": log_, "ladder_rung": rung, "chat": chat})
    _log_server_event(store, s, {"k": "hint", "level": level, "text": hint["text"], **({"syntax": True} if syntax else {})})
    s = {**s, "hint_level": level, "hint_log": log_, "ladder_rung": rung}
    return {"hint": hint["text"], "marks": hint["marks"], "level": level, "chat": chat, "syntax": syntax,
            "available": _hints_available(prob, s, settings)}


def _walk(s):
    """A run's give-up walkthrough so far. Runs from before the walkthrough
    hold one block of text: it's their first step."""
    steps = s.get("give_up_steps")
    if steps is None:
        steps = [{"text": s["give_up_text"], "marks": []}] if s.get("give_up_text") else []
    return {"steps": steps, "done": bool(s.get("give_up_done"))}


@app.post("/api/session/give-up")
async def api_session_give_up(body: Optional[GiveUpRequest] = None,
                              uid: str = Depends(auth.require_user)):
    """Get walked to a solution one step at a time, writing each yourself.

    Each ask past the steps already on screen makes the next one, read off the
    code as it is now — so it follows the approach you're on and notices a step
    not yet written. Without an LLM, or if the first step fails, it walks the
    cached key ideas instead. The first step marks the solve as having needed
    the solution."""
    store = get_store(uid)
    s = store.latest_active_session()
    if not s:
        raise HTTPException(400, "no active session")
    if not _assisted(s):
        raise HTTPException(400, "nothing to give up on this run")
    walk = _walk(s)
    steps = walk["steps"]
    if walk["done"] or len(steps) > (body.seen if body else 0):
        return walk
    settings = store.get_settings()
    prob = store.get_problem(s["slug"]) or {}
    src = s.get("give_up_src") or ("llm" if steps else None)
    step = None
    if src != "cached" and llm.enabled(settings):
        doc = store.get_recording(s["id"]) or {}
        code = (body.code if body and body.code is not None else None) or doc.get("code")
        if coach.untouched(code, _starter(prob, s.get("lang"))):
            code = None
        events = recording.parse(doc["events"]) if doc.get("events") else []
        step = await coach.give_up_step(prob, s, code, steps, s.get("give_up_track"),
                                        recording.last_judged(events), settings=settings)
        if step:
            src = "llm"
        elif steps:
            return {**walk, "error": "Couldn't get the next step — try again."}
    if not step:
        cached = coach.give_up_fallback(prob) or []
        if len(steps) >= len(cached):
            return {**walk, "done": bool(steps)}
        src = "cached"
        step = {"text": cached[len(steps)], "marks": [], "done": len(steps) + 1 >= len(cached)}
    steps = steps + [{"text": step["text"], "marks": step["marks"]}]
    store.update_session(s["id"], {
        "gave_up": True, "give_up_steps": steps, "give_up_done": step["done"],
        "give_up_src": src, "give_up_track": step.get("track") or s.get("give_up_track")})
    _log_server_event(store, s, {"k": "giveup", "step": len(steps), "text": step["text"]})
    return {"steps": steps, "done": step["done"]}


@app.post("/api/session/end")
async def api_session_end(body: Optional[HintRequest] = None,
                          uid: str = Depends(auth.require_user)):
    """Stop and rate the run: keep an existing Accepted, otherwise log unsolved."""
    store = get_store(uid)
    s = store.latest_active_session()
    if not s:
        raise HTTPException(400, "no active session")
    if s.get("kind") == "optimize":
        _log_server_event(store, s, {"k": "end"})
        store.update_session(s["id"], {"status": "completed", "attempt_id": s["optimizes"]})
        return {"ok": True, "attempt_id": s["optimizes"], "pending": _pending(store)}
    if not _assisted(s):
        raise HTTPException(400, "nothing to end on this run")
    code = body.code if body and body.code is not None else (store.get_recording(s["id"]) or {}).get("code")
    if coach.untouched(code, _starter(store.get_problem(s["slug"]) or {}, s.get("lang"))):
        code = None
    _log_server_event(store, s, {"k": "end"})
    async with _poll_lock(uid):
        aid = poller.record_unsolved(store, s, code, int(time.time()))
    concurrency.finished(uid, s["slug"])
    return {"ok": True, "attempt_id": aid, "pending": _pending(store)}


# One detection pass per user at a time. The session timer and a focus-triggered
# sweep both land here, and each pass awaits LeetCode between checking whether a
# submission is logged and logging it — overlapping, they logged it twice. Keyed
# by loop as well: an asyncio.Lock belongs to the loop it was first awaited on.
_poll_locks = {}


def _poll_lock(uid):
    key = (id(asyncio.get_running_loop()), uid)
    lock = _poll_locks.get(key)
    if lock is None:
        lock = _poll_locks[key] = asyncio.Lock()
    return lock


@app.post("/api/poll")
async def api_poll(bg: BackgroundTasks, uid: str = Depends(auth.require_user),
                   lc=Depends(auth.leetcode_auth)):
    """Detect solves. Called when the tab regains focus, on request, and on load.

    The session pass runs first so a solve the user started here is recorded with
    its clock and prediction; the sweep then picks up anything solved outside the
    app. Both swallow LeetCode failures — detection is a convenience layered over
    the manual log, never a thing that can break the page.
    """
    async with _poll_lock(uid):
        store = get_store(uid)
        username = store.get_settings().get("username")
        new_ids = await poller.check_active_sessions(store, username, lc)
        new_ids += await poller.sweep_untracked_solves(store, username, lc)
        return {"new_attempts": new_ids, "pending": _pending(store)}


# ---- in-app editor --------------------------------------------------------------
# The editor's Run and Submit reach LeetCode through here, and every judging lands
# in the session's recording (recording.py) beside the deltas the page sends.
# Solving on LeetCode's own site stays a first-class path: nothing here is needed
# for a run to start, be detected, or be logged.

_recording_locks = {}


def _recording_lock(uid):
    # A plain lock: the section it guards is a read-modify-write with no awaits,
    # entered both from async routes and from sync ones on the threadpool.
    return _recording_locks.setdefault(uid, threading.Lock())


def _editor_session(store, session_id):
    s = store.get_session(session_id)
    if not s or s.get("status") != "active":
        raise HTTPException(409, "This run is no longer active.")
    return s


def _run_ms(s):
    return max(0, int(time.time() * 1000) - s["started_at"] * 1000)


def _problem_langs(p):
    """{language slug: starter code} the editor can write a problem in. A problem imported before every
    snippet was kept has just its default language."""
    langs = dict(p.get("snippets") or {})
    if p.get("starter_code"):   # from before the language was kept, it was Python
        langs.setdefault(p.get("editor_lang") or leetcode.EDITOR_LANG, p["starter_code"])
    return langs


def _remembered_langs(settings):
    """The languages the user last picked: one for programming problems, one for database problems."""
    return (settings.get("editor_lang"), settings.get("editor_sql_lang"))


def _editor_lang(p, wanted=None):
    """The language to write a problem in here: `wanted` (a run's pick, or the last ones the user picked, as a
    tuple) when the problem has a starter for one, else MySQL for a database problem and Python for the rest.
    Before the problem's snippets are fetched, its SQL category or Database tag says which."""
    have = _problem_langs(p)
    for lang in wanted if isinstance(wanted, (tuple, list)) else (wanted,):
        if lang in have:
            return lang
    if p.get("editor_lang"):
        return p["editor_lang"]
    sql = ((p.get("neetcode_category") or "").startswith("SQL ")
           or "Database" in (p.get("leetcode_tags") or []))
    return leetcode.SQL_LANG if sql else leetcode.EDITOR_LANG


def _starter(p, lang=None):
    """A problem's starter code in `lang` (its default language when unnamed or unknown)."""
    return _problem_langs(p).get(lang) or p.get("starter_code")


def _blank_recording(s):
    return {"slug": s["slug"], "started_at": s["started_at"], "lang": s.get("lang") or leetcode.EDITOR_LANG,
            "v": recording.VERSION, "seq": 0, "events": "", "chain_ok": True, "code": None}


def _first_recording(s, starter):
    """A new run's recording: the starter code as its opening checkpoint."""
    first = [{"t": 0, "k": "c", "code": starter}]
    doc = _blank_recording(s)
    doc["events"] = recording.dump(first)
    doc["code"], _ = recording.advance(None, first)
    return doc


def _append_recording(store, s, client_events=(), seq=None, server_events=()):
    """Append to a run's recording, creating it on first write. A client batch
    whose seq was already applied (a retried request) is dropped; server events
    — judgings, pauses, hints — never are, short of the hard size cap.

    The doc keeps the chain's end state (`code`), so an append checks only what
    it adds rather than replaying the whole log."""
    with _recording_lock(store.uid):
        doc = store.get_recording(s["id"]) or _blank_recording(s)
        if "code" not in doc:  # written before the end state was kept
            doc["code"], _ = recording.advance(None, recording.parse(doc["events"]))
        new = []
        if seq is not None and seq > doc.get("seq", 0):
            client = [e for e in map(recording.clean_client_event, client_events) if e]
            if len(doc["events"]) + len(recording.dump(client)) > recording.MAX_LOG_CHARS:
                doc["truncated"] = True
            else:
                new += client
            doc["seq"] = seq
        server = list(server_events)
        cap = recording.MAX_LOG_CHARS + recording.JUDGING_RESERVE_CHARS
        if len(doc["events"]) + len(recording.dump(new + server)) > cap:
            doc["truncated"] = True
        else:
            new += server
        # The last input run is what the test box reopens with on another device.
        runs = [e for e in new if e.get("k") == "run"]
        if runs:
            doc["last_input"] = runs[-1].get("input")
            doc["runs"] = doc.get("runs", 0) + len(runs)
        if any(e.get("k") == "edge" for e in new):
            doc["edges_checked"] = recording.edges_checked(new, doc.get("edges_checked") or [])
        if new:
            doc["events"] += recording.dump(new)
            doc["code"], mismatches = recording.advance(doc["code"], new)
            doc["chain_ok"] = doc.get("chain_ok", True) and mismatches == 0
        store.save_recording(s["id"], doc)
        return doc


def _log_server_event(store, s, ev):
    """Note a pause, resume or hint in an editor run's recording; else a no-op."""
    if s.get("surface") == "editor" and store.get_recording(s["id"]):
        _append_recording(store, s, server_events=[{"t": _run_ms(s), **ev}])


async def _hydrate_editor(store, slug, lc=None):
    """The problem, with what the editor needs fetched from LeetCode once when an
    older import predates it. The session is sent when there is one: LeetCode
    withholds a premium problem's starter code from anonymous requests."""
    p = store.get_problem(slug) or {}
    if concurrency.is_custom(p):   # written here, never on LeetCode
        return p
    if (p.get("question_id") and p.get("starter_code") and p.get("content_html")
            and p.get("example_testcases") and p.get("snippets") is not None):
        return premium.overlay(store, store.uid, p) if premium.local(p) else p
    try:
        meta = await leetcode.question(slug, lc)
    except Exception:
        meta = None
    if not meta:
        return p
    fields = {k: meta[k] for k in ("question_id", "starter_code", "example_testcases",
                                   "editor_lang", "sql_schema") if meta.get(k)}
    if meta.get("content_html") and not p.get("content_html"):
        fields["content_html"] = meta["content_html"]
    fields["snippets"] = meta.get("snippets") or {}   # even none: an empty one says it has been looked for
    fields["paid_only"] = bool(meta.get("paid_only"))
    if fields:
        store.upsert_problem({"slug": slug, **fields})
        p = {**p, **fields}
    # Premium without a subscription: judged here, in Python, on tests written for it.
    return premium.overlay(store, store.uid, p) if premium.local(p) else p


@app.get("/api/editor/state")
async def api_editor_state(session_id: str, uid: str = Depends(auth.require_user),
                           lc=Depends(auth.leetcode_auth)):
    """What the editor opens with: the statement, the starter code, and — for a
    run resumed on reload or another device — the code as last recorded."""
    store = get_store(uid)
    s = _editor_session(store, session_id)
    p = await _hydrate_editor(store, s["slug"], lc)
    lang = _editor_lang(p, s.get("lang"))
    if s.get("lang") and s["lang"] != lang:   # started before the snippets said otherwise
        store.update_session(s["id"], {"lang": lang})
        s = {**s, "lang": lang}
    starters = _problem_langs(p)
    optimizing = None
    if s.get("kind") == "optimize":
        # An optimize run starts from — and resets to — the code that was accepted, in the language it was written in.
        prior = store.get_attempt(s.get("optimizes")) or {}
        if prior.get("code") and (not prior.get("lang") or leetcode.lang_slug(prior["lang"]) == lang):
            starters[lang] = prior["code"]
        optimizing = {k: prior.get(k) for k in ("runtime_percentile", "memory_percentile")}
    starter = starters.get(lang) or p.get("starter_code")
    available = bool(p.get("question_id") and starter)
    doc = store.get_recording(s["id"])
    if available and not (doc or {}).get("events"):   # a clip of speech may have made the doc first
        doc = _append_recording(store, s, server_events=[{"t": 0, "k": "c", "code": starter}])
    return _editor_state(s, p, starter, available, doc, lc, optimizing, starters)


def _editor_state(s, p, starter, available, doc, lc, optimizing=None, starters=None):
    """What the editor opens with, from data the caller already holds."""
    code = starter
    if doc:
        code = doc.get("code") or starter
    local = p.get("local_judge_status")
    return {"available": available,
            "can_judge": concurrency.is_custom(p) or (local["status"] == "ready" if local else leetcode.has_auth(lc)),
            "custom": concurrency.is_custom(p), "local_judge": local,
            "content_html": p.get("content_html"), "starter_code": starter,
            "example_testcases": p.get("example_testcases") or [],
            "code": code, "seq": (doc or {}).get("seq", 0), "now_ms": _run_ms(s),
            "last_input": (doc or {}).get("last_input"),
            "planned_edge_cases": plans.planned_edge_cases(s)[:3],
            "interview": bool(s.get("interview")), "runs_left": _runs_left(s, doc),
            "edges_checked": (doc or {}).get("edges_checked") or [],
            "optimizing": optimizing, **_editor_lang_fields(p, s.get("lang"), starters),
            "truncated": bool((doc or {}).get("truncated"))}


def _editor_lang_fields(p, wanted=None, starters=None):
    """The language the editor opens in, the ones it can switch to, and each one's starter code."""
    starters = starters if starters is not None else _problem_langs(p)
    return {"lang": _editor_lang(p, wanted), "sql_schema": p.get("sql_schema"), "starters": starters,
            "langs": [{"slug": k, "name": name} for k, name in leetcode.LANG_NAMES.items() if k in starters]}


@app.post("/api/editor/lang")
async def api_editor_lang(body: EditorLang, uid: str = Depends(auth.require_user),
                          lc=Depends(auth.leetcode_auth)):
    """Switch a run to another language. Later Runs and Submits are judged in it, and a new run opens in it
    too: a database dialect is remembered apart from the programming language, each for its own kind of problem."""
    store = get_store(uid)
    s = _editor_session(store, body.session_id)
    p = await _hydrate_editor(store, s["slug"], lc)
    if body.lang not in _problem_langs(p):
        raise HTTPException(422, "This problem has no starter code in that language.")
    store.update_session(s["id"], {"lang": body.lang})
    store.update_settings({"editor_sql_lang" if body.lang in leetcode.SQL_LANGS else "editor_lang": body.lang})
    return {"ok": True, "lang": body.lang}


@app.post("/api/editor/optimize")
@timed_start('optimize')
def api_editor_optimize(body: EditorOptimize, uid: str = Depends(auth.require_user)):
    """Keep working on a solve that's Accepted but not yet rated: a new editor run
    from its accepted code, whose next Accepted replaces it rather than logging a
    second solve (see poller.record_editor_improvement)."""
    store = get_store(uid)
    a = store.get_attempt(body.attempt_id)
    if not a or a.get("kind") in ("recall", "sprint") or not a.get("code"):
        raise HTTPException(404, "no solve with code to optimize")
    if a.get("confidence") is not None:
        raise HTTPException(409, "This solve is already rated — start a fresh run instead.")
    prob = store.get_problem(a["slug"]) or {}
    store.cancel_active_sessions()
    doc = {"slug": a["slug"], "started_at": int(time.time()), "status": "active",
           "kind": "optimize", "optimizes": a["id"], "attempt_id": None, "hint_level": 0,
           "paused_at": None, "paused_sec": 0, "surface": "editor", "interview": False,
           # The language it was accepted in, so the code and the judge agree.
           "lang": _editor_lang(prob, leetcode.lang_slug(a.get("lang")) or a.get("lang")),
           # The solve's clock runs on from where it stopped, not from zero.
           "elapsed_base_sec": a.get("time_taken_sec"), "plan_time_sec": plans.plan_sec(a)}
    sid = store.add_session(doc)
    return {"active": _active_payload(prob, {**doc, "id": sid}, store.get_settings())}


@app.post("/api/editor/log")
def api_editor_log(body: EditorLog, uid: str = Depends(auth.require_user)):
    store = get_store(uid)
    s = _editor_session(store, body.session_id)
    doc = _append_recording(store, s, body.events, body.seq)
    return {"ok": True, "seq": doc.get("seq", 0), "truncated": bool(doc.get("truncated"))}


@app.post("/api/editor/speech")
async def api_editor_speech(body: EditorSpeech, uid: str = Depends(auth.require_user)):
    """One spoken clip from background voice capture (web/src/lib/listen.ts): transcribed
    and kept as text on the run's recording, never the audio. Never returns the text."""
    store = get_store(uid)
    if not llm.enabled(store.get_settings()):
        raise HTTPException(503, "Voice capture needs the coach.")
    s = _editor_session(store, body.session_id)
    if body.t < recording.SPEECH_MIN_T:
        raise HTTPException(422, "Clip time out of range.")
    text = await asyncio.to_thread(llm.transcribe, body.audio, "wav")
    with _recording_lock(store.uid):
        doc = store.get_recording(s["id"]) or _blank_recording(s)
        if text:
            doc["speech"], cut = recording.merge_speech(
                doc.get("speech"), [{"t": body.t, "dur": body.dur, "text": text, "stt": model_areas.model_for("stt")}])
            if cut:
                doc["speech_truncated"] = True
        else:
            doc["speech_failed_ms"] = doc.get("speech_failed_ms", 0) + body.dur
        store.save_recording(s["id"], doc)
    return {"ok": bool(text)}


def _runs_left(s, doc):
    """Runs an interview-mode run has left; None when Runs aren't capped."""
    if not s.get("interview"):
        return None
    return max(0, config.INTERVIEW_RUN_LIMIT - (doc or {}).get("runs", 0))


async def _judge_or_error(call):
    try:
        return await call, None
    except leetcode.JudgeError as e:
        return None, str(e)
    except Exception:
        return None, "LeetCode didn't answer — try again, or open the problem on LeetCode."


async def _editor_judging(store, body, lc):
    s = _editor_session(store, body.session_id)
    p = await _hydrate_editor(store, s["slug"], lc)
    if not p.get("question_id"):
        raise HTTPException(409, "This problem can't be judged here yet — open it on LeetCode.")
    # Whatever the page hadn't sent yet goes in first: it's what led to this code.
    _append_recording(store, s, body.events, body.seq)
    return s, p


@app.post("/api/editor/run")
async def api_editor_run(body: EditorJudge, uid: str = Depends(auth.require_user),
                         lc=Depends(auth.leetcode_auth)):
    store = get_store(uid)
    s, p = await _editor_judging(store, body, lc)
    if _runs_left(s, store.get_recording(s["id"])) == 0:
        return {"ok": False, "runs_left": 0,
                "error": "Interview mode: no Runs left — trace it by hand, then submit."}
    if concurrency.is_custom(p):
        result = await concurrency.editor_run(store, p, body.code)
        doc = _append_recording(store, s, server_events=[{
            "t": body.t, "k": "run", "code": body.code, "input": "visible tests",
            "result": recording.compact_run(result)}])
        return {"ok": True, "result": result, "truncated": bool(doc.get("truncated")),
                "runs_left": _runs_left(s, doc), "data_input": ""}
    if p.get("local_judge"):
        out = await premium.editor_run(store, uid, p, body.code, body.data_input)
        if not out["ok"]:
            return out
        doc = _append_recording(store, s, server_events=[{
            "t": body.t, "k": "run", "code": body.code, "input": leetcode.clean_input(out["data_input"])[:2000],
            "result": recording.compact_run(out["result"])}])
        return {**out, "truncated": bool(doc.get("truncated")), "runs_left": _runs_left(s, doc)}
    # A blank test box runs the examples rather than nothing (0/0 "All cases match").
    data_input = (body.data_input if leetcode.clean_input(body.data_input)
                  else "\n".join(p.get("example_testcases") or []))
    if not leetcode.clean_input(data_input):
        return {"ok": False, "error": "The test input is empty. Add a case in Tests first."}
    result, err = await _judge_or_error(leetcode.run_code(
        s["slug"], p["question_id"], body.code, data_input, lc, _editor_lang(p, s.get("lang"))))
    if err:
        return {"ok": False, "error": err}
    doc = _append_recording(store, s, server_events=[{
        "t": body.t, "k": "run", "code": body.code,
        "input": leetcode.clean_input(data_input)[:2000],
        "result": recording.compact_run(result)}])
    return {"ok": True, "result": result, "truncated": bool(doc.get("truncated")),
            "runs_left": _runs_left(s, doc), "data_input": data_input}


@app.post("/api/editor/submit")
async def api_editor_submit(body: EditorJudge, uid: str = Depends(auth.require_user),
                            lc=Depends(auth.leetcode_auth)):
    """Submit for judging. An Accepted is logged on the spot — no waiting for the
    feed — and comes back with the pending list so the rating modal opens at once."""
    store = get_store(uid)
    s, p = await _editor_judging(store, body, lc)
    measured = None
    if concurrency.is_custom(p):
        result, measured = await concurrency.editor_submit(store, p, body.code)
        err = None
    elif p.get("local_judge"):
        result, err = await premium.editor_submit(store, uid, p, body.code)
    else:
        result, err = await _judge_or_error(leetcode.submit_code(
            s["slug"], p["question_id"], body.code, lc, _editor_lang(p, s.get("lang"))))
    if err:
        return {"ok": False, "error": err}
    doc = _append_recording(store, s, server_events=[{
        "t": body.t, "k": "sub", "code": body.code, "submission_id": result["submission_id"],
        "result": recording.compact_submit(result)}])
    out = {"ok": True, "result": result, "attempt_id": None,
           "truncated": bool(doc.get("truncated"))}
    if result["accepted"]:
        record = (poller.record_editor_improvement if s.get("kind") == "optimize"
                  else poller.record_editor_solve)
        async with _poll_lock(uid):
            out["attempt_id"] = await record(
                store, s, result, body.code, recording.parse(doc["events"]))
        if measured is not None and out["attempt_id"]:
            store.update_attempt(out["attempt_id"], {"custom_measured": measured})
            concurrency.finished(uid, s["slug"])
        out["pending"] = _pending(store)
    return out


@app.get("/api/pending")
def api_pending(dismissed: bool = False, uid: str = Depends(auth.require_user)):
    return {"pending": _pending(get_store(uid), dismissed)}


# ---- attempts -------------------------------------------------------------------
def _similar_suggestion(store, slug):
    """First not-yet-in-library similar problem, for a struggled solve."""
    p = store.get_problem(slug) or {}
    for sim in p.get("similar_slugs", []) or []:
        sp = store.get_problem(sim)
        if not sp or not scheduler._in_library(sp):
            return {"slug": sim, "title": (sp or {}).get("title", sim)}
    return None


def _schedule_solve(store, attempt):
    """Move a rated solve's card: the self-assessment, blended with the LLM's /5
    solution grade once that has landed, held down by a plan that didn't hold.
    The rating never waits on the grade; when the grade arrives later the same
    day, grading calls this again and the redo replaces the first advance."""
    slug = attempt["slug"]
    current = store.get_review(slug)
    if current:
        current = {**current, "slug": slug}
    attempt = assessment.episode_attempt(attempt, store.attempts_for_slug(slug))
    store.update_attempt(attempt['id'], {'assistance_events': attempt['assistance_events']})
    plan_held = (plans.effective_held(attempt, store.get_enrichment(attempt["id"]))
                 if plans.has_plan(attempt) else None)
    new_state = scheduler.advance_review(
        current, attempt["confidence"], 'solution' if attempt.get('unsolved') else assessment.independence(attempt),
        solution_score=None,
        plan_cap=plans.quality_cap(plans.plan_status(attempt), plan_held))
    if concurrency.is_custom(store.get_problem(slug)) and not concurrency.wants_review_card(
            {**attempt, "independence": assessment.independence(attempt)}, current):
        return None   # a custom question that went well is practice, not a card
    _save_card(store, slug, new_state, attempt.get("id"))
    return new_state


def _save_card(store, slug, card, attempt_id):
    card["slug"] = slug
    card['evidence_dimension'] = 'implementation'
    card[scheduler.SOURCE_ATTEMPT_KEY] = attempt_id
    store.upsert_review(slug, card)


@app.post("/api/attempt/{attempt_id}/annotate")
def api_annotate(attempt_id: str, body: Annotate, bg: BackgroundTasks,
                 uid: str = Depends(auth.require_user)):
    if body.confidence not in (1, 2, 3):
        raise HTTPException(400, "confidence must be 1..3")
    if body.independence not in (None, "solo", "hints", "solution"):
        raise HTTPException(400, "bad independence")
    store = get_store(uid)
    attempt = store.get_attempt(attempt_id)
    if not attempt:
        raise HTTPException(404, "no such attempt")
    independence = body.independence or assessment.inferred_independence(attempt)
    fields = {
        "confidence": body.confidence, "independence": independence,
        "mistake_note": body.mistake_note, "approach": body.approach,
        "complexity_time": body.complexity_time, "complexity_space": body.complexity_space,
    }
    if body.demonstrated_skill_ids is not None:
        if not set(body.demonstrated_skill_ids) <= set(curriculum.SKILLS):
            raise HTTPException(400, 'Unknown technique')
        fields['demonstrated_skill_ids'] = body.demonstrated_skill_ids
    # Only meaningful for a run that started from a plan.
    # Only meaningful for a run that started from a plan, and only when said:
    # otherwise the plan grader infers it (plans.effective_held).
    if plans.has_plan(attempt) and body.plan_held:
        fields["plan_held"] = body.plan_held
    # LeetCode's feed reports when a solve was accepted, never when it was begun,
    # so a detected solve reaches here with no clock. The modal asks for one; a
    # measured time is never overwritten by a typed one.
    if body.time_taken_sec is not None and attempt.get("time_taken_sec") is None:
        fields["time_taken_sec"] = body.time_taken_sec
    store.update_attempt(attempt_id, fields)
    slug = attempt["slug"]
    new_state = _schedule_solve(store, {**attempt, **fields, "id": attempt_id})
    if llm.enabled(store.get_settings()):
        bg.add_task(_enrich_bg, uid, attempt_id)
    if attempt.get("kind") == "drill":
        bg.add_task(_replace_completed_drill_cache, uid, slug)
    suggestion = None
    if scheduler.quality(body.confidence, independence) < 3:
        suggestion = _similar_suggestion(store, slug)
    plan = None
    if plans.plan_status(attempt):
        plan = _plan_review(store, {**attempt, **fields}, store.get_enrichment(attempt_id))
    return {"ok": True, "review": new_state, "similar": suggestion, "plan": plan}


@app.post("/api/attempt/{attempt_id}/grade-solution")
async def api_grade_solution(attempt_id: str, uid: str = Depends(auth.require_user),
                             lc=Depends(auth.leetcode_auth)):
    """On-demand solution grading - used by the modal to grade a solve that wasn't
    auto-graded (stale) or to retry after a failure. Awaits the LLM synchronously
    like recall grading so the modal can render the result immediately. A solve
    logged without its code has it fetched first, with the caller's cookie."""
    store = get_store(uid)
    attempt = store.get_attempt(attempt_id)
    if not attempt:
        raise HTTPException(404, "no such attempt")
    result = await _grade_solution(store, attempt, lc)
    # Graded at Accepted, usually before the rating: only a rated solve's card moves.
    if result.get("grading_status") == "viewed" and attempt.get("confidence") is not None \
            and scheduler.regrade_applies(store.get_review(attempt["slug"]), attempt_id):
        result["review"] = _schedule_solve(store, store.get_attempt(attempt_id))
    return {"ok": True, **result}


@app.post("/api/attempt/{attempt_id}/grade-plan")
async def api_grade_plan(attempt_id: str, uid: str = Depends(auth.require_user)):
    """Grade a solve's pre-solve plan and return its scorecard. The post-solve
    modal asks for it as soon as the solve is Accepted, usually before the rating.
    The grade infers whether the plan held, which caps the card, so a solve
    already rated today is rescheduled with it."""
    store = get_store(uid)
    attempt = store.get_attempt(attempt_id)
    if not attempt:
        raise HTTPException(404, "no such attempt")
    if not plans.has_plan(attempt):
        raise HTTPException(400, "this solve has no plan to grade")
    enrichment, err = await enrich.grade_plan(store, attempt_id)
    _record_assessment(store, attempt_id, 'plan', (enrichment or {}).get('plan_grade'))
    attempt = store.get_attempt(attempt_id)
    if enrichment and attempt.get("confidence") is not None and scheduler.regrade_applies(
            store.get_review(attempt["slug"]), attempt_id):
        _schedule_solve(store, attempt)
    return {"ok": True, "llm": llm.enabled(store.get_settings()), "error": err,
            "plan": _plan_review(store, attempt, enrichment)}


@app.get("/api/attempt/{attempt_id}/timeline")
def api_attempt_timeline(attempt_id: str, uid: str = Depends(auth.require_user)):
    """Where an in-editor solve's time went, as a bar (recording.phases). No LLM;
    null for a solve with no recording."""
    store = get_store(uid)
    attempt = store.get_attempt(attempt_id)
    if not attempt:
        raise HTTPException(404, "no such attempt")
    rec = attempt.get("recording_id") and store.get_recording(attempt["recording_id"])
    events = recording.parse(rec.get("events")) if rec else []
    if not events:
        return {"timeline": None}
    rids = attempt.get("optimize_recording_ids") or []
    round_docs = [store.get_recording(rid) or {} for rid in rids]
    rounds = [recording.parse(d.get("events")) for d in round_docs]
    base = recording.phases(events, plans.plan_sec(attempt) * 1000, rec.get("speech") or ())
    return {"timeline": {**recording.with_optimize(base, rounds, [d.get("speech") or () for d in round_docs]),
                         "finished_on": attempt.get("finished_on"),
                         "truncated": bool(rec.get("truncated"))}}


@app.post("/api/attempt/{attempt_id}/debrief")
async def api_debrief(attempt_id: str, uid: str = Depends(auth.require_user)):
    """The tutor's debrief of an in-editor solve, asked for when the solve is Accepted so the post-solve modal can
    show it. Kept if already done for this prompt version. LocalRouter only: when it's offline `error` says so and the
    modal shows the timeline alone; the sweep writes it later."""
    store = get_store(uid)
    attempt = store.get_attempt(attempt_id)
    if not attempt:
        raise HTTPException(404, "no such attempt")
    enrichment, err = store.get_enrichment(attempt_id), None
    if (enrichment or {}).get("debrief_prompt_version", 0) < debrief.PROMPT_VERSION:
        enrichment, err = await enrich.write_debrief(store, attempt_id)
    enrichment = enrichment or {}
    return {"ok": True, "debrief": enrichment.get("debrief"), "model": enrichment.get("debrief_model"),
            "error": err or enrichment.get("debrief_error")}


def _plan_review(store, attempt, enrichment=None):
    prob = store.get_problem(attempt["slug"]) or {}
    return plans.plan_review(attempt, enrichment, prob.get("canonical_summary"), prob.get("difficulty"))


@app.post("/api/attempt/{attempt_id}/dismiss-annotation")
def api_dismiss_annotation(attempt_id: str, uid: str = Depends(auth.require_user)):
    store = get_store(uid)
    attempt = store.get_attempt(attempt_id)
    if not attempt:
        raise HTTPException(404, "no such attempt")
    if attempt.get("kind") == "recall" or attempt.get("source") == "recall":
        raise HTTPException(400, "recalls do not use solved annotations")
    store.update_attempt(attempt_id, {"annotation_dismissed_at": int(time.time())})
    return {"ok": True}
@app.post("/api/attempt/manual")
def api_manual(body: ManualAttempt, bg: BackgroundTasks, uid: str = Depends(auth.require_user)):
    store = get_store(uid)
    if not store.get_problem(body.slug):
        raise HTTPException(404, "unknown problem")
    aid = store.add_attempt({
        "slug": body.slug, "solved_at": int(time.time()),
        "time_taken_sec": body.time_taken_sec, "runtime_percentile": None,
        "memory_percentile": None, "lang": None, "wrong_before_ac": None,
        "submission_id": None, "code": None,
        "confidence": body.confidence, "independence": body.independence,
        "mistake_note": body.mistake_note, "approach": body.approach,
        "complexity_time": body.complexity_time, "complexity_space": body.complexity_space,
        "source": "manual", "kind": "adhoc",
    })
    current = store.get_review(body.slug)
    if current:
        current = {**current, "slug": body.slug}
    new_state = scheduler.advance_review(current, body.confidence, body.independence)
    _save_card(store, body.slug, new_state, aid)
    if llm.enabled(store.get_settings()):
        bg.add_task(_enrich_bg, uid, aid)
    return {"ok": True, "attempt_id": aid, "review": new_state}


@app.post("/api/attempt/{attempt_id}/override")
def api_override(attempt_id: str, body: OverrideTags, uid: str = Depends(auth.require_user)):
    store = get_store(uid)
    if not store.get_attempt(attempt_id):
        raise HTTPException(404, "no such attempt")
    e = enrich.set_override(store, attempt_id, {"tags": body.tags})
    return {"ok": True, "enrichment": e}


_DIFF_MAX_CHARS = 6000


def _previous_solve(store, a):
    """The last real solve of the same problem before this one, and how the code
    moved since — a re-solve read against the one before it, no LLM needed."""
    if a.get("kind") in ("recall", "sprint") or a.get("source") in ("recall", "sprint"):
        return None
    before = [x for x in store.attempts_for_slug(a["slug"])
              if x.get("id") != a.get("id")
              and (x.get("solved_at") or 0) < (a.get("solved_at") or 0)
              and x.get("kind") not in ("recall", "sprint")
              and x.get("source") not in ("recall", "sprint", "backfill")]
    if not before:
        return None
    prev = before[-1]
    diff = None
    if prev.get("code") and a.get("code") and prev["code"] != a["code"]:
        diff = recording.unified_diff(prev["code"], a["code"], context=2)
        if len(diff) > _DIFF_MAX_CHARS:
            diff = diff[:_DIFF_MAX_CHARS] + "\n…"
    return {"solved_at": prev.get("solved_at"), "time_taken_sec": prev.get("time_taken_sec"),
            "plan_time_sec": plans.plan_sec(prev),
            "wrong_before_ac": prev.get("wrong_before_ac"), "same_code": bool(
                prev.get("code") and prev.get("code") == a.get("code")),
            "diff": diff}


@app.get("/api/attempt/{attempt_id}")
def api_attempt(attempt_id: str, uid: str = Depends(auth.require_user)):
    store = get_store(uid)
    a = store.get_attempt(attempt_id)
    if not a:
        raise HTTPException(404, "no such attempt")
    prob = store.get_problem(a["slug"]) or {}
    enrichment = store.get_enrichment(attempt_id)
    skills = curriculum.classify(a['slug'], prob.get('leetcode_tags'), prob)['skill_ids']
    if a.get('solution_grade') and a.get('assessment_corrections'):
        a = {**a, 'solution_grade': {**a['solution_grade'], 'corrections': a['assessment_corrections']}}
    return {**a, 'available_skills': curriculum.skill_options(skills), "title": prob.get("title"), "difficulty": prob.get("difficulty"),
            "previous_solve": _previous_solve(store, a),
            "neetcode_category": prob.get("neetcode_category"), "url": prob.get("url"),
            "par_sec": config.SOLVE_PAR_SEC.get(prob.get("difficulty")),
            "enrichment": enrichment,
            "plan_reconciliation": insights.reconcile_plan(a, enrichment),
            "plan": plans.plan_review(a, enrichment, prob.get("canonical_summary"), prob.get("difficulty"))}


@app.get("/api/history")
def api_history(limit: int = 50, uid: str = Depends(auth.require_user)):
    store = get_store(uid)
    pm = _problem_map(store)
    em = _enrichment_map(store)
    rows = sorted(store.list_attempts(),
                  key=lambda a: (a.get("solved_at") or 0), reverse=True)[:limit]
    out = []
    for a in rows:
        p = pm.get(a["slug"], {})
        e = em.get(a.get("id"), {})
        common = {
            "id": a.get("id"), "slug": a["slug"], "solved_at": a.get("solved_at"),
            "kind": a.get("kind"), "source": a.get("source"),
            "title": p.get("title") or a.get("sprint_title") or a["slug"],
            "difficulty": p.get("difficulty"), "neetcode_category": p.get("neetcode_category") or a.get("sprint_category"),
            "actual_category": p.get("neetcode_category") or a.get("sprint_category"), "url": p.get("url"),
        }
        if a.get("kind") == "sprint":
            out.append({
                **common,
                "round_id": a.get("round_id"),
                "predicted_category": a.get("predicted_category"),
                "approach": a.get("approach") or a.get("predicted_approach"),
                "predicted_approach": a.get("predicted_approach") or a.get("approach"),
                "prediction_verdict": e.get("prediction_verdict"),
                "prediction_note": e.get("prediction_note"),
            })
            continue
        out.append({
            **common,
            "time_taken_sec": a.get("time_taken_sec"), "plan_time_sec": plans.plan_sec(a),
            "runtime_percentile": a.get("runtime_percentile"), "lang": a.get("lang"),
            "confidence": a.get("confidence"), "independence": a.get("independence"),
            "mistake_note": a.get("mistake_note"), "has_code": bool(a.get("code")),
            "mistake_tags": _effective_tags(e),
            "pattern_used": e.get("pattern_used"),
            "predicted_category": a.get("predicted_category"),
            "prediction_verdict": e.get("prediction_verdict"),
            "prediction_note": e.get("prediction_note"),
        })
    return out


# ---- pattern sprint -------------------------------------------------------------
# Rounds are composed in sprint.py from the library, the whole LeetCode catalogue (sprint_catalog.py) and, when asked
# for, AI-written questions (sprint_gen.py). Answers are patterns (sprint_patterns.py); each attempt also records the
# pattern's home NeetCode category, which insights and the scheduler read. The verdict is decided at submit without a
# model; a model, when
# configured, only comments on the one-line reason when the round is graded. Nothing here waits on a model.
SPRINT_GRADING_PROMPT = "sprint_prediction_grading"
SPRINT_GRADING_PROMPT_VERSION = 4


def _sprint_answers(problems, attempts, enrichments):
    cat_of = {p["slug"]: p.get("neetcode_category") for p in problems}
    enr = {e.get("attempt_id"): e for e in enrichments}
    return [{"key": a.get("sprint_key") or a["slug"], "pattern": a.get("sprint_pattern"),
             "category": a.get("sprint_category") or cat_of.get(a["slug"]),
             "verdict": a.get("sprint_verdict") or enr.get(a.get("id"), {}).get("prediction_verdict"),
             "at": a.get("solved_at") or 0}
            for a in attempts if _is_sprint_attempt(a) and a.get("slug")]


def _sprint_pool(store, problems, attempts, reviews, enrichments, settings):
    """Every real rep: the library (with the scheduler's weakness score), then the catalogue's problems it lacks."""
    scored = {r["slug"]: r.get("score") or 0 for r in scheduler.build_sprint_round(
        problems, attempts, reviews, {**settings, "sprint_round_size": 100_000, "sprint_cooldown_days": 0},
        enrichments=enrichments)}
    pool = {}
    for p in problems:
        cat = p.get("neetcode_category")
        if not scheduler._dsa_library(p) or p.get("difficulty") not in sprint.DIFFICULTIES:
            continue
        item = sprint.with_pattern({
            "key": p["slug"], "slug": p["slug"], "title": p.get("title", p["slug"]), "difficulty": p["difficulty"],
            "tags": p.get("leetcode_tags") or [], "source": "library", "score": scored.get(p["slug"], 0),
            "url": p.get("url"), "frontend_id": p.get("frontend_id"),
        }, cat if cat in sprint.CATEGORIES else None)
        if item["pattern"]:
            pool[p["slug"]] = item
    for e in sprint_catalog.entries(store):
        pool.setdefault(e["slug"], {**e, "url": f"https://leetcode.com/problems/{e['slug']}/"})
    return list(pool.values())


def _sprint_ai_item(q):
    pattern = sprint.pattern_of(q)
    accepted = q.get("accepted") if q.get("pattern") else None   # older records list categories
    return {"key": q["key"], "slug": q["key"], "title": q["title"], "difficulty": q["difficulty"],
            "pattern": pattern, "category": sprint_patterns.home(pattern), "accepted": accepted or [pattern],
            "tags": q.get("tags") or [],
            "source": "ai", "created_at": q.get("created_at"), "seen_at": q.get("seen_at"),
            "content_html": q["statement_html"], "signal": q.get("signal"), "approach": q.get("approach"),
            "complexity": q.get("complexity")}


def _sprint_round_item(rep):
    keep = ("key", "slug", "title", "difficulty", "pattern", "category", "accepted", "tags", "source", "url", "reason",
            "returning", "signal", "approach", "complexity")
    item = {k: rep.get(k) for k in keep if rep.get(k) is not None}
    if rep.get("source") == "ai":
        item["content_html"] = rep.get("content_html")
    item["display_title"] = sprint.masked_title(item.get("title"))
    return item


def _sprint_catalog_titles(pool):
    out = {}
    for e in pool:
        out.setdefault(e["pattern"], []).append(e["title"])
    return out


def _sprint_kick_ai(uid, store, p, pool=None):
    if not p["ai"] or not sprint_gen.available():
        return []
    if pool is None:
        pool = sprint_catalog.entries(store)
    return sprint_gen.kick(uid, store, sprint.chosen_patterns(p), p["difficulties"], _sprint_catalog_titles(pool))


def _close_active_sprint_rounds(store, now):
    for round_doc in store.list_sprint_rounds():
        if round_doc.get("status") != "active":
            continue
        finished = (round_doc.get("current_index") or 0) >= len(round_doc.get("items") or [])
        store.update_sprint_round(round_doc["id"], {
            "status": "finished" if finished else "abandoned",
            "finished_at": now,
        })


def _sprint_item_index(round_doc, key):
    return next((i for i, it in enumerate((round_doc or {}).get("items") or [])
                 if (it.get("key") or it.get("slug")) == key), None)


def _update_sprint_round_progress(store, round_id, key, attempt_id):
    if not round_id or not attempt_id:
        return
    round_doc = store.get_sprint_round(round_id)
    if not round_doc:
        return
    items = round_doc.get("items") or []
    i = _sprint_item_index(round_doc, key)
    next_index = max(round_doc.get("current_index") or 0, (i + 1) if i is not None else 0)
    attempt_ids = list(round_doc.get("attempt_ids") or [])
    if attempt_id not in attempt_ids:
        attempt_ids.append(attempt_id)
    fields = {"current_index": next_index, "attempt_ids": attempt_ids}
    if round_doc.get("status") == "active" and items and next_index >= len(items):
        fields.update({"status": "finished", "finished_at": int(time.time())})
    store.update_sprint_round(round_id, fields)


def _sprint_reps_out(store, items):
    """The round's reps for the client: library statements when stored, AI statements always; the rest are fetched
    one at a time from /api/sprint/statement."""
    out = []
    for item in items:
        rep = {**item, "kind": "sprint"}
        if item.get("source") != "ai" and not rep.get("content_html"):
            p = store.get_problem(item["slug"]) or {}
            if p.get("content_html"):
                rep["content_html"] = p["content_html"]
        out.append(rep)
    return out


@app.get("/api/sprint/setup")
async def api_sprint_setup(uid: str = Depends(auth.require_user), lc=Depends(auth.leetcode_auth)):
    """What the pre-round screen shows: saved preferences, each pattern's pool and recent accuracy, the catalogue's
    state and each pattern's AI questions. Opening it starts a catalogue sync when the catalogue is missing or old.
    Async, like the other endpoints that start background work: the kick needs the running loop."""
    store = get_store(uid)
    sprint_catalog.kick(uid, store, lc)
    problems, attempts, reviews, enrichments, settings = _gather(
        store.list_problems, store.list_attempts, lambda: _reviews(store), store.list_enrichments, store.get_settings)
    p = sprint.prefs(settings.get("sprint_prefs"))
    pool = _sprint_pool(store, problems, attempts, reviews, enrichments, settings)
    stats = sprint.pattern_stats(_sprint_answers(problems, attempts, enrichments), time.time())
    counts = {}
    for e in pool:
        row = counts.setdefault(e["pattern"], {d: 0 for d in sprint.DIFFICULTIES})
        row[e["difficulty"]] += 1
    _sprint_kick_ai(uid, store, p, pool)
    return {
        "prefs": p, "sizes": list(sprint.SIZES), "seconds": list(sprint.SECONDS), "difficulties": list(sprint.DIFFICULTIES),
        "groups": sprint_patterns.GROUPS,
        "patterns": [{**pat, "pool": counts.get(pat["id"], {d: 0 for d in sprint.DIFFICULTIES}),
                      "answered": (stats.get(pat["id"]) or {}).get("answered", 0),
                      "correct": (stats.get(pat["id"]) or {}).get("correct", 0)}
                     for pat in sprint_patterns.PATTERNS],
        "catalog": sprint_catalog.status(uid, store),
        "ai": {"available": sprint_gen.available(), "block_size": sprint.BLOCK_SIZE, "patterns": sprint_gen.status(uid, store)},
        "llm_enabled": llm.enabled(settings),
    }


@app.post("/api/sprint/prepare")
async def api_sprint_prepare(body: SprintPrepare, uid: str = Depends(auth.require_user)):
    """Saves the pre-round choices and, with AI questions on, starts a block for each chosen pattern without one."""
    store = get_store(uid)
    p = sprint.prefs(body.prefs)
    store.update_settings({"sprint_prefs": p})
    started = _sprint_kick_ai(uid, store, p)
    return {"prefs": p, "started": started, "ai": {"available": sprint_gen.available(), "patterns": sprint_gen.status(uid, store)}}


@app.post("/api/sprint/catalog/sync")
async def api_sprint_catalog_sync(uid: str = Depends(auth.require_user), lc=Depends(auth.leetcode_auth)):
    store = get_store(uid)
    sprint_catalog.kick(uid, store, lc, force=True)
    return sprint_catalog.status(uid, store)


@app.post("/api/sprint/start")
@timed_start('sprint')
async def api_sprint_start(bg: BackgroundTasks,
                           body: SprintStart = Body(default_factory=SprintStart),
                           uid: str = Depends(auth.require_user),
                           lc=Depends(auth.leetcode_auth)):
    store = get_store(uid)
    current = next((a for a in timed_activities(store) if a["kind"] == "sprint"), None)
    active = store.get_sprint_round(current["id"]) if current else None
    if active:
        results = [store.get_attempt(aid) for aid in active.get("attempt_ids", [])]
        return {"round_id": active["id"], "started_at": active["started_at"],
                "reps": _sprint_reps_out(store, [sprint.with_pattern(i, i.get("category")) for i in active.get("items", [])]),
                "current_index": active.get("current_index", 0), "results": [a for a in results if a],
                "prefs": sprint.prefs(active.get("prefs")), "llm_enabled": llm.enabled(store.get_settings())}
    problems, attempts, reviews, enrichments, settings = _gather(
        store.list_problems, store.list_attempts, lambda: _reviews(store), store.list_enrichments, store.get_settings)
    raw = dict(body.prefs or settings.get("sprint_prefs") or {})
    if body.limit is not None:
        if body.limit <= 0:
            raise HTTPException(400, "limit must be positive")
    p = sprint.prefs(raw)
    size = body.limit or p["size"]
    pool = [e for e in _sprint_pool(store, problems, attempts, reviews, enrichments, settings)
            if e["slug"] not in set(body.exclude_slugs)]
    ai_pool = [_sprint_ai_item(q) for q in sprint_gen.questions(store)]
    answers = _sprint_answers(problems, attempts, enrichments)
    if body.only_keys:
        by_key = {e["key"]: e for e in pool + ai_pool}
        reps = [{**by_key[k], "returning": True, "reason": "A second go at a miss from your last round."}
                for k in dict.fromkeys(body.only_keys) if k in by_key]
    else:
        reps = sprint.compose(pool, answers, {**p, "size": size}, time.time(), random.Random(), ai_pool)
    if body.prefs is not None:
        store.update_settings({"sprint_prefs": p})
    items = [_sprint_round_item(rep) for rep in reps]
    if items and items[0].get("source") != "ai":   # the first statement is ready when the round opens
        await sprint_catalog.statement(store, items[0]["slug"], lc)
    now = int(time.time())
    _close_active_sprint_rounds(store, now)
    round_id = store.add_sprint_round({
        "started_at": now, "finished_at": None if items else now, "status": "active" if items else "finished",
        "rep_seconds": p["seconds"], "prefs": p, "items": items, "current_index": 0, "attempt_ids": [],
    })
    _sprint_kick_ai(uid, store, p, pool)
    return {"round_id": round_id, "started_at": now, "reps": _sprint_reps_out(store, items), "prefs": p,
            "llm_enabled": llm.enabled(settings)}


@app.get("/api/sprint/statement")
async def api_sprint_statement(slug: str, uid: str = Depends(auth.require_user), lc=Depends(auth.leetcode_auth)):
    html = await sprint_catalog.statement(get_store(uid), slug, lc)
    if not html:
        raise HTTPException(404, "statement unavailable")
    return {"slug": slug, "content_html": html}


@app.post("/api/sprint/seen")
async def api_sprint_seen(body: SprintSeen, uid: str = Depends(auth.require_user), lc=Depends(auth.leetcode_auth)):
    """A rep was put on screen. For an AI question this opens its block, which starts writing the next one. For a
    real problem without a signal, it starts writing this rep's and the next one's, so the answer screen has them."""
    store = get_store(uid)
    round_doc = store.get_sprint_round(body.round_id)
    items = (round_doc or {}).get("items") or []
    if not 0 <= body.index < len(items):
        raise HTTPException(404, "no such rep")
    item = items[body.index]
    for upcoming in items[body.index:body.index + 2]:
        sprint_signals.kick(uid, store, sprint.with_pattern(upcoming, upcoming.get("category")), lc)
    started = []
    if item.get("source") == "ai":
        pattern = sprint_gen.mark_seen(store, item["key"])
        if pattern:
            p = sprint.prefs({**(round_doc.get("prefs") or {}), "ai": True})
            started = sprint_gen.kick(uid, store, [pattern], p["difficulties"], _sprint_catalog_titles(sprint_catalog.entries(store)))
    return {"ok": True, "started": started}


@app.post("/api/sprint/ai/discard")
def api_sprint_ai_discard(body: SprintDiscard, uid: str = Depends(auth.require_user)):
    """A poor AI question leaves the pool, and its reason steers the next ones for that pattern away from it."""
    if not sprint_gen.discard(get_store(uid), body.key, body.reason):
        raise HTTPException(404, "no such question")
    return {"ok": True}


@app.get("/api/sprint/active")
def api_sprint_active(uid: str = Depends(auth.require_user)):
    active = get_store(uid).latest_active_sprint_round()
    return {"active": active}


@app.post("/api/sprint/{round_id}/abandon")
def api_sprint_abandon(round_id: str, uid: str = Depends(auth.require_user)):
    store = get_store(uid)
    round_doc = store.get_sprint_round(round_id)
    if not round_doc:
        raise HTTPException(404, "no such sprint round")
    if round_doc.get("status") == "active":
        store.update_sprint_round(round_id, {
            "status": "abandoned",
            "finished_at": int(time.time()),
        })
        round_doc = store.get_sprint_round(round_id)
    return {"round": round_doc}


def _sprint_rep_for(store, round_id, key):
    """The rep being answered, with its pattern: the round's item, else (an older client, a round from before v2) the
    library problem. Items from rounds started before patterns get theirs worked out now."""
    round_doc = store.get_sprint_round(round_id)
    i = _sprint_item_index(round_doc, key)
    if i is not None:
        item = round_doc["items"][i]
        return sprint.with_pattern(item, item.get("category"))
    p = store.get_problem(key)
    if not p:
        return None
    return sprint.with_pattern({"key": key, "slug": key, "title": p.get("title", key), "difficulty": p.get("difficulty"),
                                "tags": p.get("leetcode_tags") or [], "source": "library", "url": p.get("url")},
                               p.get("neetcode_category"))


def _sprint_feedback(uid, store, rep):
    """What the answer screen shows beyond the verdict: the signal (sprint_signals.py), `signal_pending` while a model
    is still writing one, then how it is solved (the approach, or a library problem's key ideas) and the tags."""
    signal = sprint_signals.lookup(store, rep)
    out = {"signal": signal, "signal_pending": not signal and sprint_signals.pending(uid, rep["slug"]),
           "approach": rep.get("approach"), "complexity": rep.get("complexity"),
           "key_ideas": [], "tags": rep.get("tags") or [], "url": rep.get("url"), "title": rep.get("title")}
    if rep.get("source") != "ai":
        out["key_ideas"] = _canonical_key_ideas(store.get_problem(rep["slug"]))
    return out


@app.get("/api/sprint/signal")
async def api_sprint_signal(round_id: str, key: str, uid: str = Depends(auth.require_user)):
    """A rep's signal, waiting for one still being written (up to a minute). `signal` is null when there is none."""
    store = get_store(uid)
    rep = _sprint_rep_for(store, round_id, key)
    if not rep or not rep.get("pattern"):
        raise HTTPException(404, "unknown problem")
    return {"key": key, "signal": await sprint_signals.wait(uid, store, rep)}


@app.post("/api/sprint/submit")
async def api_sprint_submit(body: SprintSubmit, uid: str = Depends(auth.require_user)):
    verdicts = {"correct", "partial", "wrong", "unknown"}
    if body.self_verdict is not None and body.self_verdict not in verdicts:
        raise HTTPException(400, "self_verdict must be correct, partial, wrong, or unknown")
    why = _one_line(body.why)
    predicted = None if body.skipped else sprint_patterns.resolve(body.predicted_pattern or body.predicted_category.strip())
    if not body.skipped and not predicted:
        raise HTTPException(400, "predicted_pattern is required: one of the sprint patterns")
    store = get_store(uid)
    rep = _sprint_rep_for(store, body.round_id, body.slug)
    if not rep or not rep.get("pattern"):
        raise HTTPException(404, "unknown problem")
    accepted = rep.get("accepted") or [rep["pattern"]]
    verdict = "skipped" if body.skipped else sprint.verdict(predicted, accepted)
    llm_on = llm.enabled(store.get_settings()) and not body.skipped
    aid = _add_sprint_attempt(store, body, why, rep, verdict, predicted)
    store.upsert_enrichment(aid, {
        "slug": rep["slug"],
        "prediction_verdict": verdict,
        "prediction_note": None,
        "prompt": SPRINT_GRADING_PROMPT,
        "prompt_version": SPRINT_GRADING_PROMPT_VERSION,
        "created_at": int(time.time()),
        "status": "pending" if (why and llm_on) else "ok",
    })
    _update_sprint_round_progress(store, body.round_id, rep.get("key") or rep["slug"], aid)
    return {
        "ok": True, "attempt_id": aid, "round_id": body.round_id, "slug": rep["slug"], "key": rep.get("key") or rep["slug"],
        "pattern": rep["pattern"], "actual_category": sprint_patterns.label(rep["pattern"]), "accepted": accepted,
        "predicted_pattern": predicted, "verdict": verdict, "note": None,
        "grading_status": "pending" if (why and llm_on) else "ok", "grading_error": None, "fallback": None,
        **_sprint_feedback(uid, store, rep),
    }


async def _grade_sprint_why(rep, attempt, settings):
    """The model's comment on the one-line reason, given the category verdict already decided."""
    ideas = rep.get("key_ideas") or []
    canonical = rep.get("signal") or (", ".join(ideas) if ideas else None)
    pattern = sprint_patterns.label(rep.get("pattern"))
    return await llm.extract_or_error("grade_prediction", {
        "title": rep.get("title"), "category": pattern, "canonical": canonical,
        "predicted_category": attempt.get("predicted_category"),
        "predicted_approach": attempt.get("predicted_approach") or attempt.get("approach"),
        "pattern_used": pattern,
    }, settings=settings)


@app.post("/api/sprint/grade")
async def api_sprint_grade(body: SprintGrade, uid: str = Depends(auth.require_user)):
    """Closes the round and returns every answer. With a model configured, reasons not yet commented on get a note
    (and the model's view of the reason as `why_verdict`); the category verdict never changes."""
    store = get_store(uid)
    round_doc = store.get_sprint_round(body.round_id)
    attempt_ids = (round_doc or {}).get("attempt_ids") or []
    if not round_doc:
        attempt_ids = [a["id"] for a in store.list_attempts()
                       if a.get("kind") == "sprint" and a.get("round_id") == body.round_id]
        if not attempt_ids:
            raise HTTPException(404, "no such sprint round")
    settings = store.get_settings()
    selected = llm.current_model(settings) if llm.enabled(settings) else None
    results = []
    for aid in attempt_ids:
        attempt = store.get_attempt(aid)
        if not attempt or attempt.get("kind") != "sprint":
            continue
        key = attempt.get("sprint_key") or attempt["slug"]
        rep = _sprint_rep_for(store, body.round_id, key)
        if not rep:
            continue
        rep = {**rep, "signal": sprint_signals.lookup(store, rep),
               "key_ideas": _canonical_key_ideas(store.get_problem(rep["slug"])) if rep.get("source") != "ai" else []}
        enrichment = store.get_enrichment(aid) or {}
        predicted = attempt.get("sprint_predicted_pattern") or sprint_patterns.resolve(attempt.get("predicted_category"))
        verdict = attempt.get("sprint_verdict") or enrichment.get("prediction_verdict") \
            or sprint.verdict(predicted, rep.get("accepted") or [rep.get("pattern")])
        if enrichment.get("status") == "pending" and selected:
            graded, grading_error = await _grade_sprint_why(rep, attempt, settings)
            enrichment = {**enrichment, "slug": rep["slug"], "provider": selected["provider"], "model": selected["model"],
                          "prompt": SPRINT_GRADING_PROMPT, "prompt_version": SPRINT_GRADING_PROMPT_VERSION,
                          "prediction_verdict": verdict, "created_at": int(time.time())}
            if graded:
                enrichment.update({"why_verdict": graded.get("verdict"), "prediction_note": graded.get("note"), "status": "ok"})
            else:
                enrichment.update({"prediction_note": None, "status": "failed", "grading_error": grading_error})
            store.upsert_enrichment(aid, enrichment)
            _record_assessment(store, aid, 'sprint', {'analysis': enrichment.get('prediction_note')})
        results.append({
            "attempt_id": aid, "round_id": body.round_id, "slug": rep["slug"], "key": key, "title": rep.get("title"),
            "source": rep.get("source"), "pattern": rep.get("pattern"),
            "actual_category": sprint_patterns.label(rep.get("pattern")), "accepted": rep.get("accepted"),
            "predicted_pattern": predicted, "predicted_category": attempt.get("predicted_category"),
            "why": attempt.get("predicted_approach") or attempt.get("approach"),
            "time_taken_sec": attempt.get("time_taken_sec"), "verdict": verdict,
            "why_verdict": enrichment.get("why_verdict"), "note": enrichment.get("prediction_note"),
            "grading_status": enrichment.get("status"), "grading_error": enrichment.get("grading_error"),
        })
    if round_doc:
        store.update_sprint_round(body.round_id, {
            "status": "finished",
            "finished_at": int(time.time()),
            "current_index": len(round_doc.get("items") or []),
        })
    return {"ok": True, "round_id": body.round_id, "results": results}


def _add_sprint_attempt(store, body: SprintSubmit, why: str, rep, verdict, predicted):
    now = int(time.time())
    taken = body.time_taken_sec if body.time_taken_sec is not None and 0 <= body.time_taken_sec <= 3600 else None
    return store.add_attempt({
        "slug": rep["slug"], "solved_at": now,
        "time_taken_sec": taken, "runtime_percentile": None,
        "memory_percentile": None, "lang": None, "wrong_before_ac": None,
        "submission_id": None, "code": None,
        "confidence": None, "independence": None, "mistake_note": None,
        "approach": why, "predicted_approach": why,
        "complexity_time": None, "complexity_space": None,
        "source": "sprint", "kind": "sprint",
        "round_id": body.round_id,
        "predicted_category": sprint_patterns.label(predicted) if predicted else "",
        "sprint_key": rep.get("key") or rep["slug"], "sprint_category": rep.get("category"),
        "sprint_pattern": rep.get("pattern"), "sprint_predicted_pattern": predicted,
        "sprint_title": rep.get("title"), "sprint_source": rep.get("source"), "sprint_verdict": verdict,
    })


def _record_assessment(store, attempt_id, kind, opinion=None):
    attempt = store.get_attempt(attempt_id) or {}
    problem = store.get_problem(attempt.get('slug')) or {}
    assessments = dict(attempt.get('assessments') or {})
    current = assessments.get(kind)
    history = list(attempt.get('assessment_history') or [])
    if current:
        history.append({'kind': kind, 'assessment': current, 'replaced_at': int(time.time())})
    assessments[kind] = assessment.normalize(attempt, problem, opinion)
    store.update_attempt(attempt_id, {'assessments': assessments, 'assessment_history': history})


def _save_approach_card(store, slug, card, attempt_id):
    """A late model response may revise its observation, never a newer card."""
    current = store.get_approach_review(slug)
    source = store.get_attempt(current.get('source_attempt')) if current else None
    attempt = store.get_attempt(attempt_id) or {}
    if source and (source.get('solved_at') or 0) > (attempt.get('solved_at') or 0):
        return current
    card.update(slug=slug, source_attempt=attempt_id)
    store.upsert_approach_review(slug, card)
    return card


# ---- recall reviews -------------------------------------------------------------
@app.post("/api/review/recall")
async def api_recall(body: RecallSubmit, uid: str = Depends(auth.require_user)):
    store = get_store(uid)
    if not store.get_problem(body.slug):
        raise HTTPException(404, "unknown problem")
    if body.confidence is not None and body.confidence not in (1, 2, 3):
        raise HTTPException(400, "confidence must be 1..3")
    is_manual = body.confidence is not None or not llm.enabled(store.get_settings())
    if is_manual and body.confidence is None:
        raise HTTPException(400, "confidence is required when recall grading is manual")
    conf = body.confidence if body.confidence is not None else None
    hint_events = [e for e in (store.get_flags().get('recall_help') or [])
                   if e.get('slug') == body.slug and int(time.time()) - e.get('at', 0) < 86400]
    indep = "hints" if body.hints or hint_events else "solo"
    status = "viewed" if is_manual else "pending"
    now = int(time.time())
    aid = store.add_attempt({
        "slug": body.slug, "solved_at": now, "time_taken_sec": None,
        "runtime_percentile": None, "memory_percentile": None, "lang": None,
        "wrong_before_ac": None, "submission_id": None, "code": None,
        "confidence": conf, "independence": indep,
        "mistake_note": None, "approach": body.recall_text,
        "complexity_time": body.complexity_time, "complexity_space": body.complexity_space,
        "source": "recall", "kind": "recall", "grading_status": status,
        "recall_grade": None, "grading_error": None, "recall_hints": body.hints,
        "assistance_events": hint_events, "assessment_version": assessment.VERSION,
        "self_confidence": conf,
        "timing": {'elapsed_sec': body.elapsed_sec, 'source': 'measured' if body.elapsed_sec is not None else 'missing'},
    })
    if not is_manual:
        store.update_attempt(aid, {"grading_started_at": now})
        try:
            graded, err = await coach.grade_recall(
                store, body.slug, body.recall_text,
                body.complexity_time, body.complexity_space, hints=body.hints,
            )
        except Exception as exc:
            graded, err = None, str(exc)
        if not graded:
            store.update_attempt(aid, {
                "grading_status": "failed",
                "grading_error": err or "grading returned no result",
                "grading_completed_at": int(time.time()),
            })
            return {"ok": True, "attempt_id": aid, "grading_status": "failed",
                    "review": None, "graded": None,
                    "grading_error": err or "grading returned no result"}

        current = store.get_approach_review(body.slug)
        if current:
            current = {**current, "slug": body.slug}
        grade = (graded or {}).get("grade", 0)
        new_state = scheduler.advance_review(current, None, indep, grade=grade or 0)
        new_state = _save_approach_card(store, body.slug, new_state, aid)
        store.update_attempt(aid, {
            "grading_status": "viewed",
            "recall_grade": graded,
            "grading_error": None,
            "grading_completed_at": int(time.time()),
            "confidence": None,
            "independence": indep,
        })
        _record_assessment(store, aid, 'recall', graded)
        return {"ok": True, "attempt_id": aid, "grading_status": "viewed",
                "review": new_state, "graded": graded}

    current = store.get_approach_review(body.slug)
    if current:
        current = {**current, "slug": body.slug}
    new_state = scheduler.advance_review(current, body.confidence, indep, recall=True)
    new_state = _save_approach_card(store, body.slug, new_state, aid)
    _record_assessment(store, aid, 'recall')
    return {"ok": True, "attempt_id": aid, "grading_status": "viewed",
            "review": new_state, "graded": None}


@app.post("/api/review/recall/hint")
async def api_recall_hint(body: RecallHintRequest, uid: str = Depends(auth.require_user)):
    """A nudge for a stuck recall. Nothing is saved: the hints ride along with
    the recall when it's submitted, so its grade knows it wasn't unaided."""
    store = get_store(uid)
    if not store.get_problem(body.slug):
        raise HTTPException(404, "unknown problem")
    hint = await coach.recall_hint(store, body.slug, body.recall_text.strip(), body.previous)
    if hint:
        events = [e for e in store.get_flags().get('recall_help', []) if int(time.time()) - e.get('at', 0) < 86400]
        events.append({'slug': body.slug, 'kind': 'conceptual_hint', 'source': 'recall_hint', 'at': int(time.time())})
        store.set_flag('recall_help', events)
    return {"hint": hint}


@app.post("/api/review/recall/{attempt_id}/self-grade")
def api_recall_self_grade(attempt_id: str, body: RecallSelfGrade,
                          uid: str = Depends(auth.require_user)):
    """Rate a recall the coach couldn't grade. The grade is an extra, never the
    gate: without this a failed grading left the card due until the LLM came
    back. Self-graded like the no-LLM path, on the recall already written."""
    store = get_store(uid)
    attempt = store.get_attempt(attempt_id)
    if not attempt or attempt.get("kind") != "recall":
        raise HTTPException(404, "no such recall")
    if body.confidence not in (1, 2, 3):
        raise HTTPException(400, "confidence must be 1..3")
    if attempt.get("grading_status") != "failed":
        raise HTTPException(400, "only a recall whose grading failed can be self-graded")
    slug = attempt["slug"]
    indep = assessment.independence(attempt)
    store.update_attempt(attempt_id, {
        "confidence": body.confidence, "self_confidence": body.confidence, "independence": indep,
        "grading_status": "viewed", "grading_error": None, "self_graded": True,
    })
    current = store.get_approach_review(slug)
    if current:
        current = {**current, "slug": slug}
    new_state = scheduler.advance_review(current, body.confidence, indep, recall=True)
    new_state = _save_approach_card(store, slug, new_state, attempt_id)
    _record_assessment(store, attempt_id, 'recall')
    return {"ok": True, "attempt_id": attempt_id, "grading_status": "viewed",
            "review": new_state, "graded": None}


@app.get("/api/review/recall/{attempt_id}")
def api_recall_result(attempt_id: str, uid: str = Depends(auth.require_user)):
    payload = _recall_attempt_payload(get_store(uid), attempt_id)
    if not payload:
        raise HTTPException(404, "no such recall")
    return payload


@app.post("/api/review/recall/{attempt_id}/clarify")
async def api_recall_clarify(attempt_id: str, body: RecallClarify,
                             uid: str = Depends(auth.require_user)):
    store = get_store(uid)
    attempt = store.get_attempt(attempt_id)
    if not attempt or attempt.get("kind") != "recall":
        raise HTTPException(404, "no such recall")
    if attempt.get("grading_status") not in ("ready", "viewed") or not attempt.get("recall_grade"):
        raise HTTPException(400, "recall grade is not ready")
    if not llm.enabled():
        raise HTTPException(400, "Recall clarification is unavailable without Gemini.")
    question = body.question.strip()
    if not question:
        raise HTTPException(400, "question is required")
    result = await coach.clarify_recall(store, attempt, question)
    if not result or not result.get("reply"):
        raise HTTPException(400, "Recall clarification is unavailable.")
    return {"reply": result["reply"]}


# ---- learning evidence and optional focused recovery -----------------------------
class LearningStep(BaseModel):
    sequence: str
    answer: str = Field('', max_length=2000)
    explanation: str = Field('', max_length=2000)
    action: Literal['open', 'complete', 'decline'] = 'open'


@app.get('/api/learning/evidence')
def api_learning_evidence(uid: str = Depends(auth.require_user)):
    store = get_store(uid)
    if not config.LEARNING_FEATURES['evidence']:
        return {'version': learning_evidence.VERSION, 'skills': {}, 'evaluation': None, 'recovery': None}
    attempts = store.list_attempts()
    answers = list(store.iter_light_practice())
    records = store.list_learning_state()
    events = learning_evidence.project(store.list_problems(), attempts, answers, learning_records=records)
    return {'version': learning_evidence.VERSION, 'skills': learning_evidence.reduce(events),
            'evaluation': learning_evidence.evaluate(attempts + answers + [r for r in records if r.get('probe_answered_at') or r.get('record_kind') in ('feedback', 'abandoned')], events),
            'recovery': learning_sequences.recommendation(events) if config.LEARNING_FEATURES['recovery'] else None}


@app.get('/api/learning/recovery')
def api_learning_recovery(uid: str = Depends(auth.require_user)):
    store = get_store(uid)
    session = store.latest_active_session()
    if not config.LEARNING_FEATURES['recovery'] or not session or session.get('lesson_declined'):
        return {'sequence': None}
    skills = curriculum.PROBLEM_SKILLS.get(session['slug'], [])
    for key, seq in learning_sequences.SEQUENCES.items():
        if seq['skill'] in skills:
            return {'sequence': key, 'title': seq['title']}
    return {'sequence': None}


class ApplicationAnswer(BaseModel):
    id: str = Field(max_length=200)
    answer: str = Field('', max_length=2000)
    seen_before: bool = False
    reveal: bool = False
    elapsed_sec: float | None = Field(None, ge=0, le=604800)


@app.get('/api/learning/application/{key}')
def api_learning_application(key: str, uid: str = Depends(auth.require_user)):
    store = get_store(uid)
    record = store.get_learning_state(key)
    now = int(time.time())
    if not config.LEARNING_FEATURES['recovery'] or not record or record.get('probe_due_at', now+1) > now:
        raise HTTPException(404, 'No application check is due')
    if not record.get('probe_opened_at'):
        store.save_learning_state(key, {**record, 'probe_opened_at': now})
    probe = learning_sequences.application(record['sequence'], record.get('probe_index', 1))
    return {'id': key, 'prompt': probe['prompt'], 'assessment_objective': 'Apply the principle to a different task',
            'result': record.get('probe_correct') if record.get('probe_answered_at') else None}


@app.post('/api/learning/application')
def api_learning_application_answer(body: ApplicationAnswer, uid: str = Depends(auth.require_user)):
    store = get_store(uid)
    record = store.get_learning_state(body.id)
    now = int(time.time())
    if not config.LEARNING_FEATURES['recovery'] or not record or not record.get('probe_opened_at'):
        raise HTTPException(404, 'Application unavailable')
    if record.get('probe_answered_at'):
        return record
    origin = store.get_learning_state(record.get('learning_origin', body.id)) or record
    last_exposure = origin.get('last_exposure_at', origin['opened_at'])
    skill = learning_sequences.SEQUENCES[record['sequence']]['skill']
    for answer in store.iter_light_practice():
        if answer.get('skill_id') == skill and (answer.get('answered_at') or 0) <= now:
            last_exposure = max(last_exposure, answer.get('answered_at') or 0)
    state = {**record, 'probe_answer': body.answer, 'probe_answered_at': now,
        'probe_correct': not body.reveal and learning_sequences.check_application(record['sequence'], body.answer, record.get('probe_index', 1)),
        'probe_assisted': body.reveal, 'probe_novel': not body.seen_before and now - record['probe_opened_at'] <= 3600,
        'probe_delay_sec': now - last_exposure,
        'timing': {'elapsed_sec': body.elapsed_sec, 'source': 'measured' if body.elapsed_sec is not None else 'missing'}}
    store.save_learning_state(body.id, state)
    if record.get('probe_index', 1) == 1:
        key = body.id + '-21'
        if not store.get_learning_state(key):
            store.save_learning_state(key, {'sequence': record['sequence'], 'version': learning_sequences.VERSION,
                'opened_at': record['opened_at'], 'probe_index': 2, 'learning_origin': body.id,
                'probe_due_at': record['opened_at'] + 21 * 86400})
    return state


@app.get('/api/learning/sequence/{sequence}')
def api_learning_sequence(sequence: str, uid: str = Depends(auth.require_user)):
    if not config.LEARNING_FEATURES['recovery'] or sequence not in learning_sequences.SEQUENCES:
        raise HTTPException(404, 'Sequence unavailable')
    return {'version': learning_sequences.VERSION, **learning_sequences.public(sequence)}


@app.post('/api/learning/sequence')
def api_learning_step(body: LearningStep, uid: str = Depends(auth.require_user)):
    if not config.LEARNING_FEATURES['recovery'] or body.sequence not in learning_sequences.SEQUENCES:
        raise HTTPException(404, 'Sequence unavailable')
    store = get_store(uid)
    session = store.latest_active_session()
    episode = session['id'] if session else 'review'
    key = 'recovery-' + body.sequence + '-' + episode
    old = store.get_learning_state(key) or {}
    now = int(time.time())
    state = {**old, 'sequence': body.sequence, 'version': learning_sequences.VERSION,
             'episode': episode, 'last_action': body.action, 'updated_at': now}
    if body.action == 'open':
        state['last_exposure_at'] = now
        state.setdefault('opened_at', now)
        if session and not old.get('opened_at'):
            events = list(session.get('assistance_events') or [])
            events.append({'kind': 'solution', 'source': key, 'at': now})
            store.update_session(session['id'], {'assistance_events': events})
    elif body.action == 'complete':
        state['last_exposure_at'] = now
        state.update(answer=body.answer, explanation=body.explanation,
                     correct=learning_sequences.check(body.sequence, body.answer),
                     evidence_kind='supported_practice')
        if state['correct']:
            state.setdefault('probe_due_at', now + 7 * 86400)
    if body.action == 'decline' and session:
        store.update_session(session['id'], {'lesson_declined': True})
    store.save_learning_state(key, state)
    return state


# ---- problems + discover --------------------------------------------------------
def _pool_filter(store, pool):
    """Which problems a list shows: the core library, explored ones, or both."""
    explored = scheduler.explored_slugs(store.list_problems(), store.list_attempts()) if pool != "core" else set()

    def keep(p):
        core = scheduler._in_library(p)
        if pool == "core":
            return core
        return p["slug"] in explored or (pool == "all" and core)
    return keep


Pool = Literal["core", "explored", "all"]


@app.get("/api/problems/facets")
def api_problem_facets(pool: Pool = "core", uid: str = Depends(auth.require_user)):
    store = get_store(uid)
    categories = {}
    difficulties = {}
    total = 0
    keep = _pool_filter(store, pool)
    for p in store.list_problems():
        if not keep(p):
            continue
        total += 1
        category = p.get("neetcode_category")
        if category:
            categories[category] = categories.get(category, 0) + 1
        difficulty = p.get("difficulty")
        if difficulty:
            difficulties[difficulty] = difficulties.get(difficulty, 0) + 1
    return {
        "categories": _facet_rows(categories, neetcode150.MAP_CATEGORY_ORDER),
        "difficulties": _facet_rows(difficulties, ["Easy", "Medium", "Hard"]),
        "total": total,
    }


@app.get("/api/problems")
def api_problems(search: str = "", category: str = "", difficulty: str = "",
                 due_status: str = "all", leech: str = "all",
                 attempted: str = "all", sort: str = "number", pool: Pool = "core",
                 uid: str = Depends(auth.require_user)):
    store = get_store(uid)
    today = _today_iso()
    keep = _pool_filter(store, pool)
    reviews = {r["slug"]: r for r in _reviews(store)}
    counts = {}
    latest = {}
    for a in store.list_attempts():
        if _is_sprint_attempt(a):
            continue
        slug = a.get("slug")
        if not slug:
            continue
        counts[slug] = counts.get(slug, 0) + 1
        ts = a.get("solved_at")
        if ts is not None and (latest.get(slug) is None or ts > latest[slug]):
            latest[slug] = ts
    out = []
    q = search.strip().lower()
    for p in store.list_problems():
        if not keep(p):
            continue
        slug = p.get("slug")
        r = reviews.get(slug, {})
        attempt_count = counts.get(slug, 0)
        row = {
            **p, "attempt_count": attempt_count,
            "pool": "core" if scheduler._in_library(p) else "explored",
            "due_date": r.get("due_date"), "leech": r.get("leech"),
            "last_attempt_at": latest.get(slug),
            "mastery_state": _problem_mastery_state(attempt_count, r, today),
        }
        if q:
            haystack = (
                p.get("title", ""), p.get("slug", ""),
                str(p.get("frontend_id") or ""),
            )
            if not any(q in str(part).lower() for part in haystack):
                continue
        if category and p.get("neetcode_category") != category:
            continue
        if difficulty and p.get("difficulty") != difficulty:
            continue
        if due_status in {"due", "upcoming", "unscheduled"}:
            if _problem_due_status(r, today) != due_status:
                continue
        if leech == "only" and not r.get("leech"):
            continue
        if leech == "exclude" and r.get("leech"):
            continue
        if attempted == "attempted" and attempt_count == 0:
            continue
        if attempted == "unattempted" and attempt_count > 0:
            continue
        out.append(row)
    out.sort(key=_problem_sort_key(sort))
    return out


@app.delete("/api/problem/{slug}")
def api_delete_problem(slug: str, body: DeleteProblem, uid: str = Depends(auth.require_user)):
    if body.confirm_slug != slug:
        raise HTTPException(400, "confirmation slug did not match")
    store = get_store(uid)
    problem = store.get_problem(slug)
    if not problem:
        raise HTTPException(404, "unknown problem")
    attempts = store.attempts_for_slug(slug)
    if attempts:
        raise HTTPException(409, "problem has attempts; not deleting solve history")

    had_review = bool(store.get_review(slug))
    store.delete_problem(slug)
    store.delete_review(slug)
    cancelled_sessions = store.cancel_active_sessions(slug=slug)
    return {
        "ok": True,
        "slug": slug,
        "title": problem.get("title", slug),
        "deleted_review": had_review,
        "cancelled_sessions": cancelled_sessions,
    }


@app.get("/api/problem/{slug}/recall-context")
async def api_recall_context(slug: str, editor: bool = False,
                             uid: str = Depends(auth.require_user),
                             lc=Depends(auth.leetcode_auth)):
    """The statement — and with `editor`, what a new editor run opens with, fetched
    while the plan is being written so the run can open without waiting."""
    store = get_store(uid)
    p = await _hydrate_problem_content(store, slug, lc)
    if not p:
        raise HTTPException(404, "unknown problem")
    prefetch = None
    if editor:
        p = await _hydrate_editor(store, slug, lc)
        langs = _editor_lang_fields(p, _remembered_langs(store.get_settings()))
        prefetch = {
            "available": bool(p.get("question_id") and p.get("starter_code")),
            "can_judge": concurrency.is_custom(p) or (p["local_judge_status"]["status"] == "ready"
                                                      if p.get("local_judge") else leetcode.has_auth(lc)),
            **({"custom": True} if concurrency.is_custom(p) else {}),
            **({"local_judge": p["local_judge_status"]} if p.get("local_judge") else {}),
            "starter_code": langs["starters"].get(langs["lang"]) or p.get("starter_code"),
            "example_testcases": p.get("example_testcases") or [],
            "interview_runs": config.INTERVIEW_RUN_LIMIT, **langs,
            "par_sec": config.SOLVE_PAR_SEC.get(p.get("difficulty")),
        }
    return {
        "editor": prefetch,
        "slug": slug,
        "custom": concurrency.is_custom(p),
        "title": p.get("title", slug),
        "difficulty": p.get("difficulty"),
        "plan_soft_limit_sec": plans.plan_soft_limit_sec(p.get("difficulty")),
        "url": p.get("url") or f"https://leetcode.com/problems/{slug}/",
        "category": p.get("neetcode_category"),
        "content_html": p.get("content_html"),
    }


@app.get("/api/packs")
def api_packs(uid: str = Depends(auth.require_user)):
    store = get_store(uid)
    have = {}
    for p in store.list_problems():
        for name in p.get("packs", []) or []:
            have[name] = have.get(name, 0) + 1
    out = []
    for name in packs.pack_names():
        pk = packs.get_pack(name)
        out.append({"name": name, "label": pk["label"], "total": len(pk["slugs"]),
                    "imported": have.get(name, 0)})
    return out


# ---- the LeetCode problem index (catalog.py): Discover's search ------------------
def _catalog_rows(store):
    return catalog.annotate(store.get_catalog()["rows"], store.list_problems(),
                            store.list_attempts(), store.get_catalog_status())


def _kick_refresh(store, lc):
    if not catalog.progress()["running"]:
        asyncio.get_running_loop().create_task(catalog.refresh(store, lc))


@app.get("/api/catalog")
async def api_catalog(uid: str = Depends(auth.require_user), lc=Depends(auth.leetcode_auth)):
    """The index's state, the quality bar's defaults and the categories to filter on.
    A missing or stale index starts refreshing itself in the background."""
    store = get_store(uid)
    meta = store.get_catalog()["meta"]
    if catalog.is_stale(meta) and not catalog.progress()["error"]:
        _kick_refresh(store, lc)
    s = store.get_settings()
    status = store.get_catalog_status()
    return {"meta": meta, "progress": catalog.progress(), "stale": catalog.is_stale(meta),
            "status_known": bool(status.get("fetched_at")), "signed_in": leetcode.has_auth(lc),
            "min_ratio": s.get("discover_min_like_ratio", 0.85), "min_votes": s.get("discover_min_votes", 500),
            "categories": neetcode150.CATEGORY_ORDER + [scheduler.UNCLASSIFIED]}


@app.post("/api/catalog/refresh")
async def api_catalog_refresh(uid: str = Depends(auth.require_user), lc=Depends(auth.leetcode_auth)):
    _kick_refresh(get_store(uid), lc)
    return catalog.progress()


@app.get("/api/catalog/search")
def api_catalog_search(q: str = "", category: str = "", difficulty: str = "",
                       min_ratio: float = 0.0, min_votes: int = 0,
                       show: Literal["fresh", "all", "explored", "saved"] = "fresh",
                       premium: Literal["any", "hide", "only"] = "any",
                       sort: Literal["score", "ratio", "votes", "acceptance", "number"] = "score",
                       limit: int = 50, offset: int = 0, uid: str = Depends(auth.require_user)):
    return catalog.search(_catalog_rows(get_store(uid)), q, category, difficulty, min_ratio, min_votes,
                          show, premium, sort, max(1, min(limit, 200)), max(0, offset))


@app.get("/api/catalog/pick")
def api_catalog_pick(category: str = "", difficulty: str = "Medium",
                     premium: Literal["any", "hide", "only"] = "any",
                     uid: str = Depends(auth.require_user)):
    """Something new: the best-rated never-seen problem, in your weakest started
    topic unless one is named. Falls back to any difficulty, then any topic."""
    store = get_store(uid)
    s = store.get_settings()
    category = category or catalog.focus_category(
        scheduler.topic_stats(store.list_problems(), store.list_attempts()))
    rows = _catalog_rows(store)
    bar = dict(min_ratio=s.get("discover_min_like_ratio", 0.85), min_votes=s.get("discover_min_votes", 500),
               premium=premium)
    for cat, diff in ((category, difficulty), (category, ""), ("", difficulty)):
        row = catalog.pick(rows, cat, diff, **bar)
        if row:
            return {"problem": row, "category": category}
    return {"problem": None, "category": category}


@app.post("/api/problem/explore")
async def api_problem_explore(body: ImportProblem, uid: str = Depends(auth.require_user),
                              lc=Depends(auth.leetcode_auth)):
    """Make a problem startable without adding it to the core library. One already
    in the library stays there."""
    store = get_store(uid)
    if not store.get_problem(body.slug):
        await importer.import_problem(store, body.slug, lc, pack_name=None)
    p = store.get_problem(body.slug)
    if not p:
        raise HTTPException(404, "unknown problem")
    return {"slug": body.slug, "title": p.get("title"), "category": p.get("neetcode_category"),
            "in_library": scheduler._in_library(p)}


@app.post("/api/problem/{slug}/save")
async def api_problem_save(slug: str, body: SaveProblem, uid: str = Depends(auth.require_user),
                           lc=Depends(auth.leetcode_auth)):
    """Keep an unseen problem on your explored list for later, or let it go."""
    store = get_store(uid)
    if body.saved and not store.get_problem(slug):
        await importer.import_problem(store, slug, lc, pack_name=None)
    if not store.get_problem(slug):
        raise HTTPException(404, "unknown problem")
    store.upsert_problem({"slug": slug, "saved": body.saved})
    return {"ok": True, "slug": slug, "saved": body.saved}


@app.post("/api/import/pack")
async def api_import_pack(body: ImportPack, uid: str = Depends(auth.require_user),
                          lc=Depends(auth.leetcode_auth)):
    return await importer.import_pack(get_store(uid), body.pack, lc, fetch_metadata=body.fetch_metadata)


@app.post("/api/problem/resolve")
async def api_resolve_problem(body: ResolveProblem, uid: str = Depends(auth.require_user),
                              lc=Depends(auth.leetcode_auth)):
    """Paste-to-start: a LeetCode URL, problem number or title in, startable
    candidates out. Read-only — nothing is imported until a run actually starts.
    """
    res = await importer.resolve_problem(get_store(uid), body.query, auth=lc)
    if not res["candidates"]:
        raise HTTPException(404, res.get("error") or "No problem matched that.")
    return res


@app.post("/api/import/problem")
async def api_import_problem(body: ImportProblem, uid: str = Depends(auth.require_user),
                             lc=Depends(auth.leetcode_auth)):
    return await importer.import_problem(get_store(uid), body.slug, lc)


@app.post("/api/import/history")
async def api_import_history(body: HistoryOpts, uid: str = Depends(auth.require_user),
                             lc=Depends(auth.leetcode_auth)):
    store = get_store(uid)
    username = store.get_settings().get("username")
    return await importer.backfill_history(store, username, lc, limit=body.limit)


# ---- enrichment sweep -----------------------------------------------------------
@app.post("/api/enrich/sweep")
async def api_enrich_sweep(body: SweepOpts, uid: str = Depends(auth.require_user)):
    return await enrich.sweep(get_store(uid), limit=body.limit)


# ---- weekly coach report --------------------------------------------------------
@app.get("/api/report/latest")
def api_report_latest(uid: str = Depends(auth.require_user)):
    return {"report": get_store(uid).latest_report()}


@app.post("/api/report/weekly")
async def api_report_weekly(uid: str = Depends(auth.require_user)):
    r = await coach.weekly_report(get_store(uid), force=True)
    store = get_store(uid)
    return {"report": r, "llm": llm.enabled(store.get_settings())}


# ---- playbooks ------------------------------------------------------------------
@app.get("/api/playbook/{category}")
def api_playbook(category: str, uid: str = Depends(auth.require_user)):
    store = get_store(uid)
    pb = store.get_playbook(category)
    count = coach.category_attempt_count(store, category)
    stale = bool(pb) and (count - pb.get("attempt_count_at_generation", 0) >= 3)
    return {"playbook": pb, "attempt_count": count, "stale": stale,
            "can_generate": count > 0 and llm.enabled(store.get_settings())}


@app.post("/api/playbook/{category}/regenerate")
async def api_playbook_regen(category: str, uid: str = Depends(auth.require_user)):
    pb = await coach.synthesize_playbook(get_store(uid), category, force=True)
    store = get_store(uid)
    return {"playbook": pb, "llm": llm.enabled(store.get_settings())}


# ---- follow-ups -----------------------------------------------------------------
@app.get("/api/problem/{slug}/followups")
async def api_followups(slug: str, uid: str = Depends(auth.require_user)):
    return {"followups": await coach.ensure_followups(get_store(uid), slug)}


@app.post("/api/problem/{slug}/followup/grade")
async def api_followup_grade(slug: str, body: FollowupGrade,
                             uid: str = Depends(auth.require_user)):
    return {"result": await coach.grade_followup(get_store(uid), slug, body.question, body.answer)}


# ---- mock interviews ------------------------------------------------------------
@app.get("/api/mock/status")
def api_mock_status(uid: str = Depends(auth.require_user)):
    store = get_store(uid)
    active = next((m for m in store.list_mocks() if m.get("status") == "active"), None)
    return {"active": active, "taken_this_week": mock.taken_this_week(store)}


@app.post("/api/mock/start")
@timed_start('mock')
def api_mock_start(uid: str = Depends(auth.require_user)):
    store = get_store(uid)
    current = next((a for a in timed_activities(store) if a["kind"] == "mock"), None)
    return store.get_mock(current["id"]) if current else mock.start(store)


@app.post("/api/mock/{mock_id}/finish")
def api_mock_finish(mock_id: str, uid: str = Depends(auth.require_user)):
    res = mock.finish(get_store(uid), mock_id)
    if not res:
        raise HTTPException(404, "no such mock")
    return res


@app.get("/api/mock/list")
def api_mock_list(uid: str = Depends(auth.require_user)):
    return get_store(uid).list_mocks()


# ---- settings -------------------------------------------------------------------
@app.get("/api/config")
def api_get_config(uid: str = Depends(auth.require_user)):
    store = get_store(uid)
    settings = store.get_settings()
    selected = llm.current_model(settings)
    lc = store.get_leetcode_auth()
    return {
        **settings,
        "leetcode_session_set": bool(lc),
        "leetcode_csrf_set": bool(lc and lc.get("csrf")),
        "llm_enabled": selected["enabled"],
        "llm_provider": selected["provider"],
        "llm_model": selected["model"],
        "llm_options": llm.model_options(settings),
        "job_scout_configured": senpai_jobscout.configured(),
        "job_scout_settings_url": senpai_jobscout.public_links()["settings"],
        "voice_tutor": voice.TUTOR if not settings.get("voice_tutor") else settings["voice_tutor"],
        "voice_feedback": voice.FEEDBACK if not settings.get("voice_feedback") else settings["voice_feedback"],
        "voice_defaults": {"tutor": voice.DEFAULT_TUTOR, "feedback": voice.DEFAULT_FEEDBACK},
        "voice_sample_prompt": voice.SAMPLE,
    }


@app.get("/api/leetcode-status")
async def api_leetcode_status(uid: str = Depends(auth.require_user),
                              lc=Depends(auth.leetcode_auth)):
    """Is the LeetCode cookie still good? One of missing / expired / ok / unknown.

    The cookie unlocks the code behind a solve, the % beaten, and wrong-attempt
    counts. When it lapses, detection carries on working off the public feed, so
    solves keep landing — just stripped of everything the cookie was buying, and
    ungradable. That failure is invisible by construction, which is why the
    header asks this question on every load.

    `unknown` is a first-class answer: a LeetCode outage or a dropped connection
    must not be reported as an expired cookie, or the warning stops meaning
    anything.
    """
    if lc and lc.get("unavailable"):
        return {"state": "unknown", "username": None}
    if not leetcode.has_auth(lc):
        return {"state": "missing", "username": None}
    try:
        username = await leetcode.signed_in_as(lc)
    except Exception:
        return {"state": "unknown", "username": None}
    return {"state": "ok" if username else "expired", "username": username}


@app.post("/api/leetcode-auth")
def api_set_leetcode_auth(body: LeetCodeCookieUpdate, uid: str = Depends(auth.require_user)):
    """Persist the cookie pair for every device. Last write wins."""
    store = get_store(uid)
    existing = store.get_leetcode_auth() or {}
    session = (body.session or "").strip() or existing.get("session")
    csrf = (body.csrf or "").strip() or existing.get("csrf")
    if not session:
        raise HTTPException(400, "paste the LEETCODE_SESSION value")
    store.save_leetcode_auth(session, csrf)
    return {"ok": True, "leetcode_session_set": True, "leetcode_csrf_set": bool(csrf)}


@app.delete("/api/leetcode-auth")
def api_clear_leetcode_auth(uid: str = Depends(auth.require_user)):
    get_store(uid).clear_leetcode_auth()
    return {"ok": True, "leetcode_session_set": False, "leetcode_csrf_set": False}


@app.post("/api/config")
def api_set_config(body: SettingsUpdate, uid: str = Depends(auth.require_user)):
    store = get_store(uid)
    updates = {k: v for k, v in body.model_dump().items() if v is not None}
    from zoneinfo import ZoneInfo, ZoneInfoNotFoundError
    import re

    if "target_job" in updates:
        current = store.get_settings()
        if (senpai_jobscout.configured() and current.get("target_job_source") == "job_scout"
                and updates["target_job"].strip() != current.get("target_job", "")):
            raise HTTPException(409, "Your career target is synced from Job Scout; edit it there.")
        updates["target_job"] = updates["target_job"].strip()
        updates.setdefault("target_job_source", current.get("target_job_source", "local"))
    if updates.get("interview_date"):
        try:
            import datetime as _dt
            _dt.date.fromisoformat(updates["interview_date"])
        except ValueError:
            raise HTTPException(400, "interview_date must be a date like 2026-12-01")
    if "daily_coach_timezone" in updates:
        try:
            ZoneInfo(updates["daily_coach_timezone"])
        except (ZoneInfoNotFoundError, ValueError):
            raise HTTPException(400, "daily_coach_timezone must be a valid IANA timezone")
    if "daily_coach_time" in updates:
        if not re.fullmatch(r"(?:[01][0-9]|2[0-3]):[0-5][0-9]", updates["daily_coach_time"]):
            raise HTTPException(400, "daily_coach_time must be HH:MM in 24-hour time")
    provider = updates.get("llm_provider")
    model = updates.get("llm_model")
    if provider is not None and provider.strip().lower() != "openrouter":
        raise HTTPException(400, "unsupported LLM provider; use openrouter")
    if model is not None:
        model = model.strip()
        if not llm.valid_model(model):
            raise HTTPException(400, "use an OpenRouter model ID such as openai/gpt-6-luna")
    if provider is not None or model is not None:
        updates["llm_provider"] = "openrouter"
        updates["llm_model"] = model or llm.current_model(store.get_settings())["model"]
    for key, default in (("voice_tutor", voice.DEFAULT_TUTOR), ("voice_feedback", voice.DEFAULT_FEEDBACK)):
        if key in updates and updates[key].strip() in ("", default):
            updates[key] = ""   # the built-in voice, so later improvements to it still arrive
    store.update_settings(updates)
    settings = store.get_settings()
    voice.apply(settings)
    model_areas.apply(settings)
    selected = llm.current_model(settings)
    return {**settings, "llm_provider": selected["provider"], "llm_model": selected["model"]}


class ModelChoices(BaseModel):
    models: dict[str, str] = Field(default_factory=dict)   # area key -> model ID; "" goes back to the default


@app.get("/api/models")
def api_get_models(uid: str = Depends(auth.require_user)):
    """Every area of the app that uses a model, what it uses now and what it could use (Settings > AI models)."""
    model_areas.apply(get_store(uid).get_settings())
    return {"areas": model_areas.describe(), "localrouter": bool(config.LOCALROUTER_URL)}


@app.post("/api/models")
def api_set_models(body: ModelChoices, uid: str = Depends(auth.require_user)):
    try:
        return model_areas.save(get_store(uid), body.models)
    except ValueError as e:
        raise HTTPException(400, str(e))


class VoiceSample(BaseModel):
    text: str = Field(default="", max_length=3000)


@app.post("/api/voice/sample")
def api_voice_sample(body: VoiceSample, uid: str = Depends(auth.require_user)):
    """One reply from the tutor's model in a voice (blank: the saved one), to the same fixed moment each time."""
    store = get_store(uid)
    if not llm.enabled(store.get_settings()):
        raise HTTPException(409, "The model is not connected.")
    system = (body.text.strip() or voice.TUTOR) + "\n\nYou're Nikhil's tutor."
    try:
        raw = llm._raw_chat(model_areas.model_for("main"), [{"role": "system", "content": system},
                                                 {"role": "user", "content": voice.SAMPLE}],
                            options={"max_tokens": 600, "timeout": 45, "think": False})
    except Exception as exc:
        log.warning("voice sample failed: %s", exc)
        raise HTTPException(502, "The model didn't answer; try again.")
    return {"prompt": voice.SAMPLE, "text": voice.plain((raw.get("content") or "").strip()), "model": model_areas.model_for("main")}


@app.post("/api/coach/page-chat")
async def api_page_chat(body: PageChatRequest, request: Request, uid: str = Depends(auth.require_user)):
    """One reply about the page on screen: JSON {reply, model}, or streamed events when the browser accepts them."""
    message = body.message.strip()
    if not message:
        raise HTTPException(400, "Write a message first.")
    settings = get_store(uid).get_settings()
    if not llm.enabled(settings):
        raise HTTPException(503, "AI coaching is unavailable. Check the coach configuration in Settings.")
    model = model_areas.model_for("coach")
    chat = page_coach.messages(message, body.page, body.section, body.context, [t.model_dump() for t in body.history])
    # Whatever model is selected: some refuse to switch reasoning off, so keep it low and hidden, with room for it.
    options = {"max_tokens": 4000, "timeout": 90, "effort": "low"}
    failed = "The coach could not reply. Your message is kept; try again."
    if "text/event-stream" not in request.headers.get("accept", ""):
        try:
            raw = await asyncio.to_thread(llm._raw_chat, model, chat, options=options)
        except Exception as exc:
            log.warning("page coach failed: %s", type(exc).__name__)
            raise HTTPException(502, failed)
        return {"reply": raw["content"].strip(), "model": raw.get("model") or model}

    async def events():
        try:
            async for piece in llm._raw_chat_stream(model, chat, options=options):
                yield chat_stream.sse({"type": "text", "text": piece["text"]} if "text" in piece
                                      else {"type": "done", "model": piece.get("model") or model})
        except Exception as exc:
            log.warning("page coach stream failed: %s", type(exc).__name__)
            yield chat_stream.sse({"type": "error", "status": 502, "message": failed})
    return StreamingResponse(events(), media_type="text/event-stream", headers=chat_stream.HEADERS)


@app.get("/api/page-notes")
def api_page_notes(path: str, uid: str = Depends(auth.require_user)):
    """The notes made on one page, oldest first."""
    notes = [page_notes.public(n) for n in get_store(uid).list_knowledge(page_notes.COLL) if n.get("path") == path]
    return {"notes": sorted(notes, key=lambda n: n.get("created_at") or 0)}


@app.delete("/api/page-notes/{note_id}")
def api_delete_page_note(note_id: str, uid: str = Depends(auth.require_user)):
    get_store(uid).delete_knowledge(page_notes.COLL, note_id)
    return {"ok": True}


@app.post("/api/page-notes/ask")
async def api_page_note_ask(body: PageNoteAsk, request: Request, uid: str = Depends(auth.require_user)):
    """A question about a highlighted passage, streamed. The note (new, or the one named) is saved with the question
    and reply once the reply is complete, and comes back in the `done` event."""
    message = body.message.strip()
    if not message:
        raise HTTPException(400, "Write a question first.")
    store = get_store(uid)
    if not llm.enabled(store.get_settings()):
        raise HTTPException(503, "AI coaching is unavailable. Check the coach configuration in Settings.")
    if body.id:
        note = store.get_knowledge(page_notes.COLL, body.id)
        if not note:
            raise HTTPException(404, "That note was deleted.")
    else:
        anchor = {k: str(body.anchor.get(k, ""))[:1200] for k in ("exact", "prefix", "suffix")}
        if not body.quote.strip() or not anchor["exact"]:
            raise HTTPException(400, "Highlight some text first.")
        note = page_notes.new(body.path, body.page, body.quote.strip(), anchor, body.context.model_dump())
    model = model_areas.model_for("coach")
    chat = page_notes.messages(note, message)
    options = {"max_tokens": 2000, "timeout": 60, "effort": "low"}
    failed = "The tutor could not reply. Your question is kept; try again."

    def save(reply: str, used: str):
        done = page_notes.answered(note, message, reply, used)
        store.put_knowledge(page_notes.COLL, done["id"], done)
        return page_notes.public(done)

    if "text/event-stream" not in request.headers.get("accept", ""):
        try:
            raw = await asyncio.to_thread(llm._raw_chat, model, chat, options=options)
        except Exception as exc:
            log.warning("page note failed: %s", type(exc).__name__)
            raise HTTPException(502, failed)
        used = raw.get("model") or model
        return {"reply": raw["content"].strip(), "model": used, "note": await asyncio.to_thread(save, raw["content"].strip(), used)}

    async def events():
        text, used = "", model
        try:
            async for piece in llm._raw_chat_stream(model, chat, options=options):
                if "text" in piece:
                    text += piece["text"]
                    yield chat_stream.sse({"type": "text", "text": piece["text"]})
                else:
                    used = piece.get("model") or model
        except Exception as exc:
            log.warning("page note stream failed: %s", type(exc).__name__)
            yield chat_stream.sse({"type": "error", "status": 502, "message": failed})
            return
        saved = await asyncio.to_thread(save, text.strip(), used)
        yield chat_stream.sse({"type": "done", "model": used, "note": saved})
    return StreamingResponse(events(), media_type="text/event-stream", headers=chat_stream.HEADERS)


class TranscribeRequest(BaseModel):
    audio: str = Field(min_length=1, max_length=14_000_000)  # base64, ~10 MB of audio
    format: Literal["webm", "ogg", "m4a", "mp3", "wav", "aac", "flac"]
    language: Optional[str] = Field(None, pattern=r"^[a-z]{2}$")


@app.post("/api/transcribe")
async def api_transcribe(body: TranscribeRequest, uid: str = Depends(auth.require_user)):
    """Re-transcribe one dictated audio segment; the client keeps its live text on failure."""
    if not llm.enabled():
        raise HTTPException(503, "Transcription needs the coach enabled.")
    text = await asyncio.to_thread(llm.transcribe, body.audio, body.format, body.language)
    if text is None:
        raise HTTPException(502, "Transcription failed.")
    return {"text": text}


@app.get("/api/me")
def api_me(uid: str = Depends(auth.require_user)):
    settings = get_store(uid).get_settings()
    selected = llm.current_model(settings)
    return {"uid": uid, "local_mode": config.local_mode(),
            "auth_mode": config.AUTH_MODE, "llm_enabled": selected["enabled"],
            "llm_provider": selected["provider"], "llm_model": selected["model"],
            "code_updated_at": code_updated_at()}


@app.get("/api/health")
def api_health():
    """Liveness for deploys and the tunnel. Deliberately unauthenticated: it
    reveals nothing but that the process is up, and a deploy has to be able to
    ask that question without an identity."""
    return {"ok": True, "auth_mode": config.AUTH_MODE}


# ---- housekeeping -----------------------------------------------------------------
# The frontend is its own service (web/, Next.js) and reaches this one through /api. Nothing here serves pages.
_CODE_UPDATED_DIRS = ("server", os.path.join("web", "src"))
_CODE_UPDATED_EXTS = {".py", ".ts", ".tsx", ".js", ".css"}


def code_updated_at():
    """When the code last changed, for the "Updated ..." line in the sidebar. The web service is not in this image,
    so this reads the server's own files there and both services' files in a development checkout."""
    latest = 0.0
    for dirname in _CODE_UPDATED_DIRS:
        root_dir = os.path.join(ROOT, dirname)
        for dirpath, dirnames, filenames in os.walk(root_dir):
            dirnames[:] = [d for d in dirnames if d != "__pycache__"]
            for filename in filenames:
                if os.path.splitext(filename)[1] not in _CODE_UPDATED_EXTS:
                    continue
                try:
                    latest = max(latest, os.path.getmtime(os.path.join(dirpath, filename)))
                except OSError:
                    continue
    updated = dt.datetime.fromtimestamp(latest or time.time(), dt.timezone.utc)
    return {"iso": updated.isoformat(), "epoch": int(updated.timestamp())}


# What still works without the internet: Quickfire (local mirror), the in-memory
# freshness check, liveness, and the LeetCode status probe (which reports
# "unknown" on its own). Everything else needs Firestore.
_OFFLINE_PATHS = ("/api/practice", "/api/rev", "/api/health", "/api/leetcode-status", "/api/logs/warnings")
OFFLINE_MESSAGE = "You're offline. Quickfire still works; everything else needs a connection."


@app.middleware("http")
async def offline_gate(request, call_next):
    """Fail Firestore-backed requests fast when offline, instead of letting them
    hang for a minute each and starve the browser's connection pool."""
    path = request.url.path
    if (path.startswith("/api/") and not path.startswith(_OFFLINE_PATHS)
            and not await asyncio.to_thread(connectivity.online)):
        return JSONResponse({"detail": OFFLINE_MESSAGE}, status_code=503)
    return await call_next(request)
