"""Write web/public/simulators/courses.json: the Fundamentals, AI, Finance and Data Engineering simulators for the simulator hub.

Each entry comes from the ```sim block that embeds it in a course lesson (title, intro, takeaway),
so the hub and the lessons say the same thing. Run it after adding or editing a course simulator;
tests/test_course_sims.py fails while the file is stale.
"""
import json
import re
import os
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.join(HERE, '..'))
OUT = os.path.join(HERE, '..', 'web', 'public', 'simulators', 'courses.json')
SECTIONS = [('fundamentals', 'Fundamentals'), ('ai', 'AI engineering'), ('finance', 'Finance'), ('data', 'Data engineering')]
# Where each simulator registers itself, relative to web/src: legacy scripts, and the React widgets.
SCRIPTS = ('legacy/fund-sims.js', 'legacy/core-sims.js', 'legacy/ai-sims.js', 'features/finance/sims.tsx', 'features/data/sims.tsx')


def own():
    """Simulators the course scripts register. A course lesson may also embed a System Design simulator, which
    the hub lists under System Design already."""
    src = os.path.join(HERE, '..', 'web', 'src')
    found = set()
    for s in SCRIPTS:
        path = os.path.join(src, s)
        if os.path.exists(path):
            found |= set(re.findall(r"""\breg\(['"]([a-z0-9-]+)['"]""", open(path, encoding='utf-8').read()))
    return found


def build():
    from server.tracks import courses
    items, mine = [], own()
    for section, label in SECTIONS:
        for lid, lesson in courses.lessons(section).items():
            for b in lesson['blocks']:
                if b['type'] != 'sim' or b.get('name') not in mine:
                    continue
                items.append({'id': b['name'], 'title': b.get('title') or b['name'], 'blurb': (b.get('intro') or '').strip(),
                              'notes': (b.get('takeaway') or '').strip(), 'category': section, 'categoryLabel': label,
                              'lesson': lid, 'lessonTitle': lesson['title'],
                              'challenges': [c['text'] for c in b.get('challenges') or []]})
    return {'categories': [list(s) for s in SECTIONS], 'items': items}


if __name__ == '__main__':
    with open(OUT, 'w', encoding='utf-8') as fh:
        json.dump(build(), fh, ensure_ascii=False, indent=1)
        fh.write('\n')
    print(f'wrote {OUT}')
