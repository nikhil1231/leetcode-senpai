import copy
import random
from collections import Counter

import pytest

from server.coding import grade, spec as S, generate, fallback, queue
from tests.fake_store import FakeStore


def response(ex):
    return {'process': {'route': {'verdict': 'met', 'note': 'In order.'}, 'evidence': {'verdict': 'partial', 'note': 'Named it.'},
                        'check': {'verdict': 'missed', 'note': 'Not checked.'}},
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
    assert result['feedback_version'] == 4 and result['improve'] == []
    assert result['score'] == 100 and result['process'] == 50 and result['process_marks']['check']['verdict'] == 'missed'


def test_score_follows_the_verdicts_with_essential_findings_double():
    findings = [{'id': 'a', 'key': True}, {'id': 'b', 'key': True}, {'id': 'c', 'key': False}]
    assert grade.score_of(findings, {'a': 'met', 'b': 'met', 'c': 'met'}) == 100
    assert grade.score_of(findings, {}) == 0
    assert grade.score_of(findings, {'a': 'met', 'b': 'partial', 'c': 'missed'}) == 60    # (2 + 1 + 0) / 5
    assert grade.score_of(findings, {'a': 'missed', 'b': 'missed', 'c': 'met'}) == 20
    assert grade.score_of([], {}) == 0


def test_contradicting_costs_marks_and_missing_the_central_finding_caps_the_score():
    findings = [{'id': 'a', 'key': True}, {'id': 'b', 'key': False}, {'id': 'c', 'key': False}]
    assert grade.score_of(findings, {'a': 'met', 'b': 'met', 'c': 'contradicted'}) == 62       # (2 + 1 - 0.5) / 4, rounded half to even
    assert grade.score_of(findings, {'a': 'contradicted', 'b': 'missed', 'c': 'missed'}) == 0
    assert grade.score_of(findings, {'a': 'missed', 'b': 'met', 'c': 'met'}, central=['a']) == grade.CAP_MISSED
    assert grade.score_of(findings, {'a': 'contradicted', 'b': 'met', 'c': 'met'}, central=['a']) == 25   # (-1 + 1 + 1) / 4, under the cap
    assert grade.score_of(findings, {'a': 'partial', 'b': 'met', 'c': 'met'}, central=['a']) == grade.CAP_PARTIAL
    assert grade.score_of(findings, {'a': 'met', 'b': 'missed', 'c': 'missed'}, central=['a']) == 50   # found it: no cap
    two = [{'id': 'a', 'key': True}, {'id': 'b', 'key': True}]
    assert grade.score_of(two, {'a': 'met', 'b': 'missed'}, central=['a', 'b']) == 50               # half of the cause: capped at 60


def test_central_findings_are_the_cause_of_a_bug_or_the_failure_of_a_walkthrough():
    ex = lambda cat, fs: {'category': cat, 'findings': fs}
    fs = [{'id': 'f1', 'key': True, 'part': 'trace'}, {'id': 'f2', 'key': True, 'part': 'failure'}, {'id': 'f3', 'key': False, 'part': 'failure'}]
    assert S.central(ex('localisation', fs)) == ['f1', 'f2'] and S.central(ex('repair', fs)) == ['f1', 'f2']
    assert S.central(ex('walkthrough', fs)) == ['f2'] and S.central(ex('comprehension', fs)) == []


def test_reasoning_is_the_share_of_working_habits_shown():
    assert grade.process_of({'route': 'met', 'evidence': 'met', 'check': 'met'}) == 100
    assert grade.process_of({'route': 'met', 'evidence': 'partial', 'check': 'missed'}) == 50
    assert grade.process_of({}) == 0


def test_an_exact_output_is_compared_line_by_line():
    assert S.output_verdict('a=1\nb=2', '\na=1  \nb=2\n\n') == ('met', 2, 2)
    assert S.output_verdict('a=1\nb=2\nc=3\nd=4', 'a=1\nb=2\nc=9\nd=9') == ('partial', 2, 4)
    assert S.output_verdict('a=1\nb=2\nc=3', 'a=1\nb=5\nc=4') == ('missed', 1, 3)
    assert S.output_verdict('a=1', '') == ('missed', 0, 1)


def test_the_exact_output_counts_as_an_essential_item_and_is_never_left_to_the_model(monkeypatch):
    ex = {**fallback.pick('reading', 'comprehension'), 'predict': {'entry': 'demo.py', 'expected': 'n=3\nok'}}
    data = response(ex)
    seen = {}
    def ask(area, system, user, **kw):
        seen['prompt'] = user
        kw['check'](data)
        return data, 'm'
    monkeypatch.setattr(grade.model_io, 'ask_json', ask)
    wrong = grade.mark(ex, 'It retries.', [], predicted='n=2\nok')
    assert 'not for you to mark' in seen['prompt'] and 'OBSERVED' not in seen['prompt']
    right = grade.mark(ex, 'It retries.', [], predicted='n=3\nok', attempt={'explanation': 'It retries.', 'hints_used': 1, 'elapsed_sec': 1500})
    assert 'OBSERVED WHILE YOU WORKED' in seen['prompt'] and 'hints used: 1' in seen['prompt'] and 'read-only' in seen['prompt']
    assert right['score'] == 100 and wrong['score'] < 100
    assert right['findings'][-1] == {'id': 'output', 'verdict': 'met', 'met': True, 'note': 'Every line matches what the program prints.'}
    assert [f['verdict'] for f in wrong['findings'] if f['id'] == 'output'] == ['partial']
    assert grade.self_marked(ex, [], 'n=3\nok')['findings'][-1]['verdict'] == 'met'
    assert grade.review(ex)['predict'] == {'entry': 'demo.py', 'expected': 'n=3\nok'}


def test_reading_exercises_have_a_target_time():
    assert S.target_minutes({'mode': 'reading', 'category': 'localisation', 'difficulty': 2}) == 20
    assert S.target_minutes({'mode': 'reading', 'category': 'walkthrough', 'difficulty': 2}) == 35
    assert S.target_minutes({'mode': 'assisted', 'category': 'feature', 'difficulty': 3}) == S.MINUTES[3]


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


@pytest.mark.parametrize('fault', ['missing_finding', 'duplicate_finding', 'boolean_met', 'unknown_verdict', 'missing_habit', 'process_score', 'missing_evidence', 'too_many_takeaways'])
def test_grader_rejects_incomplete_or_ambiguous_results(fault):
    ex = fallback.pick('reading', 'localisation')
    data = response(ex)
    if fault == 'missing_finding': data['findings'].pop()
    if fault == 'duplicate_finding': data['findings'].append(data['findings'][0])
    if fault == 'boolean_met': data['findings'][0] = {'id': data['findings'][0]['id'], 'met': True, 'note': 'x'}
    if fault == 'unknown_verdict': data['findings'][0]['verdict'] = 'mostly'
    if fault == 'missing_habit': del data['process']['check']
    if fault == 'process_score': data['process'] = {'score': 80, 'note': 'x'}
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
