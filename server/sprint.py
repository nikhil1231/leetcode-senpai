"""Pattern sprint v2, the pure parts: preferences, verdicts, the catalogue's entries, composing a round and the
AI-question block bookkeeping. No I/O; main.py, sprint_catalog.py and sprint_gen.py do the reading and writing.

A rep is anything with a statement and a pattern: a library problem, any free problem from the LeetCode catalogue, or
an AI-generated question that a second model has checked. Each has a `key` (its slug, or `ai:<id>`), a primary
category and the categories its tags also allow. The category verdict is decided here, without a model: the primary
category is correct, another category the tags support is partly right, anything else is wrong. A model only comments
on the one-line reason, and only when one is configured.

A round interleaves categories (no two reps in a row from the same one), weights each category by how often it has been
missed lately, and brings missed reps back after a day, until they are answered correctly."""
import math
import re

from .neetcode150 import CATEGORY_ORDER
from .packs import TAG_TO_CATEGORY

CATEGORIES = list(CATEGORY_ORDER)
DIFFICULTIES = ('Easy', 'Medium', 'Hard')
SIZES = (10, 20, 30)
SECONDS = (30, 60, 90)
DEFAULT_PREFS = {'difficulties': ['Easy', 'Medium'], 'categories': [], 'size': 10, 'seconds': 60, 'ai': False}
VERDICTS = ('correct', 'partial', 'wrong', 'skipped')
BLOCK_SIZE = 5                 # AI questions generated per category at a time
MISS_RETURN_SEC = 86_400       # a missed rep comes back after a day
COOLDOWN_SEC = 14 * 86_400     # a correctly answered rep stays out this long
HISTORY_SEC = 60 * 86_400      # answers older than this no longer weight a category
DUE_SHARE = 0.3                # at most this share of a round is returning misses
AI_SHARE = 0.5                 # with AI questions on, about this share of a round is AI
GENERIC = {'Arrays & Hashing'}  # nearly every problem is tagged Array or String: never a second answer on its own

# Words that name the technique. A title that uses one is hidden until the answer; a generated statement may not use one.
LEAK = re.compile(
    r'\b(sliding[- ]window|two[- ]pointers?|dynamic programming|memoi[sz]\w*|backtrack\w*|binary search(?! tree)|'
    r'greedy|topolog\w*|dijkstra|bellman|kruskal|prim\'s|union[- ]find|disjoint[- ]set|bfs|dfs|breadth[- ]first|'
    r'depth[- ]first|monotonic|priority queue|min[- ]?heap|max[- ]?heap|heap|trie|prefix tree|bit manipulation|bitmask|'
    r'kadane|prefix sums?|hash ?maps?|hash ?sets?|hash table|dp)\b', re.I)


def prefs(raw=None):
    """The round's settings, with anything missing or invalid replaced by the default."""
    raw = raw or {}
    out = dict(DEFAULT_PREFS)
    diffs = [d for d in DIFFICULTIES if d in (raw.get('difficulties') or [])]
    if diffs:
        out['difficulties'] = diffs
    out['categories'] = [c for c in CATEGORIES if c in (raw.get('categories') or [])]
    if raw.get('size') in SIZES:
        out['size'] = raw['size']
    if raw.get('seconds') in SECONDS:
        out['seconds'] = raw['seconds']
    out['ai'] = bool(raw.get('ai'))
    return out


def chosen_categories(p):
    return p['categories'] or list(CATEGORIES)


def tag_categories(tags):
    """Every category a problem's LeetCode tags point at, DP split by Matrix as packs.category_from_tags does."""
    tags = set(tags or [])
    out = {TAG_TO_CATEGORY[t] for t in tags if t in TAG_TO_CATEGORY}
    if 'Dynamic Programming' in tags:
        out.discard('1-D DP')
        out.add('2-D DP' if 'Matrix' in tags else '1-D DP')
    return out


def accepted(primary, tags=(), also=()):
    """The primary category first, then the others its tags (or a checker's `also`) support, the catch-all excepted."""
    rest = (tag_categories(tags) | set(also or ())) - {primary} - GENERIC
    return [primary] + [c for c in CATEGORIES if c in rest]


def verdict(predicted, accepted_categories):
    if not predicted:
        return 'skipped'
    if accepted_categories and predicted == accepted_categories[0]:
        return 'correct'
    return 'partial' if predicted in (accepted_categories or []) else 'wrong'


def is_miss(v):
    """A skip counts: the answer was shown without being recognised."""
    return v in ('wrong', 'partial', 'skipped')


def masked_title(title):
    """The title, or None when it names the technique and would give the answer away."""
    return None if LEAK.search(title or '') else title


def catalog_entry(q, category):
    """A catalogue rep from a problemset row and its classified category, or None when it can't be a sprint rep:
    premium-only (no statement to show), or not one of the DSA categories (SQL, shell, concurrency, unclassified)."""
    if q.get('paid_only') or category not in CATEGORIES or q.get('difficulty') not in DIFFICULTIES:
        return None
    return {'key': q['slug'], 'slug': q['slug'], 'title': q['title'], 'difficulty': q['difficulty'],
            'category': category, 'accepted': accepted(category, q.get('tags')), 'tags': list(q.get('tags') or []),
            'frontend_id': q.get('frontend_id'), 'source': 'catalog'}


# ---- history ------------------------------------------------------------------------------------------------------
def last_answers(answers):
    """key -> the latest answer. An answer is {key, category, verdict, at}."""
    out = {}
    for a in answers:
        if a.get('key') and (a['key'] not in out or (a.get('at') or 0) >= (out[a['key']].get('at') or 0)):
            out[a['key']] = a
    return out


def category_stats(answers, now):
    """Per category over the last HISTORY_SEC: {answered, correct, missed}. A partial answer is half a miss."""
    out = {}
    for a in answers:
        if not a.get('category') or (a.get('at') or 0) < now - HISTORY_SEC or a.get('verdict') not in VERDICTS:
            continue
        row = out.setdefault(a['category'], {'answered': 0, 'correct': 0, 'missed': 0.0})
        row['answered'] += 1
        row['correct'] += a['verdict'] == 'correct'
        row['missed'] += 0.5 if a['verdict'] == 'partial' else 0 if a['verdict'] == 'correct' else 1
    return out


def category_weight(stat):
    """0.5 + 3 x the smoothed miss rate: an unseen category weighs 2, a mastered one heads to 0.5, a weak one to 3.5."""
    stat = stat or {}
    return 0.5 + 3 * (stat.get('missed', 0) + 1) / (stat.get('answered', 0) + 2)


def eligibility(key, last, now):
    """'fresh' (never answered or long ago), 'due' (a miss that is back), or None (keep it out for now)."""
    a = last.get(key)
    if not a:
        return 'fresh'
    age = now - (a.get('at') or 0)
    if is_miss(a.get('verdict')):
        return 'due' if age >= MISS_RETURN_SEC else None
    return 'fresh' if age >= COOLDOWN_SEC else None


# ---- composing a round --------------------------------------------------------------------------------------------
def _reason(item, kind, stats):
    if kind == 'due':
        return 'You missed this one before, so it is back for another look.'
    s = stats.get(item['category'])
    weak = s and s['answered'] >= 3 and s['correct'] / s['answered'] < 0.6
    lead = f"{item['category']} is one of your weaker categories ({s['correct']} of {s['answered']} correct lately). " if weak else ''
    return lead + {'ai': 'An AI-written question, checked by a second model before it was served.',
                   'library': 'From your library.', 'catalog': 'From the full LeetCode catalogue.'}[item['source']]


def compose(pool, answers, p, now, rng, ai_pool=()):
    """The round: up to p['size'] reps.

    pool: real reps ({key, category, difficulty, source 'library' | 'catalog', score?}); library reps with a scheduler
    score are preferred within a category, catalogue reps are drawn at random. ai_pool: AI questions, unseen ones in
    generation order, included only with p['ai'] on. Missed reps that are due come back first, spread through the round.
    """
    size = p['size']
    cats = set(chosen_categories(p))
    diffs = set(p['difficulties'])
    last = last_answers(answers)
    stats = category_stats(answers, now)

    def wanted(item):
        return item.get('category') in cats and item.get('difficulty') in diffs

    due, fresh_real, fresh_ai = [], {}, {}
    for item in pool:
        if not wanted(item):
            continue
        state = eligibility(item['key'], last, now)
        if state == 'due':
            due.append(item)
        elif state == 'fresh':
            fresh_real.setdefault(item['category'], []).append(item)
    for item in (ai_pool if p['ai'] else ()):
        if not wanted(item):
            continue
        state = eligibility(item['key'], last, now)
        if state == 'due':
            due.append(item)
        elif state == 'fresh' and not item.get('seen_at'):
            fresh_ai.setdefault(item['category'], []).append(item)

    for cat, items in fresh_real.items():   # library by score (best first), the catalogue shuffled behind it
        lib = sorted((i for i in items if i['source'] == 'library'), key=lambda i: -(i.get('score') or 0))
        cat_items = [i for i in items if i['source'] != 'library']
        rng.shuffle(cat_items)
        fresh_real[cat] = (lib, cat_items)
    due.sort(key=lambda i: (last[i['key']].get('at') or 0))
    due = due[:max(1, int(size * DUE_SHARE))] if due else []

    taken, out, counts = set(), [], {}
    ai_used = real_used = 0

    def left(c):
        lib, catl = fresh_real.get(c, ([], []))
        return bool(fresh_ai.get(c) or lib or catl)

    cap = size if sum(1 for c in cats if left(c)) <= 1 else max(2, math.ceil(size * 0.3))

    def take_fresh(prev):
        nonlocal ai_used, real_used
        for relax in (False, True):
            options = [c for c in cats if left(c) and (relax or (c != prev and counts.get(c, 0) < cap))]
            if options:
                break
        if not options:
            return None
        options.sort(key=CATEGORIES.index)
        cat = rng.choices(options, weights=[category_weight(stats.get(c)) for c in options])[0]
        lib, catl = fresh_real.get(cat, ([], []))
        want_ai = fresh_ai.get(cat) and (not (lib or catl) or ai_used <= real_used * AI_SHARE / (1 - AI_SHARE))
        if want_ai:
            ai_used += 1
            return fresh_ai[cat].pop(0), 'fresh'
        real_used += 1
        if lib and (not catl or rng.random() < 0.5):
            return lib.pop(0), 'fresh'
        return catl.pop(), 'fresh'

    prev = None
    while len(out) < size:
        pick = None
        if due and (len(out) % 3 == 1 or not any(left(c) for c in cats)):
            i = next((k for k, d in enumerate(due) if d['category'] != prev), 0)
            pick = (due.pop(i), 'due')
        if pick is None:
            pick = take_fresh(prev)
        if pick is None and due:
            pick = (due.pop(0), 'due')
        if pick is None:
            break
        item, kind = pick
        if item['key'] in taken:
            continue
        taken.add(item['key'])
        counts[item['category']] = counts.get(item['category'], 0) + 1
        prev = item['category']
        out.append({**item, 'returning': kind == 'due', 'reason': _reason(item, kind, stats)})
    return out


# ---- AI question blocks -------------------------------------------------------------------------------------------
def blocks(questions):
    """block id -> its questions, in creation order."""
    out = {}
    for q in sorted(questions, key=lambda q: (q.get('created_at') or 0, q.get('id') or '')):
        out.setdefault(q.get('block'), []).append(q)
    return out


def needs_block(questions, generating=False):
    """A category needs a new block when every block it has has been entered (a question from it seen) and none is
    being written. So one block always waits unopened, and opening it starts the next."""
    if generating:
        return False
    return all(any(q.get('seen_at') for q in qs) for qs in blocks(questions).values())


def ai_status(questions, generating=(), categories=None):
    """Per category: {ready: unseen questions, total, generating}."""
    out = {}
    for c in categories or CATEGORIES:
        qs = [q for q in questions if q.get('category') == c]
        out[c] = {'ready': sum(1 for q in qs if not q.get('seen_at')), 'total': len(qs), 'generating': c in generating}
    return out


def next_block_id(category, questions):
    n = len(blocks([q for q in questions if q.get('category') == category]))
    return f"{re.sub(r'[^a-z0-9]+', '-', category.lower()).strip('-')}-{n + 1}"


def block_difficulties(difficulties, n=BLOCK_SIZE):
    """The difficulty of each question in a new block, cycling through the ones asked for (Medium first, if asked)."""
    order = sorted(difficulties or ['Medium'], key=lambda d: (d != 'Medium', DIFFICULTIES.index(d)))
    return [order[i % len(order)] for i in range(n)]
