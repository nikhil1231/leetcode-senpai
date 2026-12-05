"""The debrief after a solve in the editor: a warm talk-through of how it went, written by a strong model on
LocalRouter (the "debrief" model area) the way a tutor would sit down with Nikhil afterwards. Pure: builds the
prompt and reads the reply; enrich.write_debrief does the I/O.

It sees everything the solve left behind: the plan and its grade, the conversation with the problem coach (his own
words as well as the coach's), the timeline with breaks marked and the code change before every run, the final code,
and a line for each recent solve with the "next time" it was given, so it can notice what keeps coming up. Its lesson
is a habit for the next problem, not a recap of this one. Derived data, stamped with PROMPT_VERSION.
"""
import json
import re
import time

from . import plans, recording, voice

PROMPT_VERSION = 1
HISTORY = 8
CHAT_MAX_CHARS = 8_000
TIMELINE_MAX_CHARS = 24_000
CODE_MAX_CHARS = 6_000

SYSTEM = """You're Nikhil's coding-interview tutor, sitting down with him after a practice solve to talk through how it went. You have the whole record: his plan, his conversation with the problem coach, a timeline of the editor session, his final code, and a line for each of his recent solves.

{voice}

How to read the record:
- Paused time and time away from the tab are breaks. Don't count them, judge pace or mention them. Pace is about active time, and only worth raising when it tells him something.
- A run that printed output was him looking at what his code was doing, not guessing at an answer. Read what it printed and the code changes between runs to see how he debugged.
- The "hint" lines and coach turns are the problem coach replying to him; his own turns show what he worked out himself. Give him real credit for the ideas he reached on his own.
- Be honest about help. Once he "gave up and heard the approach explained" or "walked to step N", the rest of the solve was guided: don't credit those fixes as his own. Say kindly and plainly that the finish was guided, and treat where he got stuck just before it as the useful part.
- The recent solves are context. When the same habit shows up in several of them, name it; when something has improved, say so warmly. Don't build a pattern out of one solve.

What to write:
- Talk to him as "you". Open with what went well, specifically and with real enthusiasm: the ideas, the questions he asked, the habits that helped.
- Then where the active time went and why, in plain words, as a step you take together.
- The lesson is a habit he can use on his next problem, whatever it is: how he plans, chooses an approach, pins down each step before coding it, traces a small case by hand, tests, debugs, asks for help, or keeps pace. Details of this problem are evidence, mentioned briefly. Don't walk through the solution.
- Never compare him with other people ("most people", "a lot of candidates").
- British English, contractions, full sentences. No em dashes, slogans, dramatic set-ups, rhetorical questions answered in the next line, or verdicts like "Nailed it". Don't narrate what you're about to say.

Reply with one JSON object and nothing else:
{{"debrief": "two or three short paragraphs, 120 to 220 words in all, separated by a blank line",
  "went_well": ["up to 3 short, specific things that went well"],
  "next_time": "one sentence: the habit to try on the next problem, general rather than about this problem",
  "pattern": "one sentence on a habit that recurs across his recent solves, good or not, or an empty string",
  "missed_edge_cases": ["edge cases a failing run exposed that his plan didn't name, a few words each"]}}"""


def _clip(text, limit):
    text = str(text or "").strip()
    return text if len(text) <= limit else text[:limit] + "…"


def _mins(sec):
    return f"{round(sec / 60)}m" if sec is not None else "?"


def conversation(chat, max_chars=CHAT_MAX_CHARS):
    """The problem coach chat as "You:" and "Coach:" lines, the latest kept when it's long."""
    lines = []
    for m in chat or []:
        text = " ".join(str(m.get("text") or m.get("content") or "").split())
        if text:
            who = "You" if m.get("role") in ("me", "user") else "Coach"
            lines.append(f"{who}: {_clip(text, 900)}")
    out = "\n".join(lines)
    return out if len(out) <= max_chars else "…" + out[-max_chars:]


def plan_text(attempt, plan_grade=None):
    status = attempt.get("plan_status")
    if status == "blank":
        return "Started with no idea yet (said so before coding)."
    if not attempt.get("predicted_approach"):
        return "No written plan; any planning happened in the coach conversation."
    bits = [f"Approach: {attempt['predicted_approach']}"]
    if attempt.get("plan_time_sec"):
        bits.append(f"planned for {_mins(attempt['plan_time_sec'])}")
    if attempt.get("complexity_target_time"):
        bits.append(f"target {attempt['complexity_target_time']} time")
    edges = plans.planned_edge_cases(attempt)
    if edges:
        bits.append("edge cases named: " + ", ".join(edges))
    if plan_grade:
        verdict = plan_grade.get("approach_verdict")
        bits.append(f"plan graded {verdict}" + (f", missing: {plan_grade['missing_step']}"
                                                  if plan_grade.get("missing_step") else ""))
    return "; ".join(bits)


def grade_text(grade):
    if not grade or grade.get("score") is None:
        return "(not graded yet)"
    return (f"{grade['score']}/5{', optimal' if grade.get('optimal') else ''}. "
            + _clip(grade.get("analysis"), 300))


def _takeaway(enrichment):
    e = enrichment or {}
    return ((e.get("debrief") or {}).get("next_time") or (e.get("process_review") or {}).get("takeaway") or "").strip()


def recent(attempts, before, limit=HISTORY):
    """The solves `history` describes: the latest `limit` before `before` (solved_at), sprints and recalls left out."""
    return sorted((a for a in attempts if (a.get("solved_at") or 0) < before and a.get("kind") not in ("sprint", "recall")),
                  key=lambda a: a.get("solved_at") or 0, reverse=True)[:limit]


def history(past, enrichment_by, problems, slug, par_by_difficulty, active_sec=None):
    """One line per solve in `past` (from `recent`): what it was, how long against pace (active time when
    `active_sec` has it by attempt id, else clock time, which may include breaks), the help used, and the "next time"
    it was given."""
    active_sec = active_sec or {}
    lines = []
    for a in past:
        p = problems.get(a.get("slug")) or {}
        when = time.strftime("%d %b", time.gmtime(a.get("solved_at") or 0))
        head = f"{when}: {p.get('title') or a.get('slug')} ({p.get('difficulty') or '?'}, {p.get('neetcode_category') or '?'})"
        if a.get("slug") == slug:
            head += " [this problem, an earlier go]"
        facts = []
        par = par_by_difficulty.get(p.get("difficulty"))
        active, taken = active_sec.get(a.get("id")), plans.solve_sec(a)
        if active is not None or taken:
            facts.append((f"about {_mins(active)} active" if active is not None else f"{_mins(taken)} on the clock")
                         + (f" against {_mins(par)} pace" if par else ""))
        if a.get("unsolved"):
            facts.append("ended unsolved")
        if a.get("hint_level_used"):
            facts.append(f"{a['hint_level_used']} hints")
        if a.get("gave_up"):
            facts.append("approach explained")
        if a.get("wrong_before_ac"):
            facts.append(f"{a['wrong_before_ac']} wrong submits")
        if a.get("plan_status") == "blank":
            facts.append("started with no idea")
        line = head + (": " + ", ".join(facts) if facts else "")
        takeaway = _takeaway(enrichment_by.get(a.get("id")))
        if takeaway:
            line += f". Next time it said: {_clip(takeaway, 220)}"
        lines.append(line)
    return "\n".join(lines) or "(no earlier solves)"


def active_sec(attempt, events):
    """Planning plus the recorded solve with its breaks taken out."""
    return recording.active_ms(events) // 1000 + (plans.plan_sec(attempt) or 0)


def header(attempt, events, par):
    """The solve in a few facts: active time against pace (breaks out), runs, submits, help."""
    active = active_sec(attempt, events)
    bits = [f"Active time about {_mins(active)}" + (f" against {_mins(par)} interview pace" if par else "")
            + " (paused and away-from-tab time taken out)"]
    if attempt.get("hint_level_used"):
        bits.append(f"{attempt['hint_level_used']} coach replies counted as hints")
    if attempt.get("gave_up"):
        bits.append("gave up and was walked through the rest")
    if attempt.get("wrong_before_ac"):
        bits.append(f"{attempt['wrong_before_ac']} wrong submits")
    if attempt.get("interview"):
        bits.append("interview mode: no highlighting and few runs by design")
    if attempt.get("finished_on") == "leetcode":
        bits.append("finished on LeetCode's site, so the log stops where the editor was left")
    return "; ".join(bits) + "."


def messages(attempt, problem, events, speech, chat, plan_grade, solution_grade, history_text, par):
    timeline = recording.timeline_for_llm(events, max_chars=TIMELINE_MAX_CHARS,
                                          offset_ms=(plans.plan_sec(attempt) or 0) * 1000, speech=speech,
                                          run_diffs=True)
    user = "\n".join([
        f"Problem: {problem.get('title') or attempt.get('slug')} ({problem.get('difficulty') or '?'}, "
        f"{problem.get('neetcode_category') or '?'}).",
        header(attempt, events, par),
        f"Plan: {plan_text(attempt, plan_grade)}",
        f"Solution grade: {grade_text(solution_grade)}",
        f"His note after solving: {attempt.get('mistake_note') or '(none)'}",
        "",
        "--- conversation with the problem coach ---",
        conversation(chat) or "(none)",
        "",
        "--- timeline (mm:ss since the solve started) ---",
        timeline,
        "",
        f"--- final code ({attempt.get('lang') or '?'}) ---",
        _clip(attempt.get("code"), CODE_MAX_CHARS) or "(none)",
        "",
        "--- his recent solves, newest first ---",
        history_text,
    ])
    return [{"role": "system", "content": SYSTEM.format(voice=voice.FEEDBACK)}, {"role": "user", "content": user}]


def _strings(xs, n, limit):
    return [_clip(x, limit) for x in (xs if isinstance(xs, list) else []) if str(x or "").strip()][:n]


def parse(text):
    """The model's reply -> {debrief, went_well, next_time, pattern, missed_edge_cases}, or None when it holds no
    debrief. A reply that isn't JSON is kept whole as the debrief."""
    text = (text or "").strip()
    match = re.search(r"\{.*\}", text, re.S)
    data = None
    if match:
        try:
            data = json.loads(match.group(0))
        except ValueError:
            data = None
    if not isinstance(data, dict):
        data = {"debrief": re.sub(r"^```\w*|```$", "", text).strip()}
    body = voice.plain(str(data.get("debrief") or "").strip())
    if not body:
        return None
    return {"debrief": _clip(body, 3000),
            "went_well": [voice.plain(x) for x in _strings(data.get("went_well"), 3, 240)],
            "next_time": voice.plain(_clip(data.get("next_time"), 400)),
            "pattern": voice.plain(_clip(data.get("pattern"), 400)),
            "missed_edge_cases": _strings(data.get("missed_edge_cases"), 5, 80)}
