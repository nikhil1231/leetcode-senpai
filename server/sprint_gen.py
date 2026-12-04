"""AI-written sprint questions: original LeetCode-style statements for one of the sprint patterns, written a block at a
time per pattern and each checked before the next one is written.

Writing: one model call returns one question as JSON (title, statement HTML with examples and constraints, the signal
that points at the pattern, the approach). Checking, cheapest first, stopping at the first failure:
1. structure: the statement has two examples and constraints, fits the length, and neither it nor the title names
   the technique (sprint.LEAK); the title is not one already used for that pattern or taken from LeetCode;
2. a blind solve: a second call sees only the statement and the pattern list, picks the pattern, works each example's
   output out from its input, and says whether the statement is well posed. The question passes when that pattern is
   the intended one, every example checks out, nothing is missing, and the difficulty is within one step.
A failed question gets one repair round (the writer sees what failed); a second failure drops it. Three failures in a
row stop the block. Records live under tracks/sprint_ai (`pattern`, and its home `category`; records from before
patterns have only the category and count under its own pattern); sprint.needs_block decides when a pattern gets a
new block.

Questions should read like LeetCode's own: mostly a plain "given an array nums" statement, a short one, and only as
hard as the label says. Each one gets a framing (FRAMES, rotated through a block) so a block does not settle into one
story world, the prose before the examples is capped, and the checker rejecting a question as harder than its label
fails it. GEN versions the writing rules: an unseen question written under older rules is no longer served (it stays
stored), so a change here refills the pool. GEN 3 moved writing and checking to Opus on LocalRouter: a LocalRouter failure
fails the question rather than falling back to a weaker OpenRouter model, which wrote noticeably worse questions.

Generation never blocks a round: rounds use whatever is ready and fill the rest with real problems."""
import asyncio
import logging
import re
import secrets
import time

from . import sprint as S
from . import sprint_patterns as P
from .coding import model_io
from .concurrency.generate import clean_html
from .store import get_store

log = logging.getLogger(__name__)
AREA = 'sprint_gen'
TRACK = 'sprint_ai'
PARALLEL = 2
MAX_FAILURES = 3
MAX_BLOCKS = 3
GEN = 3
PROSE_LIMIT = 700       # characters of statement before Example 1

# How a question is framed, rotated through a block. Plain statements come up most, as they do on LeetCode.
FRAMES = [
    "Plain: no story. Talk directly about the input, as most LeetCode problems do (\"Given an integer array nums...\", "
    "\"You are given a string s...\", \"Given the root of a binary tree...\").",
    "A short software setting in one sentence (requests to a server, log lines, deploys, a cache, user sessions), then "
    "straight to the input.",
    "Plain: no story. Talk directly about the input.",
    "A short everyday setting in one sentence (trains, a shop, a calendar, a delivery route, a game board), then "
    "straight to the input.",
    "Plain: no story. Talk directly about the input.",
]

_busy: set = set()      # (uid, pattern) being written
_sem = None
errors: dict = {}       # (uid, pattern) -> last failure

WRITER = (
    "You write original coding-interview problems in the style of LeetCode, for an engineer practising pattern "
    "recognition: they read the statement and name the technique that solves it. Each problem is new: invent the "
    "scenario and never copy or lightly reword a LeetCode problem. The statement must make the technique the natural "
    "choice through its requirements and constraints, never by naming it. Plain, precise British English, no em dashes. "
    "Reply with one JSON object only."
)
CHECKER = (
    "You are a strong competitive programmer reviewing a new interview problem before it is published. Read it as a "
    "candidate would, decide which technique solves it best within its constraints, work out each example's "
    "output yourself from its input, and report honestly whether anything is ambiguous, missing or wrong. Reply with one "
    "JSON object only."
)


def _lock():
    global _sem
    if _sem is None:
        _sem = asyncio.Semaphore(PARALLEL)
    return _sem


def current(q):
    """Servable under today's writing rules: written under them, or already seen (kept so a missed one can return)."""
    return q.get('status') != 'discarded' and ((q.get('gen') or 1) >= GEN or bool(q.get('seen_at')))


def questions(store):
    return [q for q in store.list_track_records(TRACK) if current(q)]


def generating(uid):
    return {c for (u, c) in _busy if u == uid}


def status(uid, store, patterns=None):
    out = S.ai_status(questions(store), generating(uid), patterns)
    for c, row in out.items():
        if errors.get((uid, c)):
            row['error'] = errors[(uid, c)]
    return out


def available():
    return model_io.available()


# ---- writing --------------------------------------------------------------------------------------------------------
def _pattern_list():
    return '\n'.join(f"- {p['label']}: {p['about']}" for p in P.PATTERNS)


def writer_prompt(spec):
    pat = P.BY_ID[spec['pattern']]
    parts = [
        f"Write one {spec['difficulty']} problem whose intended solution uses the pattern \"{pat['label']}\" "
        f"({pat['about']}) in its standard form.",
        f"Framing: {spec.get('frame') or FRAMES[0]} Keep the statement before the examples to three or four short "
        "sentences. No themed worlds of museums, galleries, lanterns, kilns, workshops, chimes or printing.",
        f"The patterns a reader chooses from are:\n{_pattern_list()}\nMake \"{pat['label']}\" clearly the best fit, so a "
        "strong candidate would not reasonably pick another one first.",
        "Do not name the technique or its data structure anywhere in the title or statement (no 'sliding window', 'two "
        "pointers', 'heap', 'priority queue', 'trie', 'prefix tree', 'dynamic programming', 'DP', 'memoisation', "
        "'backtracking', 'greedy', 'binary search' (a binary search tree is fine), 'BFS', 'DFS', 'topological', "
        "'union find', 'monotonic', 'bitmask', 'hash map' and so on). Signal it through the input shape, the "
        "constraints and what is asked.",
        f"Difficulty {spec['difficulty']} means what it means on LeetCode: "
        + {'Easy': "the textbook use of the pattern, which someone who has learnt it spots within a few seconds "
                   "(the level of Two Sum, Valid Parentheses or Climbing Stairs).",
           'Medium': "a typical LeetCode Medium: the pattern in its usual form with one extra thing to track. No "
                     "reductions, virtual nodes, second techniques or arithmetic traps (the level of Daily "
                     "Temperatures, Koko Eating Bananas or Course Schedule).",
           'Hard': 'a technique combined with a second idea, or a demanding invariant, within tight constraints.'}[spec['difficulty']]
        + " Do not make it harder than that.",
    ]
    if spec.get('avoid'):
        parts.append('Do not reuse these problems or their scenarios: ' + '; '.join(spec['avoid']) + '.')
    if spec.get('discarded'):
        parts.append('Recent questions were thrown out for these reasons, avoid the same faults: ' + '; '.join(spec['discarded']) + '.')
    parts += [
        "",
        "statement_html: LeetCode's layout in HTML using only <p>, <pre>, <code>, <strong>, <em>, <ul>, <ol>, <li>, <sup>, "
        "<sub>: what to compute and the function signature in words, then <p><strong>Example 1:</strong></p> and "
        "<p><strong>Example 2:</strong></p> (a third is fine), each a <pre> with Input:, Output: and a short "
        "Explanation:, then <p><strong>Constraints:</strong></p> as a <ul> of <code> bounds. The constraints must make "
        "the intended complexity necessary (a brute force should be too slow where that matters). Short, ordinary "
        "variable names (nums, s, grid, edges, k).",
        "",
        "Reply with JSON keys: \"title\" (a few words, LeetCode style, not naming the technique), \"statement_html\", "
        "\"signal\" (one or two sentences for the reader after they answer: the clue in this statement that points at "
        "the pattern, and why), \"approach\" (two or three sentences: the intended solution), \"complexity\" (time and "
        "space), \"tags\" (2 to 4 LeetCode topic tag names, such as Array, String, Hash Table, Sliding Window, Tree).",
    ]
    return '\n'.join(parts)


def assemble(spec, data, model):
    """The question record from the writer's JSON. Raises model_io.ModelError on a structural fault."""
    title = ' '.join(str(data.get('title') or '').split())[:80]
    html = clean_html(str(data.get('statement_html') or ''))
    problems = structure_problems(title, html, spec)
    if problems:
        raise model_io.ModelError('; '.join(problems))
    qid = 'sq_' + secrets.token_hex(6)
    return {
        'kind': 'ai_question', 'id': qid, 'key': 'ai:' + qid, 'status': 'ready', 'source': 'ai',
        'pattern': spec['pattern'], 'category': P.home(spec['pattern']), 'block': spec['block'], 'difficulty': spec['difficulty'],
        'title': title, 'statement_html': html[:12000],
        'signal': str(data.get('signal') or '').strip()[:600], 'approach': str(data.get('approach') or '').strip()[:800],
        'complexity': str(data.get('complexity') or '').strip()[:160],
        'tags': [str(t)[:40] for t in (data.get('tags') or [])][:4],
        'created_at': time.time(), 'seen_at': None, 'model': model, 'gen': GEN,
    }


def structure_problems(title, html, spec):
    """Pure: what is wrong with a statement before any model checks it."""
    out = []
    lower = html.lower()
    if not title:
        out.append('the title is missing')
    if not 300 <= len(html) <= 9000:
        out.append(f'the statement is {len(html)} characters (300 to 9000 expected)')
    if 'example 1' not in lower or 'example 2' not in lower:
        out.append('the statement needs Example 1 and Example 2')
    if 'constraints' not in lower:
        out.append('the statement has no Constraints section')
    prose = len(re.sub(r'<[^>]+>', '', html[:lower.find('example 1')] if 'example 1' in lower else ''))
    if prose > PROSE_LIMIT:
        out.append(f'the description before the examples is {prose} characters; keep it under {PROSE_LIMIT}')
    leak = S.LEAK.search(title) or S.LEAK.search(html)
    if leak:
        out.append(f'"{leak.group(0)}" names the technique')
    taken = {t.lower() for t in spec.get('taken_titles') or ()}
    if title and title.lower() in taken:
        out.append(f'"{title}" is already a problem title')
    return out


# ---- checking -------------------------------------------------------------------------------------------------------
def checker_prompt(q):
    return (
        f"Patterns:\n{_pattern_list()}\n\n"
        f"Problem:\n{q['statement_html']}\n\n"
        "Reply with JSON keys: \"pattern\" (exactly one name from the list: the technique you would use first), "
        "\"also\" (other names from the list that also solve it within the constraints, possibly empty), \"difficulty\" "
        "(Easy, Medium or Hard, as LeetCode would rate it), \"examples\" (for each example: {\"n\": 1, \"computed\": your "
        "output worked out from the input, \"matches\": true or false}), \"well_posed\" (true if the statement fully "
        "defines the task: inputs, output, edge cases and tie-breaking where they matter), \"issues\" (short strings, "
        "empty if none), \"approach\" (one sentence)."
    )


def check(q, reply):
    """Pure: the checker's reply -> (ok, problems, also)."""
    problems = []
    said = reply.get('pattern') or reply.get('category')
    got, want = P.resolve(said), q['pattern']
    if got != want:
        problems.append(f"a blind solver read it as {P.label(got) if got else said or 'nothing'}, not {P.label(want)}")
    examples = reply.get('examples') or []
    if len(examples) < 2:
        problems.append('the solver could not check two examples')
    bad = [e for e in examples if isinstance(e, dict) and not e.get('matches')]
    if bad:
        problems.append('example ' + ', '.join(str(e.get('n', '?')) for e in bad)
                        + ' gives a different output when worked from its input')
    if not reply.get('well_posed'):
        problems.append('not well posed: ' + ('; '.join(map(str, reply.get('issues') or [])) or 'no reason given'))
    level, rated = S.DIFFICULTIES.index(q['difficulty']), reply.get('difficulty')
    if rated in S.DIFFICULTIES and not 0 <= level - S.DIFFICULTIES.index(rated) <= 1:
        problems.append(f'it reads as {rated}, not {q["difficulty"]}' + (' (too hard: simplify it)' if S.DIFFICULTIES.index(rated) > level else ''))
    also = [p for p in dict.fromkeys(map(P.resolve, reply.get('also') or [])) if p and p != want]
    return not problems, problems, also


def _check_writer(data):
    if not isinstance(data, dict) or not data.get('statement_html') or not data.get('title'):
        raise model_io.ModelError('the reply needs title and statement_html')


def make(spec):
    """Blocking: write, check, repair once. -> the verified question. Raises model_io.ModelError."""
    prompt = writer_prompt(spec)
    last = None
    for attempt in range(2):
        ask = prompt if not last else (f"{prompt}\n\nYour previous problem was rejected by the checks:\n- "
                                       + '\n- '.join(last) + "\nWrite a corrected problem (a new one if that is simpler).")
        try:
            data, model = model_io.ask_json(AREA, WRITER, ask, timeout=300, check=_check_writer, fallback=False)
            q = assemble(spec, data, model)
        except model_io.ModelError as e:
            last = [str(e)]
            continue
        reply, checker_model = model_io.ask_json(AREA, CHECKER, checker_prompt(q), timeout=300, fallback=False)
        ok, problems, also = check(q, reply)
        if ok:
            q['accepted'] = P.accepted(q['pattern'], q['tags'], q['title'], also)
            q['verify'] = {'checker_model': checker_model, 'difficulty': reply.get('difficulty'), 'also': also,
                           'approach': str(reply.get('approach') or '')[:400], 'attempts': attempt + 1}
            return q
        last = problems
    raise model_io.ModelError('failed the checks: ' + '; '.join(last or ['unknown']))


# ---- the block queue ------------------------------------------------------------------------------------------------
def _spec(store, pattern, difficulty, block, catalog_titles, index=0):
    qs = [q for q in store.list_track_records(TRACK) if S.pattern_of(q) == pattern]
    recent = sorted(qs, key=lambda q: -(q.get('created_at') or 0))
    discarded = [f"{q['title']}: {q.get('discard_reason') or 'reported as a poor question'}"
                 for q in recent if q.get('status') == 'discarded'][:4]
    return {'pattern': pattern, 'difficulty': difficulty, 'block': block, 'frame': FRAMES[index % len(FRAMES)],
            'avoid': [q['title'] for q in recent[:15]] + catalog_titles[:25],
            'taken_titles': [q['title'] for q in qs] + catalog_titles, 'discarded': discarded}


async def write_block(uid, pattern, difficulties, catalog_titles):
    """Write blocks for one pattern until one waits unopened. A block opened while it was still being written (the
    learner saw its first question) is followed by the next as soon as it finishes. At most MAX_BLOCKS per kick."""
    store = get_store(uid)
    try:
        for _ in range(MAX_BLOCKS):
            if not await _write_one_block(uid, store, pattern, difficulties, catalog_titles):
                break
            if not S.needs_block([q for q in questions(store) if S.pattern_of(q) == pattern]):
                break
    except Exception:
        log.exception('sprint: block writer crashed')
    finally:
        _busy.discard((uid, pattern))


async def _write_one_block(uid, store, pattern, difficulties, catalog_titles):
    """-> True when at least one question was written."""
    block = S.next_block_id(pattern, store.list_track_records(TRACK))
    failures = written = 0
    for index, difficulty in enumerate(S.block_difficulties(difficulties)):
        if failures >= MAX_FAILURES:
            break
        async with _lock():
            spec = _spec(store, pattern, difficulty, block, catalog_titles, index)
            try:
                q = await asyncio.to_thread(make, spec)
            except Exception as e:   # logged and counted, never served
                failures += 1
                errors[(uid, pattern)] = f'{type(e).__name__}: {e}'[:300]
                log.info('sprint: question for %s (%s) failed: %s', pattern, difficulty, e)   # routine: shown in setup, not as a toast
                if isinstance(e, model_io.OutputLimitError):
                    break
                continue
        failures = 0
        written += 1
        errors.pop((uid, pattern), None)
        store.put_track_record(TRACK, q['id'], q)
        log.info('sprint: wrote %s question "%s" in %s', difficulty, q['title'], block)
    return written > 0


def kick(uid, store, patterns, difficulties, catalog_titles=None):
    """Start a block for every pattern that has no unopened one. Returns the patterns started. Never awaited.
    catalog_titles: {pattern: real problem titles}, which a new question may not reuse."""
    if not available():
        return []
    qs = questions(store)
    started = []
    for c in patterns:
        if c not in P.BY_ID or (uid, c) in _busy or not S.needs_block([q for q in qs if S.pattern_of(q) == c]):
            continue
        _busy.add((uid, c))
        try:
            asyncio.get_running_loop().create_task(
                write_block(uid, c, difficulties, (catalog_titles or {}).get(c, [])))
            started.append(c)
        except RuntimeError:
            _busy.discard((uid, c))
    return started


def mark_seen(store, key):
    """Record that an AI question was shown. -> its pattern when this opened its block, else None."""
    qid = key[3:] if key.startswith('ai:') else key
    q = store.get_track_record(TRACK, qid)
    if not q or q.get('seen_at'):
        return None
    store.put_track_record(TRACK, qid, {**q, 'seen_at': time.time()}, expected_revision=q.get('revision'))
    return S.pattern_of(q)


def discard(store, key, reason=''):
    qid = key[3:] if key.startswith('ai:') else key
    q = store.get_track_record(TRACK, qid)
    if not q:
        return None
    return store.put_track_record(TRACK, qid, {**q, 'status': 'discarded', 'discard_reason': reason[:200],
                                               'seen_at': q.get('seen_at') or time.time()},
                                  expected_revision=q.get('revision'))
