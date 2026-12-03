"""Pattern sprint v2, the pure parts: preferences, verdicts, the catalogue's entries, composing a round and the
AI-question block bookkeeping. No I/O; main.py, sprint_catalog.py and sprint_gen.py do the reading and writing.

A rep is anything with a statement and a pattern: a library problem, any free problem from the LeetCode catalogue, or
an AI-generated question that a second model has checked. Each has a `key` (its slug, or `ai:<id>`), a primary
pattern (sprint_patterns.py), the patterns its tags also allow, and the primary's home NeetCode `category`, which the
rest of the app's analytics read. The verdict is decided here, without a model: the primary pattern is correct, another
pattern the tags support is partly right, anything else is wrong. A model only comments on the one-line reason, and
only when one is configured.

A round interleaves patterns (no two reps in a row from the same one), weights each pattern by how often it has been
missed lately, and brings missed reps back after a day, until they are answered correctly."""
import math
import re

from . import sprint_patterns as P
from .neetcode150 import CATEGORY_ORDER

CATEGORIES = list(CATEGORY_ORDER)
PATTERNS = list(P.IDS)
DIFFICULTIES = ('Easy', 'Medium', 'Hard')
SIZES = (10, 20, 30)
SECONDS = (30, 60, 90)
DEFAULT_PREFS = {'difficulties': ['Easy', 'Medium'], 'patterns': [], 'size': 10, 'seconds': 60, 'ai': False}
VERDICTS = ('correct', 'partial', 'wrong', 'skipped')
BLOCK_SIZE = 5                 # AI questions generated per pattern at a time
MISS_RETURN_SEC = 86_400       # a missed rep comes back after a day
COOLDOWN_SEC = 14 * 86_400     # a correctly answered rep stays out this long
HISTORY_SEC = 60 * 86_400      # answers older than this no longer weight a pattern
DUE_SHARE = 0.3                # at most this share of a round is returning misses
AI_SHARE = 0.5                 # with AI questions on, about this share of a round is AI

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
    picked = raw.get('patterns') or []
    if not picked and raw.get('categories'):    # saved before patterns: every pattern of those categories
        picked = [p['id'] for p in P.PATTERNS if p['home'] in raw['categories']]
    out['patterns'] = [p for p in PATTERNS if p in picked]
    if raw.get('size') in SIZES:
        out['size'] = raw['size']
    if raw.get('seconds') in SECONDS:
        out['seconds'] = raw['seconds']
    out['ai'] = bool(raw.get('ai'))
    return out


def chosen_patterns(p):
    return p['patterns'] or list(PATTERNS)


def pattern_of(item):
    """An item's pattern; AI questions and answers from before patterns count under their category's own."""
    return item.get('pattern') or P.from_category(item.get('category'))


def with_pattern(item, curated_category=None):
    """The item with `pattern`, `accepted` (pattern ids) and `category` (the pattern's home) filled in, when it has
    none: a library problem or a round item from before patterns. AI questions take their category's pattern."""
    if item.get('pattern') and P.home(item['pattern']):
        return item
    if item.get('source') == 'ai':
        pattern = P.from_category(item.get('category'))
        acc = [pattern] if pattern else []
    else:
        pattern, acc = P.classify(item.get('slug') or item.get('key'), item.get('tags'), curated_category, item.get('title'))
    if not pattern:
        return {**item, 'pattern': None, 'accepted': []}
    return {**item, 'pattern': pattern, 'accepted': acc, 'category': P.home(pattern)}


def verdict(predicted, accepted_patterns):
    if not predicted:
        return 'skipped'
    if accepted_patterns and predicted == accepted_patterns[0]:
        return 'correct'
    return 'partial' if predicted in (accepted_patterns or []) else 'wrong'


def is_miss(v):
    """A skip counts: the answer was shown without being recognised."""
    return v in ('wrong', 'partial', 'skipped')


def masked_title(title):
    """The title, or None when it names the technique and would give the answer away."""
    return None if LEAK.search(title or '') else title


def catalog_entry(q):
    """A catalogue rep from a problemset row, or None when it can't be a sprint rep: premium-only (no statement to
    show), or no pattern fits (SQL, shell, concurrency, plain simulation)."""
    if q.get('paid_only') or q.get('difficulty') not in DIFFICULTIES:
        return None
    pattern, acc = P.classify(q['slug'], q.get('tags'), None, q.get('title'))
    if not pattern:
        return None
    return {'key': q['slug'], 'slug': q['slug'], 'title': q['title'], 'difficulty': q['difficulty'],
            'pattern': pattern, 'accepted': acc, 'category': P.home(pattern), 'tags': list(q.get('tags') or []),
            'frontend_id': q.get('frontend_id'), 'source': 'catalog'}


# ---- history ------------------------------------------------------------------------------------------------------
def last_answers(answers):
    """key -> the latest answer. An answer is {key, pattern, verdict, at}."""
    out = {}
    for a in answers:
        if a.get('key') and (a['key'] not in out or (a.get('at') or 0) >= (out[a['key']].get('at') or 0)):
            out[a['key']] = a
    return out


def pattern_stats(answers, now):
    """Per pattern over the last HISTORY_SEC: {answered, correct, missed}. A partial answer is half a miss. Answers
    from before patterns (no `pattern`) don't count: their category doesn't say which pattern was missed."""
    out = {}
    for a in answers:
        if not a.get('pattern') or (a.get('at') or 0) < now - HISTORY_SEC or a.get('verdict') not in VERDICTS:
            continue
        row = out.setdefault(a['pattern'], {'answered': 0, 'correct': 0, 'missed': 0.0})
        row['answered'] += 1
        row['correct'] += a['verdict'] == 'correct'
        row['missed'] += 0.5 if a['verdict'] == 'partial' else 0 if a['verdict'] == 'correct' else 1
    return out


def weight(stat):
    """0.5 + 3 x the smoothed miss rate: an unseen pattern weighs 2, a mastered one heads to 0.5, a weak one to 3.5."""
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
    s = stats.get(item['pattern'])
    weak = s and s['answered'] >= 3 and s['correct'] / s['answered'] < 0.6
    lead = f"{P.label(item['pattern'])} is one of your weaker patterns ({s['correct']} of {s['answered']} correct lately). " if weak else ''
    return lead + {'ai': 'An AI-written question, checked by a second model before it was served.',
                   'library': 'From your library.', 'catalog': 'From the full LeetCode catalogue.'}[item['source']]


def compose(pool, answers, p, now, rng, ai_pool=()):
    """The round: up to p['size'] reps.

    pool: real reps ({key, pattern, difficulty, source 'library' | 'catalog', score?}); library reps with a scheduler
    score are preferred within a pattern, catalogue reps are drawn at random. ai_pool: AI questions, unseen ones in
    generation order, included only with p['ai'] on. Missed reps that are due come back first, spread through the round.
    """
    size = p['size']
    cats = set(chosen_patterns(p))
    diffs = set(p['difficulties'])
    last = last_answers(answers)
    stats = pattern_stats(answers, now)

    def wanted(item):
        return item.get('pattern') in cats and item.get('difficulty') in diffs

    due, fresh_real, fresh_ai = [], {}, {}
    for item in pool:
        if not wanted(item):
            continue
        state = eligibility(item['key'], last, now)
        if state == 'due':
            due.append(item)
        elif state == 'fresh':
            fresh_real.setdefault(item['pattern'], []).append(item)
    for item in (ai_pool if p['ai'] else ()):
        if not wanted(item):
            continue
        state = eligibility(item['key'], last, now)
        if state == 'due':
            due.append(item)
        elif state == 'fresh' and not item.get('seen_at'):
            fresh_ai.setdefault(item['pattern'], []).append(item)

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
        options.sort(key=PATTERNS.index)
        cat = rng.choices(options, weights=[weight(stats.get(c)) for c in options])[0]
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
            i = next((k for k, d in enumerate(due) if d['pattern'] != prev), 0)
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
        counts[item['pattern']] = counts.get(item['pattern'], 0) + 1
        prev = item['pattern']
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
    """A pattern needs a new block when every block it has has been entered (a question from it seen) and none is
    being written. So one block always waits unopened, and opening it starts the next."""
    if generating:
        return False
    return all(any(q.get('seen_at') for q in qs) for qs in blocks(questions).values())


def ai_status(questions, generating=(), patterns=None):
    """Per pattern: {ready: unseen questions, total, generating}."""
    out = {}
    for c in patterns or PATTERNS:
        qs = [q for q in questions if pattern_of(q) == c]
        out[c] = {'ready': sum(1 for q in qs if not q.get('seen_at')), 'total': len(qs), 'generating': c in generating}
    return out


def next_block_id(pattern, questions):
    n = len(blocks([q for q in questions if pattern_of(q) == pattern]))
    return f"{pattern.replace('_', '-')}-{n + 1}"


def block_difficulties(difficulties, n=BLOCK_SIZE):
    """The difficulty of each question in a new block, cycling through the ones asked for (Medium first, if asked)."""
    order = sorted(difficulties or ['Medium'], key=lambda d: (d != 'Medium', DIFFICULTIES.index(d)))
    return [order[i % len(order)] for i in range(n)]
