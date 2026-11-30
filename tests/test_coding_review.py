import copy
import random
from collections import Counter

import pytest

from server.coding import grade, spec as S, generate, fallback, queue
from tests.fake_store import FakeStore


def response(ex):
    return {'reasoning': {'score': 80, 'note': 'Traced the condition.'},
            'findings': [{'id': f['id'], 'verdict': 'met', 'note': 'Covered.'} for f in ex['findings']],
            'takeaways': [{'principle': 'State the invariant.', 'evidence': 'Compared the limit.', 'next_time': 'Check below, at and above the boundary.'}],
            'strengths': [], 'misconceptions': [], 'omissions': [], 'communication': [], 'summary': 'Found the cause.'}


def test_mark_preserves_structured_coaching(monkeypatch):
    ex = fallback.pick('reading', 'localisation')
    data = response(ex)
    def ask(*args, **kw):
        kw['check'](data)
        return data, 'test-model'
    monkeypatch.setattr(grade.model_io, 'ask_json', ask)
    result = grade.mark(ex, 'The condition is wrong.', [])
    assert result['takeaways'] == data['takeaways']
    assert result['feedback_version'] == 3 and result['improve'] == []
    assert result['score'] == 100 and result['process'] == 80


def test_score_follows_the_verdicts_with_essential_findings_double():
    findings = [{'id': 'a', 'key': True}, {'id': 'b', 'key': True}, {'id': 'c', 'key': False}]
    assert grade.score_of(findings, {'a': 'met', 'b': 'met', 'c': 'met'}) == 100
    assert grade.score_of(findings, {}) == 0
    assert grade.score_of(findings, {'a': 'met', 'b': 'partial', 'c': 'missed'}) == 60    # (2 + 1 + 0) / 5
    assert grade.score_of(findings, {'a': 'missed', 'b': 'missed', 'c': 'met'}) == 20
    assert grade.score_of([], {}) == 0


def test_partial_verdicts_score_half_and_are_not_met(monkeypatch):
    ex = fallback.pick('reading', 'localisation')
    data = response(ex)
    for f in data['findings']:
        f['verdict'] = 'partial'
    monkeypatch.setattr(grade.model_io, 'ask_json', lambda *a, **kw: (kw['check'](data), (data, 'm'))[1])
    result = grade.mark(ex, 'Something near the cause.', [])
    assert result['score'] == 50
    assert {f['verdict'] for f in result['findings']} == {'partial'} and not any(f['met'] for f in result['findings'])


def test_self_marking_uses_the_same_score():
    ex = fallback.pick('reading', 'localisation')
    first = ex['findings'][0]['id']
    marked = grade.self_marked(ex, [first])
    assert marked['score'] == grade.score_of(ex['findings'], {first: 'met'})
    assert [f['verdict'] for f in marked['findings']][0] == 'met'


@pytest.mark.parametrize('fault', ['missing_finding', 'duplicate_finding', 'boolean_met', 'unknown_verdict', 'nan_score', 'missing_evidence', 'too_many_takeaways'])
def test_grader_rejects_incomplete_or_ambiguous_results(fault):
    ex = fallback.pick('reading', 'localisation')
    data = response(ex)
    if fault == 'missing_finding': data['findings'].pop()
    if fault == 'duplicate_finding': data['findings'].append(data['findings'][0])
    if fault == 'boolean_met': data['findings'][0] = {'id': data['findings'][0]['id'], 'met': True, 'note': 'x'}
    if fault == 'unknown_verdict': data['findings'][0]['verdict'] = 'mostly'
    if fault == 'nan_score': data['reasoning']['score'] = float('nan')
    if fault == 'missing_evidence': del data['takeaways'][0]['evidence']
    if fault == 'too_many_takeaways': data['takeaways'] *= 3
    with pytest.raises(grade.model_io.ModelError):
        grade._check(ex)(data)


def test_language_balance_and_execution_subset():
    for executable, expected in [(False, {'java': 28, 'python': 10, 'go': 1, 'typescript': 1}),
                                 (True, {'java': 28, 'python': 10})]:
        records = []
        for _ in range(sum(expected.values())):
            deficit = S.language_deficits(records, executable)
            records.append({'language': max(deficit, key=deficit.get), 'category': 'repair' if executable else 'comprehension'})
        assert Counter(r['language'] for r in records) == expected
    for i in range(100):
        for mode in S.MODES:
            chosen = S.choose([], mode, random.Random(i), executable=True, category='repair' if mode == 'reading' else 'feature')
            assert chosen['language'] in ('java', 'python')


def test_java_prompt_uses_java_tests_and_typescript_reading():
    spec = S.choose([], 'reading', category='repair', executable=True)
    prompt = generate.build_prompt({**spec, 'language': 'java'})
    assert 'public static void testDescriptiveName()' in prompt
    assert 'tests/VisibleTest.java' in prompt and 'tests/HiddenTest.java' in prompt
    assert 'unittest' not in prompt and 'Python 3' not in prompt
    assert 'TypeScript' not in prompt
    assert S.LANGUAGES['typescript'] == ('ts', 'tsx')


def test_ready_queue_prefers_underrepresented_language():
    store = FakeStore('review-test')
    template = fallback.pick('reading', 'comprehension')
    for lang in ('python', 'java'):
        ex = {**copy.deepcopy(template), 'id': lang, 'status': 'ready', 'language': lang, 'difficulty': 2}
        store.put_track_record(queue.EX, lang, ex)
    chosen = queue.take(store, 'reading', 'comprehension')
    assert chosen['language'] == 'java'
