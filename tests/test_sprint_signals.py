import asyncio

import pytest

from server import sprint_patterns as P
from server import sprint_signals as S
from tests.fake_store import FakeStore


def test_every_static_signal_is_for_a_real_pattern_and_follows_the_writing_rules():
    rows = S._static()
    assert len(rows) >= 150
    for slug, row in rows.items():
        assert row['pattern'] in P.IDS, slug
        assert 40 <= len(row['signal']) <= S.SIGNAL_LIMIT, slug
        assert '—' not in row['signal'] and '–' not in row['signal'], slug


def test_static_signal_only_for_the_pattern_it_was_written_for():
    assert S.static('two-sum', 'hash')
    assert S.static('two-sum', 'two_pointers') is None
    assert S.static('not-a-problem', 'hash') is None


def test_lookup_prefers_the_reps_own_then_static_then_cached_for_the_same_pattern_and_version():
    store = FakeStore()
    assert S.lookup(store, {'source': 'ai', 'slug': 'ai:1', 'signal': 'own'}) == 'own'
    assert S.lookup(store, {'source': 'library', 'slug': 'two-sum', 'pattern': 'hash'}) == S.static('two-sum', 'hash')
    rep = {'source': 'catalog', 'slug': 'some-problem', 'pattern': 'heap'}
    assert S.lookup(store, rep) is None
    store.put_track_record(S.TRACK, 'some-problem', {'signal': 'k best', 'pattern': 'heap', 'version': S.PROMPT_VERSION})
    assert S.lookup(store, rep) == 'k best'
    assert S.lookup(store, {**rep, 'pattern': 'greedy'}) is None
    store.put_track_record(S.TRACK, 'some-problem', {'signal': 'old', 'pattern': 'heap', 'version': S.PROMPT_VERSION - 1},
                           expected_revision=store.get_track_record(S.TRACK, 'some-problem').get('revision'))
    assert S.lookup(store, rep) is None


def test_statement_text_strips_tags_keeps_lines_and_caps():
    html = '<p>Given an array&nbsp;<code>nums</code>.</p><pre>Input: [1,2]<br>Output: 3</pre>'
    assert S.statement_text(html) == 'Given an array nums.\nInput: [1,2]\nOutput: 3'
    assert len(S.statement_text('<p>' + 'x' * 10_000 + '</p>')) == S.STATEMENT_LIMIT


def test_prompt_names_the_pattern_and_asks_about_the_accepted_alternatives():
    system, user = S.prompt({'slug': 'k-closest', 'title': 'K Closest', 'pattern': 'heap', 'accepted': ['heap', 'math']},
                            'Given points...')
    assert 'Heap / top-k' in user and 'Also accepted as partly right: Math' in user and 'Given points...' in user
    assert 'not the solution' in system
    _, plain = S.prompt({'slug': 'x', 'pattern': 'hash', 'accepted': ['hash']}, '')
    assert 'Also accepted' not in plain and 'statement unavailable' in plain


def test_parse_cleans_and_rejects():
    assert S.parse({'signal': '  Sorted\n input — pairs.  '}) == 'Sorted input ,  pairs.'.replace(' ,  ', ', ')
    with pytest.raises(ValueError):
        S.parse({'signal': ''})
    with pytest.raises(ValueError):
        S.parse({'signal': 'x' * (S.SIGNAL_LIMIT + 1)})


def test_kick_skips_ai_reps_known_signals_and_no_model(monkeypatch):
    store = FakeStore()
    monkeypatch.setattr(S, 'available', lambda: True)
    assert not S.kick('u', store, {'source': 'ai', 'slug': 'ai:1', 'pattern': 'hash'})
    assert not S.kick('u', store, {'source': 'library', 'slug': 'two-sum', 'pattern': 'hash'})
    monkeypatch.setattr(S, 'available', lambda: False)
    assert not S.kick('u', store, {'source': 'catalog', 'slug': 'x', 'pattern': 'heap'})


def test_kick_then_wait_writes_and_caches_the_signal(monkeypatch):
    store = FakeStore()
    monkeypatch.setattr(S, 'available', lambda: True)
    monkeypatch.setattr(S, 'get_store', lambda uid: store)

    async def statement(store_, slug, lc=None):
        return '<p>Return the k largest values.</p>'

    async def ask(area, system, user, **kw):
        assert area == S.AREA and 'k largest' in user
        return {'signal': 'The k largest values points at a heap of size k.'}, 'model-x'

    monkeypatch.setattr(S.sprint_catalog, 'statement', statement)
    monkeypatch.setattr(S.model_io, 'aask_json', ask)
    rep = {'source': 'catalog', 'slug': 'top-k', 'pattern': 'heap', 'accepted': ['heap']}

    async def run():
        assert S.kick('u', store, rep)
        assert S.pending('u', 'top-k')
        assert not S.kick('u', store, rep)
        return await S.wait('u', store, rep, timeout=5)

    assert asyncio.run(run()) == 'The k largest values points at a heap of size k.'
    rec = store.get_track_record(S.TRACK, 'top-k')
    assert rec['pattern'] == 'heap' and rec['version'] == S.PROMPT_VERSION and rec['model'] == 'model-x'
    assert not S.pending('u', 'top-k')
