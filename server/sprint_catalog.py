"""The whole LeetCode problem set as sprint reps, and the statements to show for them.

The problem list (slug, title, difficulty, tags) is paged from LeetCode's public problemset query, classified the way the
library is (curriculum.classify: the reviewed and pack categories first, then the tags) and stored one record per
category under tracks/sprint_catalog, with a `meta` record saying when. It is refreshed in the background when a week old;
until the first sync finishes, sprints draw on the library alone. Statements are fetched one rep at a time, when shown,
and cached under tracks/sprint_statements, so nothing waits on the whole catalogue's content."""
import asyncio
import logging
import re
import time

from . import curriculum, leetcode
from . import sprint as S
from .store import get_store

log = logging.getLogger(__name__)
TRACK, META = 'sprint_catalog', 'meta'
STATEMENTS = 'sprint_statements'
PAGE = 100
STALE_SEC = 7 * 86_400
POLITE_DELAY = 0.3

_syncing: set = set()
errors: dict = {}


def _key(category):
    return re.sub(r'[^a-z0-9]+', '-', category.lower()).strip('-')


def put(store, track, key, doc):
    """Overwrite a track record whatever its revision (the catalogue and caches are derived, re-fetchable data)."""
    old = store.get_track_record(track, key)
    return store.put_track_record(track, key, doc, expected_revision=(old or {}).get('revision'))


def meta(store):
    return store.get_track_record(TRACK, META) or {}


def entries(store):
    out = []
    for rec in store.list_track_records(TRACK):
        if rec.get('id') != META:
            out.extend({**e, 'key': e['slug'], 'category': rec['category'], 'source': 'catalog'} for e in rec.get('items') or [])
    return out


def status(uid, store):
    m = meta(store)
    return {'synced_at': m.get('synced_at'), 'total': m.get('total', 0), 'syncing': uid in _syncing,
            'error': errors.get(uid)}


INTERVALS = re.compile(r'\b(intervals?|meeting rooms?|overlapping|ranges? to)\b', re.I)


def category(q):
    """The library's classification, except that LeetCode has no interval tag: a Line Sweep problem, or one whose title
    is about intervals, that the tags would file under a catch-all goes to Intervals."""
    cat = curriculum.classify(q['slug'], q.get('tags') or [])['neetcode_category']
    origin_by_tags = cat in ('Arrays & Hashing', 'Greedy', 'Math & Geometry', 'Unclassified')
    if origin_by_tags and ('Line Sweep' in (q.get('tags') or []) or INTERVALS.search(q.get('title') or '')):
        return 'Intervals'
    return cat


def build(questions):
    """Pure: problemset rows -> {category: [compact entries]}."""
    out = {}
    for q in questions:
        cat = category(q)
        e = S.catalog_entry(q, cat)
        if e:
            out.setdefault(cat, []).append({k: e[k] for k in ('slug', 'title', 'difficulty', 'accepted', 'tags', 'frontend_id')})
    return out


async def sync(uid, lc=None):
    """Page the whole problem set and store it. The caller has put uid in _syncing (kick does, before scheduling)."""
    _syncing.add(uid)
    try:
        rows, skip, total = [], 0, None
        while total is None or skip < total:
            page = await leetcode.problemset_page(skip=skip, limit=PAGE, auth=lc)
            total = page.get('total') or 0
            got = page.get('questions') or []
            if not got:
                break
            rows.extend(got)
            skip += len(got)
            if POLITE_DELAY:
                await asyncio.sleep(POLITE_DELAY)
        by_cat = build(rows)
        if not by_cat:
            raise RuntimeError('the problem set came back empty')
        store = get_store(uid)
        for cat, items in by_cat.items():
            put(store, TRACK, _key(cat), {'category': cat, 'items': items})
        put(store, TRACK, META, {'synced_at': int(time.time()), 'total': sum(len(v) for v in by_cat.values()),
                                 'scanned': len(rows), 'counts': {c: len(v) for c, v in by_cat.items()}})
        errors.pop(uid, None)
        log.info('sprint: catalogue synced, %d reps from %d problems', sum(len(v) for v in by_cat.values()), len(rows))
    except Exception as e:
        errors[uid] = f'{type(e).__name__}: {e}'[:300]
        log.warning('sprint: catalogue sync failed: %s', e)
    finally:
        _syncing.discard(uid)


def kick(uid, store, lc=None, force=False):
    """Start a sync in the background when the catalogue is missing or a week old. Never awaited by a request."""
    m = meta(store)
    if uid in _syncing or (not force and m.get('synced_at') and time.time() - m['synced_at'] < STALE_SEC):
        return False
    _syncing.add(uid)   # at once, so the response that kicked it already says it is running
    try:
        asyncio.get_running_loop().create_task(sync(uid, lc))
        return True
    except RuntimeError:
        _syncing.discard(uid)
        return False


async def statement(store, slug, lc=None):
    """A real problem's statement HTML: the library's copy, else the cache, else LeetCode (then cached). None if absent."""
    p = store.get_problem(slug)
    if p and p.get('content_html'):
        return p['content_html']
    cached = store.get_track_record(STATEMENTS, slug)
    if cached and cached.get('content_html'):
        return cached['content_html']
    try:
        q = await leetcode.question(slug, lc)
    except Exception:
        log.info('sprint: could not fetch the statement for %s', slug, exc_info=True)
        return None
    html = (q or {}).get('content_html')
    if html:
        put(store, STATEMENTS, slug, {'content_html': html, 'fetched_at': int(time.time())})
    return html
