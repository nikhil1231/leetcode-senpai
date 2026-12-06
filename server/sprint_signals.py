"""The signal a pattern sprint's answer screen leads with: what in this statement points at the pattern, and why.

A sprint drills spotting the technique from the statement, so the answer should teach the spotting, not the solution.
AI questions carry their own signal (sprint_gen writes it). Library problems take theirs from sprint_signals.json,
written by hand for the pattern the app assigns them; the pattern is stored beside each one, so a problem that gets
reclassified stops showing a signal written for another pattern. Any other real problem gets one from a model the
first time it is put on screen, cached under tracks/sprint_signals and versioned by PROMPT_VERSION. Without a model the
answer screen shows what it did before: the pattern, its key ideas and tags.

Generation never blocks a request: `kick` starts it in the background when a rep is shown, and `wait` lets the answer
screen collect it once it is ready."""
import asyncio
import functools
import html
import json
import logging
import os
import re
import time

from . import sprint_catalog
from . import sprint_patterns as P
from .coding import model_io
from .store import get_store

log = logging.getLogger(__name__)
AREA = 'sprint_signal'
TRACK = 'sprint_signals'
PROMPT_VERSION = 1
STATEMENT_LIMIT = 4_000     # characters of statement text sent to the model
SIGNAL_LIMIT = 600
STATIC_PATH = os.path.join(os.path.dirname(__file__), 'sprint_signals.json')

_tasks: dict = {}           # (uid, slug) -> the task writing its signal


@functools.lru_cache(maxsize=1)
def _static():
    with open(STATIC_PATH, encoding='utf-8') as f:
        return json.load(f)


def static(slug, pattern):
    """The hand-written signal for a library problem, when it was written for this pattern."""
    row = _static().get(slug)
    return row['signal'] if row and row.get('pattern') == pattern else None


def cached(store, slug, pattern):
    rec = store.get_track_record(TRACK, slug)
    if rec and rec.get('pattern') == pattern and rec.get('version') == PROMPT_VERSION and rec.get('signal'):
        return rec['signal']
    return None


def lookup(store, rep):
    """The rep's signal if there is one yet: its own (AI questions), the hand-written one, or a cached model one."""
    if rep.get('source') == 'ai' or rep.get('signal'):
        return rep.get('signal') or None
    return static(rep['slug'], rep.get('pattern')) or cached(store, rep['slug'], rep.get('pattern'))


def statement_text(content_html):
    """Pure: statement HTML -> plain text, examples kept, capped."""
    text = re.sub(r'<(br|/p|/li|/pre|/div)\b[^>]*>', '\n', content_html or '', flags=re.I)
    text = html.unescape(re.sub(r'<[^>]+>', '', text))
    text = re.sub(r'\n\s*\n+', '\n\n', re.sub(r'[ \t\xa0]+', ' ', text)).strip()
    return text[:STATEMENT_LIMIT]


SYSTEM = (
    "You help someone practise spotting which technique a LeetCode problem calls for, from its statement alone. After "
    "they guess, they read your note. It must teach the spotting, not the solution: quote or name the words, "
    "constraints or shape of the input in this statement that point at the pattern, and say why they point there. "
    "Write one or two plain sentences, at most 60 words, in British English, warm and direct, like a senior engineer "
    "at a colleague's desk. No em dashes, no slogans, no rhetorical questions, no hype. Don't walk through the "
    "algorithm or give its complexity. Reply with one JSON object only.")


def prompt(rep, text):
    """Pure: (system, user) for one rep's signal."""
    pattern = P.BY_ID.get(rep.get('pattern')) or {}
    others = [P.label(p) for p in (rep.get('accepted') or []) if p != rep.get('pattern')]
    lines = [f"Problem: {rep.get('title') or rep['slug']}",
             f"Pattern the app files it under: {pattern.get('label', rep.get('pattern'))} "
             f"({pattern.get('about', '')})"]
    if others:
        lines.append(f"Also accepted as partly right: {', '.join(others)}. If one of them is a natural first guess, "
                     "add what in the statement tips it towards the main pattern.")
    lines += ['', 'Statement:', text or '(statement unavailable: go by the title)', '',
              'Reply as {"signal": "..."}']
    return SYSTEM, '\n'.join(lines)


def parse(data):
    """Pure: the model's reply -> the signal, or ValueError."""
    signal = re.sub(r'\s*[–—]\s*', ', ', str((data or {}).get('signal') or ''))
    signal = re.sub(r'\s+', ' ', signal).strip()
    if not signal:
        raise ValueError('no signal')
    if len(signal) > SIGNAL_LIMIT:
        raise ValueError('signal too long')
    return signal


def available():
    return model_io.available()


def pending(uid, slug):
    task = _tasks.get((uid, slug))
    return bool(task and not task.done())


async def _generate(uid, rep, lc):
    store = get_store(uid)
    text = statement_text(await sprint_catalog.statement(store, rep['slug'], lc))
    system, user = prompt(rep, text)

    def check(data):
        try:
            parse(data)
        except ValueError as e:
            raise model_io.ModelError(str(e)) from e

    try:
        data, model = await model_io.aask_json(AREA, system, user, timeout=120, check=check, fallback=False)
    except model_io.ModelError as e:
        log.info('sprint: no signal for %s: %s', rep['slug'], e)
        return None
    signal = parse(data)
    sprint_catalog.put(store, TRACK, rep['slug'], {'signal': signal, 'pattern': rep.get('pattern'), 'model': model,
                                                   'version': PROMPT_VERSION, 'created_at': int(time.time())})
    return signal


def kick(uid, store, rep, lc=None):
    """Start writing a real rep's signal in the background, unless it has one, one is being written or no model is
    configured. Never awaited by a request."""
    if not rep or rep.get('source') == 'ai' or not rep.get('pattern') or not available():
        return False
    if pending(uid, rep['slug']) or lookup(store, rep):
        return False
    try:
        task = asyncio.get_running_loop().create_task(_generate(uid, rep, lc))
    except RuntimeError:
        return False
    _tasks[(uid, rep['slug'])] = task
    task.add_done_callback(lambda t: _tasks.pop((uid, rep['slug']), None) if _tasks.get((uid, rep['slug'])) is t else None)
    return True


async def wait(uid, store, rep, timeout=60):
    """The rep's signal, waiting up to `timeout` seconds for one being written. None when there is none."""
    task = _tasks.get((uid, rep['slug']))
    if task and not task.done():
        try:
            await asyncio.wait_for(asyncio.shield(task), timeout)
        except Exception:
            pass
    return lookup(store, rep)
