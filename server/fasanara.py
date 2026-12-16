"""Fasanara focus: until the final round, Codi and the wallpaper are only about the take-home.

One setting, `fasanara_focus` (Settings > Senpai). On, the Telegram drip asks only questions from `fasanara_bank.yaml`
(about 60, each with a model answer checked against the submission) at twice the usual pace, and the wallpaper rotates
only posters made for the focus. Off, nothing changes, and the old posters come back: they are filtered, never deleted.
The bank is data in this repo so the runtime never reads the take-home folder. Its questions are shaped like the knowledge
base's points (id, kind, prompt, claim) so the drip's asking, grading and chat, and the poster brief, reuse that code, but
they live outside the knowledge base: nothing about them is recorded as evidence there. Pure after load; no I/O.
"""
import functools
import os

import yaml

SETTING = 'fasanara_focus'
SECTION = 'fasanara'
LESSON = 'fasanara-takehome'
TITLE = 'Fasanara take-home'
PREFIX = f'{SECTION}.takehome.'
PACE = 2   # the drip's usual questions a day, times this, while the focus is on
PER_POSTER = 1   # one idea a poster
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
        for field in ('slug', 'topic', 'kind', 'prompt', 'claim', 'refs'):
            if not isinstance(q.get(field), str) or not q[field].strip():
                raise ValueError(f'fasanara bank: {q.get("slug")} is missing {field}')
        if q['topic'] not in TOPICS:
            raise ValueError(f'fasanara bank: {q["slug"]} has unknown topic {q["topic"]}')
        pid = PREFIX + q['slug']
        if pid in seen:
            raise ValueError(f'fasanara bank: duplicate {pid}')
        seen.add(pid)
        out.append({'id': pid, 'slug': q['slug'], 'section': SECTION, 'section_title': 'Fasanara', 'category': 'takehome', 'category_title': TITLE,
                    'lesson': LESSON, 'lesson_title': TITLE, 'subtopic': LABELS[q['topic']], 'topic': q['topic'],
                    'kind': q['kind'], 'claim': ' '.join(q['claim'].split()), 'prompt': ' '.join(q['prompt'].split()),
                    'refs': q['refs'].strip(), 'retired': False, 'requires': [], 'objectives': [], 'same_as': None})
    return out


def is_point(pid):
    return isinstance(pid, str) and pid.startswith(PREFIX)


def point(pid):
    return next((p for p in bank() if p['id'] == pid), None)


def pick(asked, rng):
    """The next question: one not yet asked, else one of the five asked longest ago; never the topic of the last
    one asked while another topic is on offer. `asked`: {slug: when it was last sent} (a slug, since a dotted id is
    no safe key in the stored state)."""
    pts = bank()
    fresh = [p for p in pts if p['slug'] not in asked]
    pool = fresh or sorted(pts, key=lambda p: asked.get(p['slug'], 0))[:5]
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


def ranked():
    """The one lesson the focus makes posters of, in wall.struggles' shape. Its pool deals the topics round robin,
    so successive posters are about different things."""
    by = {t: [p['id'] for p in bank() if p['topic'] == t] for t in TOPICS}
    pool = [by[t][i] for i in range(max(map(len, by.values()))) for t in TOPICS if i < len(by[t])]
    return [{'lesson': LESSON, 'title': TITLE, 'section': SECTION, 'score': 1, 'points': pool[:PER_POSTER], 'pool': pool}]


def visible(library, focus):
    """The posters the wallpaper may use: with the focus on only those made for it in the plain, few-words style (the
    denser first ones stay stored but are never shown); off, only the non-Fasanara ones."""
    if focus:
        return [p for p in library if p.get('focus') == SECTION and p.get('plain')]
    return [p for p in library if p.get('focus') != SECTION]
