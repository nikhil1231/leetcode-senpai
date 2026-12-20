"""Fasanara focus: until the final round, Codi and the wallpaper are only about the take-home.

One setting, `fasanara_focus` (Settings > Senpai). On, the Telegram drip asks only questions from `fasanara_bank.yaml`
(multiple choice, A to D, each with a model answer and explanation checked against the submission) at twice the usual pace, and the wallpaper rotates
only posters made for the focus, made first of the questions answered wrongly, then of those never answered. Off, nothing changes, and the old posters come back: they are filtered, never deleted.
The bank is data in this repo so the runtime never reads the take-home folder. Its questions are shaped like the knowledge
base's points (id, kind, prompt, claim) so the drip's asking, grading and chat, and the poster brief, reuse that code, but
they live outside the knowledge base: nothing about them is recorded as evidence there. What has been answered, on
Telegram or on the practice page (fasanara_page.py), is one small document per question (`fasanara/<slug>`), so the two
share it. Everything else here is pure after load.
"""
import functools
import os

import yaml

SETTING = 'fasanara_focus'
SECTION = 'fasanara'
LESSON = 'fasanara-takehome'
TITLE = 'Fasanara take-home'
COLL = 'fasanara'
LETTERS = 'ABCD'
RECENT = 5   # a wrong one does not come back while it is among the last few shown
PREFIX = f'{SECTION}.takehome.'
PACE = 2   # the drip's usual questions a day, times this, while the focus is on
PER_POSTER = 1   # one idea a poster
RECENT_AREAS = 3   # a new poster avoids the areas of this many recent ones
HERE = os.path.join(os.path.dirname(os.path.abspath(__file__)), 'fasanara_bank.yaml')
TOPICS = ('explain', 'failure', 'why', 'limits', 'extend')
LABELS = {'explain': 'Explain the code', 'failure': 'What if it fails', 'why': 'Why this and not that',
          'limits': 'Limits', 'extend': 'Extending it'}


def focused(settings):
    return bool((settings or {}).get(SETTING))


@functools.lru_cache(maxsize=1)
def bank(path=HERE):
    """-> [point]: the questions in file order, shaped like knowledge-base points. Fails loudly on a bad file."""
    with open(path, encoding='utf-8') as fh:
        doc = yaml.safe_load(fh) or {}
    out, seen = [], set()
    for q in doc.get('questions') or []:
        for field in ('slug', 'topic', 'kind', 'prompt', 'claim', 'why', 'answer'):
            if not isinstance(q.get(field), str) or not q[field].strip():
                raise ValueError(f'fasanara bank: {q.get("slug")} is missing {field}')
        if q['topic'] not in TOPICS:
            raise ValueError(f'fasanara bank: {q["slug"]} has unknown topic {q["topic"]}')
        options = q.get('options') or []
        if len(options) != len(LETTERS) or not all(isinstance(o, str) and o.strip() for o in options) or len(set(options)) != len(options):
            raise ValueError(f'fasanara bank: {q["slug"]} needs four different options')
        if q['answer'] not in tuple(LETTERS):
            raise ValueError(f'fasanara bank: {q["slug"]} answer must be one of {LETTERS}')
        if not q.get('refs'):
            raise ValueError(f'fasanara bank: {q["slug"]} is missing refs')
        pid = PREFIX + q['slug']
        if pid in seen:
            raise ValueError(f'fasanara bank: duplicate {pid}')
        seen.add(pid)
        out.append({'id': pid, 'slug': q['slug'], 'section': SECTION, 'section_title': 'Fasanara', 'category': 'takehome', 'category_title': TITLE,
                    'lesson': LESSON, 'lesson_title': TITLE, 'subtopic': LABELS[q['topic']], 'topic': q['topic'],
                    'kind': q['kind'], 'claim': ' '.join(q['claim'].split()), 'prompt': ' '.join(q['prompt'].split()),
                    'refs': list(q['refs']), 'options': list(options),
                    'answer': LETTERS.index(q['answer']), 'why': ' '.join(q['why'].split()), 'retired': False, 'requires': [], 'objectives': [], 'same_as': None})
    return out


def is_point(pid):
    return isinstance(pid, str) and pid.startswith(PREFIX)


def point(pid):
    return next((p for p in bank() if p['id'] == pid), None)


# ---- what has been answered --------------------------------------------------------------------

def progress(store):
    """-> {slug: {'right': the last answer, 'at': when, 'n': times answered, 'correct': times right}}."""
    return {d['_key']: d for d in store.list_knowledge(COLL)}


def record(store, slug, right, now):
    old = store.get_knowledge(COLL, slug) or {}
    store.put_knowledge(COLL, slug, {'right': bool(right), 'at': now, 'n': old.get('n', 0) + 1,
                                     'correct': old.get('correct', 0) + bool(right)})


def status(slug, done):
    return 'new' if slug not in done else 'right' if done[slug]['right'] else 'wrong'


def queue(done, rng):
    """The practice page's order: previously wrong (longest ago first), then never answered, then right ones,
    longest ago first."""
    pts = list(bank())
    rng.shuffle(pts)
    rank = {'wrong': 0, 'new': 1, 'right': 2}
    return sorted(pts, key=lambda p: (rank[status(p['slug'], done)], done.get(p['slug'], {}).get('at', 0)))


def pick(asked, rng, done=None):
    """Codi's next question: one never asked or answered, or one last answered wrongly; else one of the five seen
    longest ago. Never the topic of the last one asked while another topic is on offer. `asked`: {slug: when it was
    last sent} (a slug, since a dotted id is no safe key in the stored state). `done`: `progress`."""
    done = done or {}
    pts = bank()
    seen = dict(asked)
    for slug, d in done.items():
        seen[slug] = max(seen.get(slug, 0), d['at'])
    recent = set(sorted(seen, key=seen.get)[-RECENT:])
    pool = [p for p in pts if p['slug'] not in seen or (status(p['slug'], done) == 'wrong' and p['slug'] not in recent)]
    pool = pool or sorted(pts, key=lambda p: seen.get(p['slug'], 0))[:5]
    last = max(asked, key=asked.get) if asked else None
    topic = next((p['topic'] for p in pts if p['slug'] == last), None)
    pool = [p for p in pool if p['topic'] != topic] or pool
    return rng.choice(pool)


# ---- the wallpaper ---------------------------------------------------------------------------

def views():
    """The bank as the wall's point views (what wall.brief reads)."""
    return [{'id': p['id'], 'claim': p['claim'], 'prompt': p['prompt'], 'kind': p['kind'], 'status': 'shaky',
             'lesson': LESSON, 'lesson_title': TITLE, 'section': SECTION, 'misconceptions': 0, 'unconfirmed': False,
             'exposures': 0} for p in bank()]


def need(slug, done):
    """How much a question needs a poster: 0 shaky (wrong last time, or ever), 1 never answered, 2 right every time."""
    d = done.get(slug)
    if not d:
        return 1
    return 0 if not d['right'] or d.get('correct', d['n']) < d['n'] else 2


def area(p):
    """What part of the take-home a question is about: the folder of the code it cites first (so the chain
    detector, the millisecond chain and the openings are one area), or the notes section for a notes question."""
    path, _, section = p['refs'][0].partition('#')
    return path.rsplit('/', 1)[0] if '/' in path else f'{path}#{section}'


def ranked(done=None, library=()):
    """The one lesson the focus makes posters of, in wall.struggles' shape. Its pool, which wall.rotate takes the
    first unshown idea from, puts the questions answered wrongly first (wrong last time, then the most often
    wrong), then those never answered, then those always answered right. Within each, areas are dealt round robin,
    and the areas of the last RECENT_AREAS posters go last, so successive posters are about different parts of the
    system. `done`: `progress`; `library`: the focus posters made so far."""
    done = done or {}
    shown = sorted(library, key=lambda p: -p['created_at'])[:RECENT_AREAS]
    recent = {area(point(i)) for p in shown for i in p.get('points', ()) if point(i)}

    def shaky(p):
        d = done.get(p['slug'], {})
        return (d.get('right', False), d.get('correct', 0) / max(1, d.get('n', 1)))

    tiers = {}
    for p in bank():
        tiers.setdefault(need(p['slug'], done), []).append(p)
    pool = []
    for t in sorted(tiers):
        by = {}
        for p in (sorted(tiers[t], key=shaky) if t == 0 else tiers[t]):
            by.setdefault(area(p), []).append(p)
        dealt = [(i, p) for ps in by.values() for i, p in enumerate(ps)]
        dealt.sort(key=lambda ip: (area(ip[1]) in recent, ip[0]))
        pool += [p['id'] for _, p in dealt]
    return [{'lesson': LESSON, 'title': TITLE, 'section': SECTION, 'score': 1, 'points': pool[:PER_POSTER], 'pool': pool}]


def worth_showing(library, done, least=3):
    """The focus posters still worth a place on the lock screen: not those of questions always answered right,
    unless fewer than `least` would be left."""
    keep = [p for p in library if any(need(i.rsplit('.', 1)[-1], done) < 2 for i in p.get('points', ()))]
    return keep if len(keep) >= least else library


def visible(library, focus):
    """The posters the wallpaper may use: with the focus on only those made for it in the plain, few-words style (the
    denser first ones stay stored but are never shown); off, only the non-Fasanara ones."""
    if focus:
        return [p for p in library if p.get('focus') == SECTION and p.get('plain')]
    return [p for p in library if p.get('focus') != SECTION]
