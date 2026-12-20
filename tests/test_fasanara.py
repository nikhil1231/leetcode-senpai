"""Fasanara focus: the question bank, Codi's questions and pace while it is on, and the wallpaper filter."""
import collections
import datetime as dt
import html
import json
import random
import types
from pathlib import Path
from zoneinfo import ZoneInfo

import pytest
from fastapi.testclient import TestClient

from server import config, fasanara, fasanara_page, llm, main, wall, wall_gen
from server.drip import bot as drip, cards
from server.knowledge_base import api, catalog as kcat
from tests.fake_store import FakeStore
from tests.test_drip import T0, env, events, msg  # noqa: F401  (the fixture builds the bot against a fake Telegram)
from tests.test_wall_gen import NOW, models, png, review  # noqa: F401

LON = ZoneInfo('Europe/London')


# ---- the bank ------------------------------------------------------------------------------

def test_the_bank_is_well_formed():
    pts = fasanara.bank()
    assert len(pts) >= 100 and len({p['prompt'].lower() for p in pts}) == len(pts)
    assert len({p['id'] for p in pts}) == len(pts) and all(fasanara.is_point(p['id']) for p in pts)
    assert {p['topic'] for p in pts} == set(fasanara.TOPICS)
    for p in pts:
        assert p['kind'] in kcat.KINDS and p['prompt'][-1] in '?.' and len(p['claim'].split()) >= 30 and p['refs']
        assert len({o.lower() for o in p['options']}) == 4 and p['answer'] in range(4) and len(p['why'].split()) >= 5
        assert '—' not in ' '.join([p['claim'], p['prompt'], p['why'], *p['options']])
    assert fasanara.point(pts[0]['id']) is pts[0] and fasanara.point('sd.cache-aside.x') is None
    assert not any(fasanara.is_point(i) for i in kcat.CATALOG['points'])   # never confused with a knowledge-base point


def test_the_right_option_is_spread_over_a_to_d_and_does_not_stand_out_by_length():
    pts = fasanara.bank()
    spread = collections.Counter(p['answer'] for p in pts)
    assert set(spread) == {0, 1, 2, 3} and max(spread.values()) - min(spread.values()) <= len(pts) * 0.05
    for pick_length in (max, min):   # strictly the longest (or shortest) no more often than chance
        stands_out = [p for p in pts if len(p['options'][p['answer']]) == pick_length(map(len, p['options']))
                      and [len(o) for o in p['options']].count(len(p['options'][p['answer']])) == 1]
        assert len(stands_out) <= len(pts) * 0.25


TAKEHOME = Path('/home/nikhil/takehome/fasanara')


@pytest.mark.skipif(not TAKEHOME.is_dir(), reason='the take-home sources are only on the box')
def test_every_source_reference_points_at_text_that_exists():
    missing = []
    for p in fasanara.bank():
        for ref in p['refs']:
            private = ref.startswith('notes:')
            name, _, anchor = ref.removeprefix('notes:').partition('#')
            path = (TAKEHOME if private else TAKEHOME / 'java-eng-takehome-nikhil') / name
            if not anchor or not path.is_file() or ' '.join(anchor.split()) not in ' '.join(path.read_text().split()):
                missing.append((p['slug'], ref))
    assert missing == []


def test_wrong_and_unseen_questions_come_first_and_telegram_shares_the_page_answers():
    rng, store = random.Random(2), FakeStore('me')
    slugs = [p['slug'] for p in fasanara.bank()]
    fasanara.record(store, slugs[0], True, 10)
    fasanara.record(store, slugs[1], False, 20)
    order = [p['slug'] for p in fasanara.queue(fasanara.progress(store), rng)]
    assert order[0] == slugs[1] and order[-1] == slugs[0]
    for _ in range(50):
        assert fasanara.pick({}, rng, fasanara.progress(store))['slug'] not in slugs[:2]   # answered on the page, and just now
    for t, slug in enumerate(slugs):
        fasanara.record(store, slug, slug != slugs[1], 100 + t)
    assert fasanara.pick({}, rng, fasanara.progress(store))['slug'] == slugs[1]   # the one still wrong


def test_the_page_api_serves_the_bank_and_records_answers(monkeypatch):
    store = FakeStore('me')
    monkeypatch.setattr(fasanara_page, 'get_store', lambda uid: store)
    main.app.dependency_overrides[main.auth.require_user] = lambda: 'me'
    try:
        c = TestClient(main.app)
        first = c.get('/api/fasanara').json()['questions']
        assert len(first) == len(fasanara.bank()) and first[0]['status'] == 'new'
        q = first[0]
        assert c.post('/api/fasanara/answer', json={'slug': q['slug'], 'pick': (q['answer'] + 1) % 4}).json() == {'right': False}
        again = c.get('/api/fasanara').json()['questions'][0]
        assert (again['slug'], again['status']) == (q['slug'], 'wrong')
        assert c.post('/api/fasanara/answer', json={'slug': q['slug'], 'pick': q['answer']}).json() == {'right': True}
        assert fasanara.progress(store)[q['slug']]['n'] == 2
        assert c.post('/api/fasanara/answer', json={'slug': 'nope', 'pick': 0}).status_code == 404
        assert c.post('/api/fasanara/answer', json={'slug': q['slug'], 'pick': 4}).status_code == 422
    finally:
        main.app.dependency_overrides.clear()


def tap(card, pick, update_id):
    return {'update_id': update_id, 'callback_query': {'id': f'q{update_id}', 'data': f'pick:{card["n"]}:{pick}',
                                                      'message': {'message_id': card['message_id'], 'chat': {'id': 42}}}}


@pytest.mark.parametrize('right', [True, False])
def test_a_tap_marks_the_card_explains_it_and_a_second_tap_does_nothing(env, right):
    b, store, tg, clock, _ = env
    store.settings['fasanara_focus'] = True
    c = b.send_card(clock.t)
    point = fasanara.point(c['point'])
    rows = tg.sent[-1]['reply_markup']['inline_keyboard']
    assert [btn['text'] for btn in rows[0]] == list('ABCD') and f'D. {html.escape(point["options"][3], quote=False)}' in tg.last()
    pick = point['answer'] if right else (point['answer'] + 1) % 4
    tg.updates = [tap(c, pick, 1)]
    b.step(poll=0)
    assert tg.last().startswith('✅' if right else '❌') and html.escape(point['why'], quote=False) in tg.last()
    done, sent = fasanara.progress(store)[point['slug']], len(tg.sent)
    assert done['right'] is right and done['n'] == 1 and events(store) == []
    tg.updates = [tap(c, point['answer'], 2)]
    b.step(poll=0)
    assert len(tg.sent) == sent and fasanara.progress(store)[point['slug']] == done and b.state['answered'] == 1
    assert ('answerCallbackQuery', {'callback_query_id': 'q2', 'text': drip.CLOSED}) in tg.taps


def test_pick_asks_everything_once_before_repeating_and_changes_topic():
    rng, asked, order = random.Random(4), {}, []
    for t in range(len(fasanara.bank())):
        p = fasanara.pick(asked, rng)
        assert p['slug'] not in asked
        if order and any(q['slug'] not in asked and q['topic'] != order[-1]['topic'] for q in fasanara.bank()):
            assert p['topic'] != order[-1]['topic']
        asked[p['slug']] = t + 1
        order.append(p)
    assert len({p['id'] for p in order}) == len(fasanara.bank())
    again = fasanara.pick(asked, rng)   # all asked: one of those asked longest ago
    assert asked[again['slug']] <= 5


def test_the_wallpaper_lesson_holds_every_question_and_spreads_the_areas():
    (lesson,) = fasanara.ranked()
    assert len(lesson['points']) == fasanara.PER_POSTER and lesson['points'] == lesson['pool'][:1]
    assert sorted(lesson['pool']) == sorted(p['id'] for p in fasanara.bank())
    assert {v['id'] for v in fasanara.views()} == set(lesson['pool'])
    first = [fasanara.area(fasanara.point(i)) for i in lesson['pool'][:6]]
    assert len(set(first)) == len(first)                                           # nothing answered: a different area each time


def test_the_wallpaper_teaches_wrong_answers_first_then_unanswered_then_known():
    slugs = [p['slug'] for p in fasanara.bank()]
    done = {slugs[0]: {'right': True, 'n': 3, 'correct': 3}, slugs[1]: {'right': True, 'n': 2, 'correct': 1},
            slugs[2]: {'right': False, 'n': 1, 'correct': 0}, slugs[3]: {'right': True, 'n': 1, 'correct': 1}}
    pool = [i.rsplit('.', 1)[-1] for i in fasanara.ranked(done)[0]['pool']]
    assert pool[:2] == [slugs[2], slugs[1]]                                        # wrong last time, then wrong once
    assert set(pool[-2:]) == {slugs[0], slugs[3]}                                  # always right: last
    assert [fasanara.need(s, done) for s in slugs[:4]] == [2, 0, 0, 2] and fasanara.need(slugs[4], done) == 1


def test_a_new_poster_avoids_the_areas_of_the_last_few():
    (lesson,) = fasanara.ranked()
    made = [{'created_at': t, 'points': [i]} for t, i in enumerate(lesson['pool'][:fasanara.RECENT_AREAS])]
    recent = {fasanara.area(fasanara.point(p['points'][0])) for p in made}
    nxt = fasanara.ranked({}, made)[0]['pool']
    assert fasanara.area(fasanara.point(nxt[0])) not in recent
    lib = [{**p, 'ok': True, 'lesson': fasanara.LESSON} for p in made]
    picked = wall.rotate(fasanara.ranked({}, made)[0], lib)['points'][0]
    assert picked not in lesson['pool'][:3] and fasanara.area(fasanara.point(picked)) not in recent


def test_posters_of_questions_always_answered_right_leave_the_rotation():
    slugs = [p['slug'] for p in fasanara.bank()]
    lib = [{'_key': s, 'points': [fasanara.PREFIX + s]} for s in slugs[:5]]
    done = {slugs[0]: {'right': True, 'n': 2, 'correct': 2}, slugs[1]: {'right': True, 'n': 2, 'correct': 1}}
    assert [p['_key'] for p in fasanara.worth_showing(lib, done)] == slugs[1:5]
    done = {s: {'right': True, 'n': 1, 'correct': 1} for s in slugs[:3]}
    assert fasanara.worth_showing(lib, done) == lib                                # only two left: keep them all


def test_only_posters_for_the_current_mode_are_visible():
    old, mine = {'_key': 'old', 'lesson': 'jc'}, {'_key': 'mine', 'lesson': fasanara.LESSON, 'focus': fasanara.SECTION, 'plain': True}
    assert fasanara.visible([old, mine], True) == [mine] and fasanara.visible([old, mine], False) == [old]
    assert fasanara.visible([old, {**old, 'focus': None}], True) == []
    assert fasanara.focused({'fasanara_focus': True}) and not fasanara.focused({}) and not fasanara.focused(None)


def test_the_setting_is_on_by_default_in_the_app_and_a_switch_in_the_api(monkeypatch):
    monkeypatch.undo()   # conftest turns the default off for the other tests; this is the app's own default
    assert config.DEFAULT_SETTINGS['fasanara_focus'] is True
    store = FakeStore('me')
    monkeypatch.setattr(main, 'get_store', lambda uid: store)
    main.app.dependency_overrides[main.auth.require_user] = lambda: 'me'
    try:
        c = TestClient(main.app)
        assert c.post('/api/config', json={'fasanara_focus': False}).json()['fasanara_focus'] is False
        assert not fasanara.focused(store.get_settings())
        assert c.post('/api/config', json={'fasanara_focus': 'yes'}).status_code == 422
    finally:
        main.app.dependency_overrides.clear()


# ---- Codi ----------------------------------------------------------------------------------

def test_with_the_focus_on_codi_asks_only_take_home_questions_and_marks_them(env):
    b, store, tg, clock, grades = env
    store.settings['fasanara_focus'] = True
    c = b.send_card(clock.t)   # what /next and the schedule both do
    point = fasanara.point(c['point'])
    assert point and c['reason'] == 'fasanara' and c['options'] == point['options']
    assert html.escape(point['prompt'], quote=False) in tg.last() and point['subtopic'] in tg.last()
    assert [row[0]['callback_data'] for row in tg.sent[-1]['reply_markup']['inline_keyboard']] == [f'pick:{c["n"]}:0', f'reveal:{c["n"]}']
    grades.append({'verdict': 'partly', 'feedback': 'You have the chain, but not what a carried millisecond is.',
                   'missing': 'what happens to a millisecond that is not one chain', 'follow_up': 'And a broken millisecond?'})
    tg.updates = [msg('it compares each fill start with the previous end')]
    b.step(poll=0)
    assert b.prompts[-1]['CLAIM'] == point['claim'] and b.prompts[-1]['QUESTION'] == point['prompt']
    assert tg.last().startswith('🟡 You have the chain') and point['claim'][:40] in tg.last()
    card = store.get_knowledge('drip', f'card-{c["n"]}')
    assert card['verdict'] == 'partly' and b.state['pending'] is None and b.state['answered'] == 1
    assert events(store) == [] and store.list_knowledge('knowledge_misconceptions') == []   # nothing enters the knowledge base
    assert list(b.state['fasanara']) == [point['slug']]
    tg.updates = [msg('and a follow-up thought')]
    b.step(poll=0)   # the chat after a card carries on about that point
    assert b.talks and point['claim'] in b.talks[-1][0]['content']


def test_a_take_home_card_can_be_revealed_self_graded_or_left_to_expire(env):
    b, store, tg, clock, _ = env
    store.settings['fasanara_focus'] = True
    c = b.send_card(clock.t)
    b.button(f'reveal:{c["n"]}')
    assert fasanara.point(c['point'])['claim'] in tg.last()
    b.button(f'self:{c["n"]}:0')
    assert store.get_knowledge('drip', f'card-{c["n"]}')['verdict'] == 'wrong' and events(store) == []
    c2 = b.send_card(clock.t)
    b.close(c2, 'expired', clock.t)
    assert events(store) == [] and b.state['pending'] is None


def test_with_the_focus_off_system_design_questions_still_come(env):
    b, store, tg, clock, _ = env
    store.settings['fasanara_focus'] = False
    c = b.send_card(clock.t)
    assert c['point'] in kcat.CATALOG['points'] and c['reason'] != 'fasanara' and 'fasanara' not in b.state
    store.settings['fasanara_focus'] = True
    assert fasanara.is_point(b.send_card(clock.t)['point'])
    store.settings['fasanara_focus'] = False
    assert b.point(store.get_knowledge('drip', f'card-{c["n"]}'))['id'] == c['point']   # earlier cards still resolve


def test_the_focus_doubles_the_pace_and_keeps_quiet_hours(env):
    b, store, tg, clock, _ = env
    store.settings['fasanara_focus'] = False
    assert b.per_day() == config.DRIP_PER_DAY == 6
    store.settings['fasanara_focus'] = True
    assert b.per_day() == 12 and b.usual_per_day() == 12
    b.state['sleep'] = {'asleep_min': 300, 'score': None}   # a poor night still lightens the day, from the doubled pace
    assert b.per_day() == 6
    b.state['sleep'] = None
    b.state['per_day'] = 10   # /frequency sets the usual pace; the focus doubles whatever it is
    assert b.per_day() == 20
    b.state['per_day'] = None
    window, rng = config.DRIP_WINDOW, random.Random(7)
    start, end = cards.window(window)
    for hour in (3, 8, 12, 17, 21, 22, 23):
        at = dt.datetime(2026, 11, 2, hour, 15, tzinfo=LON)
        for _ in range(20):
            nxt = cards.next_send(at, 12, window, rng)
            minute = nxt.hour * 60 + nxt.minute
            assert start <= minute < end and nxt > at   # never in the quiet hours, whatever the pace
    gap = (end - start) / 12
    spread = [cards.next_send(dt.datetime(2026, 11, 2, 12, 0, tzinfo=LON), 12, window, rng) for _ in range(30)]
    assert all(dt.timedelta(minutes=gap * 0.75) <= s - dt.datetime(2026, 11, 2, 12, 0, tzinfo=LON) <= dt.timedelta(minutes=gap * 1.25)
               for s in spread)   # about every 70 minutes, a gap of 84 at the old pace


def test_switching_the_focus_respaces_the_day_and_unanswered_cards_still_ease_it(env):
    b, store, tg, clock, _ = env
    store.settings['fasanara_focus'] = False
    b.tick()
    old = b.state['next_at']
    store.settings['fasanara_focus'] = True
    b.tick()
    assert b.state['focus'] is True and b.state['next_at'] != old and b.state['next_at'] > clock.t
    for n in range(1, 4):
        b.put_card({'n': n, 'point': 'x', 'status': 'expired', 'sent_at': 0})
    b.state['n'] = 3
    assert b.eased() and b.per_day() == 1   # the ease-off for ignored questions wins


def test_the_bedtime_nudge_is_skipped_during_the_focus(env, monkeypatch):
    b, store, tg, clock, _ = env
    monkeypatch.setattr(config, 'DRIP_BEDTIME', '00:00')
    import server.feed as feed
    monkeypatch.setattr(feed, 'tonight_points', lambda store, now: ['p', 'q'])
    b.roll_day(clock.t)
    store.settings['fasanara_focus'] = True
    b.bedtime(clock.t)
    assert tg.sent == []
    store.settings['fasanara_focus'] = False
    b.bedtime(clock.t)
    assert len(tg.sent) == 1


# ---- the wallpaper -------------------------------------------------------------------------

@pytest.fixture
def client(monkeypatch):
    store = FakeStore('me')
    monkeypatch.setattr(api, 'get_store', lambda uid: store)
    main.app.dependency_overrides[api.caller] = lambda: {'uid': 'me', 'source': None}
    yield TestClient(main.app), store
    main.app.dependency_overrides.clear()


def put_poster(store, key, colour, **extra):
    store.put_knowledge(wall_gen.IMAGES, key, {'data': png(colour)})
    store.put_knowledge(wall_gen.POSTERS, key, {'lesson': 'jc', 'title': 'Java concurrency', 'points': ['p1'], 'ideas': ['x'],
                                                'created_at': NOW - 3600, 'ok': True, 'style': 'spectrum', 'version': 'wall-8',
                                                'review': {}, **extra})


def test_the_phone_never_gets_an_older_poster_while_the_focus_is_on(client, monkeypatch):
    c, store = client
    clock = {'now': NOW}
    monkeypatch.setattr(wall, 'time', types.SimpleNamespace(time=lambda: clock['now']))
    monkeypatch.setattr(wall, '_views', lambda uid, now: (None, None, None, [], []))
    put_poster(store, 'old', '#ff0000')
    store.settings['fasanara_focus'] = False
    assert c.get('/api/wall/now').json()['poster']['id'] == 'old'                      # off: the old poster, as before
    store.settings['fasanara_focus'] = True
    now = c.get('/api/wall/now').json()
    assert now['poster'] is None and now['card']['title'] == fasanara.TITLE          # on, none made yet: a plain card, not 'old'
    assert set(now['card']['ideas']) <= {p['claim'] for p in fasanara.bank()} and len(now['card']['ideas']) == fasanara.PER_POSTER == 1
    r = c.get('/api/wall/poster.png', params={'w': 400, 'h': 800})
    assert r.headers['content-type'] == 'image/png'                                  # the stand-in card, not the red JPEG
    for hour in range(0, 24, 2):   # whatever the slot, night or day, the one up is the focus poster
        clock['now'] = NOW + hour * 3600
        put_poster(store, 'mine', '#0000ff', lesson=fasanara.LESSON, focus=fasanara.SECTION, created_at=NOW - 60, plain=True)
        assert c.get('/api/wall/now').json()['poster']['id'] == 'mine'
    r = c.get('/api/wall/poster.png', params={'w': 400, 'h': 800})
    assert r.headers['content-type'] == 'image/jpeg'
    store.settings['fasanara_focus'] = False
    assert c.get('/api/wall/now').json()['poster']['id'] == 'old'                      # off again: the old poster is back
    assert store.get_knowledge(wall_gen.POSTERS, 'old') and store.get_knowledge(wall_gen.POSTERS, 'mine')   # nothing was deleted


FOCUS = {'headline': 'One lock per market', 'boxes': [
    {'label': 'The problem', 'line': 'Two fills race on one position.', 'visual': 'two arrows meeting'},
    {'label': 'The fix', 'line': 'One lock for each market.', 'visual': 'a padlock'},
    {'label': 'The catch', 'line': 'Different markets never wait.', 'visual': 'two parallel lanes'}]}


def as_copy(f):
    return {'headline': f['headline'], 'panels': [{'label': b['label'], 'takeaway': b['line'], 'visual': b['visual']} for b in f['boxes']]}


def test_focus_copy_is_a_few_short_boxes():
    assert wall_gen.focus_copy_ok(as_copy(FOCUS))
    words = sum(len(f'{b["label"]} {b["line"]}'.split()) for b in FOCUS['boxes']) + len(FOCUS['headline'].split())
    assert words <= wall_gen.FOCUS_MAX_WORDS
    box = {'label': 'Why', 'takeaway': 'Because.'}
    assert not wall_gen.focus_copy_ok({'headline': 'x', 'panels': [box, box]})                       # too few boxes
    assert not wall_gen.focus_copy_ok({'headline': 'x', 'panels': [box] * 5})                        # too many
    assert not wall_gen.focus_copy_ok({'headline': 'x', 'panels': [box, box, {**box, 'takeaway': 'a b c d e f g h'}]})   # a long line
    assert not wall_gen.focus_copy_ok({'headline': 'x', 'panels': [box, box, {**box, 'label': 'a b c'}]})              # a long label
    assert not wall_gen.focus_copy_ok({'headline': 'x', 'panels': [box, box, {**box, 'takeaway': 'It waits \u2014 then goes'}]})
    long = {'label': 'Why', 'takeaway': 'one two three four five six seven'}
    assert not wall_gen.focus_copy_ok({'headline': 'a b c d e', 'panels': [long] * 4})              # over the total
    ip = wall_gen.image_prompt({}, as_copy(FOCUS))
    assert 'Small label above it: "The fix"' in ip and 'Detail' not in ip


def test_a_poster_made_under_the_focus_is_about_the_take_home_and_is_marked(models, monkeypatch):
    monkeypatch.setattr(llm, '_raw_generate', lambda *a, **k: json.dumps(FOCUS))
    store = FakeStore('me')
    store.settings['fasanara_focus'] = True
    models['reviews'] = [review() for _ in range(6)]
    p = wall_gen.make(store, NOW)
    first = fasanara.ranked()[0]['points']
    assert [b['label'] for b in p['copy']['panels']] == [b['label'] for b in FOCUS['boxes']] and wall_gen.focus_copy_ok(p['copy'])
    assert p['plain'] and len(p['points']) == 1
    assert p['ok'] and p['focus'] == fasanara.SECTION and p['lesson'] == fasanara.LESSON and p['title'] == fasanara.TITLE
    assert p['points'] == first and p['ideas'] == [fasanara.point(i)['claim'] for i in first]
    assert wall_gen.make(store, NOW + 60) is None                      # inside the cadence: no second one yet
    again = wall_gen.make(store, NOW + 5 * 3600)                       # a few hours on there is another, of other ideas
    assert again and set(again['points']).isdisjoint(p['points'])
    store.settings['fasanara_focus'] = False
    plain = wall_gen.make(store, NOW + 6 * 3600)                       # off: made from the knowledge base as before
    assert plain['lesson'] == 'jc' and not plain['focus']


def test_the_dense_first_posters_are_hidden_but_kept(client):
    c, store = client
    put_poster(store, 'dense', '#00ff00', lesson=fasanara.LESSON, focus=fasanara.SECTION)
    put_poster(store, 'plain', '#0000ff', lesson=fasanara.LESSON, focus=fasanara.SECTION, plain=True)
    lib = store.list_knowledge(wall_gen.POSTERS)
    assert [p['id'] if 'id' in p else None for p in fasanara.visible(lib, True)] == [p['id'] if 'id' in p else None for p in lib if p.get('plain')]
    assert len(fasanara.visible(lib, True)) == 1 and fasanara.visible(lib, False) == []
    assert store.get_knowledge(wall_gen.POSTERS, 'dense')


def test_the_cadence_counts_only_posters_of_the_current_mode(models, monkeypatch):
    monkeypatch.setattr(llm, '_raw_generate', lambda *a, **k: json.dumps(FOCUS))
    monkeypatch.setattr(config, 'OPENROUTER_API_KEY', 'test')
    store = FakeStore('me')
    put_poster(store, 'old', '#ff0000', created_at=NOW - 600)
    store.settings['fasanara_focus'] = True
    assert llm.enabled() and wall_gen.tick(store, NOW)['focus'] == fasanara.SECTION   # the poster 10 minutes ago was not of the focus


def test_syllabus_confidence_is_saved_read_back_cleared_and_validated(monkeypatch):
    store = FakeStore('me')
    monkeypatch.setattr(fasanara_page, 'get_store', lambda uid: store)
    main.app.dependency_overrides[main.auth.require_user] = lambda: 'me'
    try:
        c = TestClient(main.app)
        url = '/api/fasanara/confidence'
        assert c.get(url).json() == {'levels': {}}
        assert c.put(f'{url}/data-flow', json={'level': 'low'}).json() == {'level': 'low'}
        assert c.put(f'{url}/data-flow', json={'level': 'high'}).status_code == 200
        for bad in ({'level': 'great'}, {'level': ''}, {}):
            assert c.put(f'{url}/data-flow', json=bad).status_code == 422
        assert c.put(f'{url}/Not_A_Topic', json={'level': 'low'}).status_code == 422
        assert c.get(url).json() == {'levels': {'data-flow': 'high'}}
        assert fasanara.progress(store) == {}   # nothing to do with the quiz's progress
        assert c.put(f'{url}/data-flow', json={'level': None}).status_code == 200
        assert c.get(url).json() == {'levels': {}}
    finally:
        main.app.dependency_overrides.clear()
