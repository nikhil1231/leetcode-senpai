"""The live system design interview: the board as compact text and what changed on it, the bounded prompt, the
interviewer's moves (silent only on an automatic check-in, skipped when nothing is new, dropped on barge-in), speech
joining your open turn, ink, and the debrief."""
import pytest
from fastapi.testclient import TestClient

from server import auth, llm, main, sd_live as L, sd_live_api as api
from server.tracks import http

BOARD = {'nodes': [{'id': 'a', 'label': 'Client'}, {'id': 'b', 'label': 'App Server', 'name': 'Feed service', 'cfg': {'count': 3, 'shards': 1}},
                   {'id': 'c', 'label': 'Cache (Redis)'}, {'id': 'd', 'label': 'Cache (Redis)'}],
         'edges': [{'from': 'a', 'to': 'b'}, {'from': 'b', 'to': 'c', 'label': 'read-through'}, {'from': 'b', 'to': 'zz'}],
         'notes': '300M DAU\n\n10 feed loads a day'}


# ---- pure ----

def test_the_board_reads_as_short_text_without_ids():
    v = L.board_view(BOARD)
    assert v['components'] == ['Cache (Redis) 1', 'Cache (Redis) 2', 'Client', 'Feed service (App Server; 3x)']
    assert v['connections'] == ['Client -> Feed service', 'Feed service -> Cache (Redis) 1 "read-through"']   # dangling edge dropped
    text = L.board_text(v)
    assert 'Side notes:\n  300M DAU\n  10 feed loads a day' in text and "'a'" not in text
    assert L.board_text(L.board_view({})) == 'The board is empty.'


def test_the_diff_says_what_was_added_and_removed():
    old = L.board_view(BOARD)
    new = L.board_view({**BOARD, 'nodes': BOARD['nodes'][:3] + [{'id': 'q', 'label': 'Message Queue'}], 'ink': 'QPS = 35k'})
    d = L.board_diff(old, new)
    assert 'added components: Cache (Redis); Message Queue' in d and 'removed components: Cache (Redis) 1; Cache (Redis) 2' in d
    assert 'the handwriting changed' in d and L.board_diff(old, old) == ''


def test_speech_joins_your_open_turn_until_the_interviewer_answers():
    ts = L.add_speech([], 'I would start', 1)
    ts = L.add_speech(ts, ' with requirements.', 2)
    assert ts == [{'role': 'you', 'text': 'I would start with requirements.', 'at': 1, 'updated': 2}]
    ts = L.add_speech(ts + [{'role': 'interviewer', 'text': 'Go on.'}], 'OK so', 3)
    assert [t['role'] for t in ts] == ['you', 'interviewer', 'you'] and L.add_speech(ts, '  ', 4) == ts


def test_the_prompt_is_bounded_and_carries_notes_instead_of_old_turns():
    turns = [{'role': 'interviewer' if i % 2 else 'you', 'text': f'turn {i}'} for i in range(30)]
    talk = {'turns': turns, 'notes': 'covered: fan-out', 'minutes': 45, 'seen': {}}
    p = L.prompt(talk, L.board_view(BOARD), {'title': 'Feed', 'prompt': 'Design a feed.', 'followups': ['Celebrity posts?']}, 12, auto=True)
    assert 'turn 29' in p and 'turn 19' not in p and '(20 earlier turns' in p and 'covered: fan-out' in p
    assert 'TIME: 12 of 45' in p and 'optional' in p and '"silent" is allowed' in p and 'added components' in p
    opening = L.prompt({'turns': [], 'prompt': 'a URL shortener'}, {}, None, 0, auto=False)
    assert 'OPEN THE INTERVIEW' in opening and 'a URL shortener' in opening and 'RECENT TURNS' not in opening


def test_silent_is_only_allowed_on_an_automatic_check_in():
    L.check_reply({'kind': 'silent', 'text': ''}, auto=True)
    with pytest.raises(ValueError):
        L.check_reply({'kind': 'silent'}, auto=False)
    with pytest.raises(ValueError):
        L.check_reply({'kind': 'question', 'text': ''}, auto=False)
    assert L.fold_reply({'kind': 'question', 'text': 'Why?', 'notes': ''}, 'old')['notes'] == 'old'


def test_nothing_new_means_no_model_call():
    view = L.board_view(BOARD)
    talk = {'turns': [{'role': 'interviewer', 'text': 'Go on.'}], 'seen': view}
    assert not L.anything_new(talk, view)
    assert L.anything_new({**talk, 'turns': talk['turns'] + [{'role': 'you', 'text': 'hm'}]}, view)
    assert L.anything_new(talk, L.board_view({**BOARD, 'notes': 'new note'}))


def test_strokes_are_cleaned_and_capped():
    strokes, cut = L.clean_strokes([{'c': 'ink', 'w': 3, 'p': [1, 2, 50, 3.7, 4, 50, 9]}, {'p': [1, 2]}, 'junk', {'w': 99, 'p': [0, 0, 0] * 5}], max_points=4)
    assert strokes == [{'c': 'ink', 'w': 3, 'p': [1, 2, 50, 3, 4, 50]}] and cut


# ---- the API ----

WORKED = {'id': 'url-shortener', 'title': 'URL Shortener', 'category': 'Core Services', 'difficulty': 'easy',
          'problem': 'Design a URL shortener like TinyURL or bit.ly.', 'summary': 'Settles on base62 over hash and collide.',
          'requirements': {'functional': ['POST /shorten returns a code'], 'nonFunctional': ['Redirect p99 under 50ms']},
          'capacity': {'assumptions': ['100M new URLs/day'], 'estimates': ['Writes: about 1.2K QPS']},
          'architecture': {'components': {'api': {'name': 'Shortener API'}, 'idgen': {'name': 'Unique ID Generator'}}},
          'tradeoffs': [{'decision': 'Hash vs ID + base62', 'chosen': 'ID + base62', 'rationale': 'No collisions, so no retry loop.'}],
          'interviewFollowUps': [{'question': 'The ID service goes down. What now?', 'answer': ''}]}


def test_a_worked_design_becomes_a_case_whose_reference_is_never_shown_to_the_candidate():
    c = L.worked_case(WORKED)
    assert (c['id'], c['group'], c['worked'], c['summary']) == ('url-shortener', 'Core Services', 'url-shortener', WORKED['problem'])
    assert c['requirements'] == ['POST /shorten returns a code', 'Redirect p99 under 50ms'] and c['scale'] == ['100M new URLs/day']
    assert c['reference']['components'] == ['Shortener API', 'Unique ID Generator'] and 'base62' not in c['summary']
    interview = L.case_brief(c)
    assert 'REFERENCE DESIGN (private' in interview and 'Hash vs ID + base62: ID + base62' in interview
    assert 'No collisions' not in interview and 'never read the list out' in interview
    assert '100M new URLs/day' in interview and 'The ID service goes down' in interview
    debrief = L.debrief_prompt({'turns': [{'role': 'you', 'text': 'hi'}]}, L.board_view({}), c)
    assert 'one good answer, not a mark scheme' in debrief and '(No collisions, so no retry loop.)' in debrief
    assert '100M new URLs/day' not in debrief and 'The ID service goes down' not in debrief
    assert 'REFERENCE' not in L.case_brief({'title': 'Feed', 'prompt': 'Design a feed', 'requirements': ['r']})


def test_every_worked_design_is_a_case_and_replaced_casebook_cases_are_hidden_but_still_work():
    import json, os
    with open(os.path.join(api.WALKTHROUGH, 'index.json')) as f:
        ids = [d['id'] for d in json.load(f)['designs']]
    assert len(ids) >= 27 and list(api.WORKED) == ids
    assert all(c['reference']['decisions'] and c['requirements'] for c in api.WORKED.values())
    assert all(v in api.WORKED for v in api.REPLACED.values())
    assert 'feed' not in api.LISTED and 'rides' in api.LISTED and api.ALL_CASES['feed']['title']


@pytest.fixture
def client(store, monkeypatch):
    monkeypatch.setattr(http, 'get_store', lambda uid: store)
    monkeypatch.setattr(api.model_io, 'available', lambda: True)
    monkeypatch.setattr(llm, 'enabled', lambda *a: True)
    main.app.dependency_overrides[auth.require_user] = lambda: 'alice'
    yield TestClient(main.app)
    main.app.dependency_overrides.clear()


@pytest.fixture
def model(monkeypatch):
    calls, replies = [], []

    def chat(area, system, user, **kw):
        calls.append((area, system, user))
        if 'debrief' in system:
            return '{"summary": "You got to a working fan-out design.", "went_well": ["the split"], "work_on": ["hot keys"], "topics": ["fan-out"], "next_time": "Size it first."}', 'm'
        return (replies.pop(0) if replies else '{"kind": "question", "text": "Where would you start?", "notes": "n1"}'), 'm'
    monkeypatch.setattr(api.model_io, 'chat', chat)
    return calls, replies


def test_an_interview_opens_takes_turns_and_debriefs(client, model):
    calls, replies = model
    r = client.post('/api/system-design/live', json={'case_id': 'feed', 'minutes': 45}).json()
    iid = r['interview']['id']
    assert r['error'] is None and [t['role'] for t in r['interview']['turns']] == ['interviewer']
    assert calls[0][0] == 'sd_interviewer' and 'OPEN THE INTERVIEW' in calls[0][2] and 'notes' not in r['interview']

    # Nothing new on an automatic check-in: no model call at all.
    assert client.post(f'/api/system-design/live/{iid}/turn', json={'auto': True}).json()['move'] is None and len(calls) == 1

    replies.append('{"kind": "silent", "text": "", "notes": "he is sizing it"}')
    out = client.post(f'/api/system-design/live/{iid}/turn', json={'auto': True, 'text': 'So 300M users...', 'board': BOARD}).json()
    assert out['move'] is None and 'AUTO' in calls[1][2] and 'Feed service' in calls[1][2]
    assert [t['role'] for t in out['interview']['turns']] == ['interviewer', 'you']

    replies.append('{"kind": "pushback", "text": "What happens when a celebrity posts?", "notes": "test fan-out"}')
    out = client.post(f'/api/system-design/live/{iid}/turn', json={'text': 'I would fan out on write.'}).json()
    assert out['move'] == {'kind': 'pushback', 'text': 'What happens when a celebrity posts?'}
    last = out['interview']['turns'][-1]
    assert 'Feed service' in last['board'] and 'he is sizing it' in calls[2][2]              # notes carried forward
    assert out['interview']['turns'][-2]['text'] == 'So 300M users... I would fan out on write.'

    done = client.post(f'/api/system-design/live/{iid}/finish', json={'board': BOARD, 'graph': {}}).json()['interview']
    assert done['status'] == 'done' and done['debrief']['topics'] == ['fan-out'] and done['notes'] == 'test fan-out'
    assert client.post(f'/api/system-design/live/{iid}/turn', json={'text': 'more'}).status_code == 409
    listed = client.get('/api/system-design/live').json()
    assert listed['interviews'][0]['summary'].startswith('You got') and listed['available']['interviewer']


def test_your_words_are_kept_when_the_interviewer_fails(client, model, monkeypatch):
    iid = client.post('/api/system-design/live', json={'prompt': 'a URL shortener'}).json()['interview']['id']

    def down(*a, **k):
        raise api.model_io.ModelError('busy')
    monkeypatch.setattr(api.model_io, 'chat', down)
    assert client.post(f'/api/system-design/live/{iid}/turn', json={'text': 'Base62 ids.'}).status_code == 502
    assert client.post(f'/api/system-design/live/{iid}/turn', json={'text': 'And a cache.', 'auto': True}).json()['move'] is None
    turns = client.get(f'/api/system-design/live/{iid}').json()['interview']['turns']
    assert turns[-1] == {**turns[-1], 'role': 'you', 'text': 'Base62 ids. And a cache.'}


def test_a_check_in_overtaken_by_speech_is_dropped(client, model, store, monkeypatch):
    calls, replies = model
    iid = client.post('/api/system-design/live', json={'prompt': 'a URL shortener'}).json()['interview']['id']
    real = api.model_io.chat

    def talk_meanwhile(*a, **k):                                 # you start speaking while the model thinks
        rec = store.get_track_record(api.TRACK, iid)
        rec['turns'] = L.add_speech(rec['turns'], 'actually, wait', 9e12)
        store.put_track_record(api.TRACK, iid, rec, rec['revision'])
        return real(*a, **k)
    monkeypatch.setattr(api.model_io, 'chat', talk_meanwhile)
    out = client.post(f'/api/system-design/live/{iid}/turn', json={'auto': True, 'text': 'hmm'}).json()
    assert out['move'] is None and out['interview']['turns'][-1]['role'] == 'you'


def test_speech_and_ink(client, model, store, monkeypatch):
    iid = client.post('/api/system-design/live', json={'prompt': 'a URL shortener'}).json()['interview']['id']
    monkeypatch.setattr(llm, 'transcribe', lambda audio, fmt, language=None: 'I would use base62')
    said = client.post(f'/api/system-design/live/{iid}/speech', json={'audio': 'AAAA', 'dur': 900}).json()
    assert said['text'] == 'I would use base62' and said['interview']['turns'][-1]['role'] == 'you'

    looks = []
    monkeypatch.setattr(llm, '_raw_look', lambda model, system, prompt, image, mime, schema: looks.append(prompt) or {'description': 'QPS = 4k written'})
    body = {'ink_hash': 'h1', 'ink_png': 'data:image/png;base64,AAAA', 'board': BOARD}
    client.post(f'/api/system-design/live/{iid}/turn', json=body)
    client.post(f'/api/system-design/live/{iid}/turn', json={**body, 'text': 'next'})      # same ink: not read again
    assert len(looks) == 1 and 'Feed service' in looks[0]
    rec = store.get_track_record(api.TRACK, iid)
    assert rec['ink'] == {'hash': 'h1', 'desc': 'QPS = 4k written'} and 'QPS = 4k written' in model[0][-1][2]

    saved = client.put(f'/api/system-design/live/{iid}/board', json={'board': BOARD, 'graph': {'nodes': []}, 'strokes': [{'c': 'ink', 'w': 2, 'p': [1, 2, 50, 3, 4, 60]}]}).json()
    assert saved['ok'] and client.get(f'/api/system-design/live/{iid}').json()['strokes'][0]['p'] == [1, 2, 50, 3, 4, 60]


def test_unavailable_without_a_model(client, monkeypatch):
    monkeypatch.setattr(api.model_io, 'available', lambda: False)
    assert client.post('/api/system-design/live', json={'case_id': 'feed'}).status_code == 503
    assert client.get('/api/system-design/live').json()['available']['interviewer'] is False


def test_a_worked_design_interview_links_its_walkthrough_once_it_exists(client, model):
    lobby = client.get('/api/system-design/live').json()
    shown = {c['id']: c for c in lobby['cases']}
    assert shown['stock-exchange']['group'] == 'Advanced Systems' and shown['stock-exchange']['worked'] == 'stock-exchange'
    assert 'feed' not in shown and shown['seats']['group'] == 'More cases' and shown['seats']['worked'] is None
    iid = client.post('/api/system-design/live', json={'case_id': 'stock-exchange'}).json()['interview']['id']
    assert 'REFERENCE DESIGN (private' in model[0][0][2] and 'Matching Engine' in model[0][0][2]
    got = client.get(f'/api/system-design/live/{iid}').json()
    assert got['worked'] == 'stock-exchange' and got['interview']['title'].startswith('Stock Exchange')
    assert client.get('/api/system-design/live').json()['interviews'][0]['case_id'] == 'stock-exchange'
