"""The local Premium judge: the pure rules (spec), the sandboxed harness (judge), and generation's checks (build), with
hand-written model replies so no model is called."""
import pytest

from server.coding import model_io
from server.premium import generate, judge, spec as S

REF = '''class Solution:
    def minMeetingRooms(self, intervals: List[List[int]]) -> int:
        ev = sorted([(s, 1) for s, e in intervals] + [(e, -1) for s, e in intervals])
        cur = best = 0
        for _, d in ev:
            cur += d
            best = max(best, cur)
        return best


def generate_cases():
    small = [[[]], [[[1, 2]]], [[[1, 5], [5, 9]]]]
    for _ in range(20):
        small.append([[sorted(random.sample(range(30), 2)) for _ in range(random.randint(1, 6))]])
    return {"small": small, "large": [[[[i, i + 50] for i in range(0, 4000, 3)]]]}
'''
BRUTE = '''class Solution:
    def minMeetingRooms(self, intervals):
        return max([sum(s <= t < e for s, e in intervals) for t in range(0, 5000)] or [0])
'''
STARTER = 'class Solution:\n    def minMeetingRooms(self, intervals: List[List[int]]) -> int:\n        '
META = {'supported': True, 'kind': 'function', 'method': 'minMeetingRooms', 'compare': 'exact', 'output': 'return',
        'params': [{'name': 'intervals', 'type': 'List[List[int]]'}],
        'examples': [{'args': [[[0, 30], [5, 10], [15, 20]]], 'expected': 2}, {'args': [[[7, 10], [2, 4]]], 'expected': 1}]}
PROBLEM = {'slug': 'meeting-rooms-ii', 'paid_only': True, 'starter_code': STARTER, 'editor_lang': 'python3',
           'content_html': '<p>Rooms</p>', 'snippets': {'python3': STARTER}}


# ---- spec (pure) --------------------------------------------------------------------------------------------------------
def test_applies_to_premium_python_problems_only():
    assert S.applies({'paid_only': True})
    assert not S.applies({'paid_only': True}, premium=True)
    assert not S.applies({'paid_only': False})
    assert not S.applies({'paid_only': True, 'source': 'custom'})
    assert not S.applies({'paid_only': True, 'editor_lang': 'mysql'})


def test_overlay_fills_gaps_without_touching_what_is_stored():
    p = {'slug': 'graph-valid-tree', 'paid_only': True, 'snippets': {'java': 'class Solution {}'}, 'content_html': None}
    rec = {'status': 'ready', 'starter': 'class Solution:\n    def validTree(self, n, edges): pass\n',
           'statement_html': '<p>x</p>', 'examples': ['5\n[[0,1]]']}
    out = S.overlay(p, rec)
    assert out['snippets'] == {'python3': rec['starter']} and out['starter_code'] == rec['starter']
    assert out['question_id'] == 'local' and out['content_html'] == '<p>x</p>' and out['example_testcases'] == ['5\n[[0,1]]']
    assert p['snippets'] == {'java': 'class Solution {}'}
    assert S.overlay(p, {'status': 'failed'})['starter_code'] is None


def test_signature_reads_function_and_design_starters():
    assert S.signature(STARTER) == {'kind': 'function', 'method': 'minMeetingRooms',
                                    'params': [{'name': 'intervals', 'type': 'List[List[int]]'}]}
    design = 'class HitCounter:\n\n    def __init__(self):\n        \n\n    def hit(self, timestamp: int) -> None:\n        \n'
    assert S.signature(design) == {'kind': 'design', 'method': 'HitCounter', 'params': []}
    assert S.signature('not python (') is None


def test_parse_input_is_leetcodes_test_box():
    assert S.parse_input('5\n[[0,1]]\n\n1\n[]', 2) == ([[5, [[0, 1]]], [1, []]], None)
    assert S.parse_input('5\n[[0,1]]\n1', 2)[1].startswith('Each case is 2 lines')
    assert 'double quotes' in S.parse_input("['a']", 1)[1]
    assert S.parse_input('  ', 1)[1].startswith('The test input is empty')


@pytest.mark.parametrize('out,exp,mode,ok', [
    ([1, 2], [1, 2], 'exact', True), ([2, 1], [1, 2], 'exact', False), ([2, 1], [1, 2], 'unordered', True),
    ([[2, 1], [3]], [[3], [1, 2]], 'unordered', False), ([[2, 1], [3]], [[3], [1, 2]], 'unordered_deep', True),
    (0.3333333, 1 / 3, 'float', True), (0.34, 1 / 3, 'float', False), (True, 1, 'float', False)])
def test_same(out, exp, mode, ok):
    assert S.same(out, exp, mode) is ok


def test_budget_is_bounded():
    assert S.budget(0) == S.BUDGET_SEC[0] and S.budget(0.5) == 4.0 and S.budget(100) == S.BUDGET_SEC[1]


def test_submit_view_names_the_first_failing_case():
    cases = [[[1]], [[2]], [[3]]]
    res = {'rows': [{'output': 1, 'ms': 1}, {'output': 5, 'ms': 1}]}
    v = S.submit_view(cases, res, [1, 2, 3], [True, False])
    assert v['status'] == 'Wrong Answer' and v['correct'] == 1 and v['total'] == 3
    assert (v['input'], v['output'], v['expected']) == ('[2]', '5', '2')
    v = S.submit_view(cases, {'rows': [{'output': 1}, {'error': 'Line 3 in f: KeyError: 2'}]}, [1, 2, 3], [True, False])
    assert v['status'] == 'Runtime Error' and v['error'].startswith('Line 3') and v['expected'] is None
    assert S.submit_view(cases, {'rows': [{'output': 1}]}, [1, 2, 3], [True], timed_out=True)['status'] == 'Time Limit Exceeded'
    assert S.submit_view(cases, {'compile_error': 'Line 1: SyntaxError: x', 'rows': []}, [1, 2, 3], [])['status'] == 'Compile Error'


def test_public_never_carries_the_answers():
    rec = {'status': 'ready', 'reference': 'x', 'small': [1], 'large': [1], 'visible': [1], 'counts': {'small': 1}}
    assert set(S.public(rec)) == {'status', 'error', 'reason', 'counts', 'made_at', 'model'}


# ---- the sandboxed harness ---------------------------------------------------------------------------------------------
def _rec():
    return {'kind': 'function', 'method': 'minMeetingRooms', 'params': META['params'], 'compare': 'exact', 'reference': REF,
            'budget_sec': 2, 'visible': [{'args': e['args'], 'expected': e['expected']} for e in META['examples']],
            'small': [{'args': [[[1, 2], [1, 3]]], 'expected': 2}], 'large': []}


@pytest.mark.parametrize('code,status', [
    (REF, 'Accepted'),
    ('class Solution:\n    def minMeetingRooms(self, intervals):\n        return len(intervals)\n', 'Wrong Answer'),
    ('class Solution:\n    def minMeetingRooms(self, intervals):\n        return intervals[9]\n', 'Runtime Error'),
    ('class Solution:\n    def minMeetingRooms(self, intervals)\n', 'Compile Error'),
    ('class Solution:\n    def minMeetingRooms(self, intervals):\n        while True: pass\n', 'Time Limit Exceeded'),
    ('import socket\nclass Solution:\n    def minMeetingRooms(self, intervals):\n        socket.socket()\n', 'Runtime Error'),
])
def test_submit_verdicts(code, status):
    assert judge.submit(_rec(), code)['status'] == status


def test_run_compares_with_the_reference_on_your_input():
    rec = _rec()
    out = judge.run(rec, 'class Solution:\n    def minMeetingRooms(self, intervals):\n        print("hi")\n        return 1\n',
                    [[[[1, 4], [2, 3]]], [[[1, 2]]]])
    cases = out['result']['cases']
    assert [c['ok'] for c in cases] == [False, True] and cases[0]['expected'] == '2' and cases[0]['stdout'] == 'hi\n'
    assert not judge.run(rec, REF, [['not intervals']])['ok']


def test_nodes_and_design_classes_round_trip():
    tree = {'kind': 'function', 'method': 'f', 'params': [{'name': 'root', 'type': 'Optional[TreeNode]'}]}
    code = 'class Solution:\n    def f(self, root):\n        root.left, root.right = root.right, root.left\n        return root\n'
    assert judge.execute(tree, code, 'solve', [[[1, 2, 3, None, 4]]])['rows'][0]['output'] == [1, 3, 2, None, None, None, 4]
    lists = {'kind': 'function', 'method': 'f', 'params': [{'name': 'lists', 'type': 'List[Optional[ListNode]]'}]}
    code = 'class Solution:\n    def f(self, lists):\n        return lists[1]\n'
    assert judge.execute(lists, code, 'solve', [[[[1], [2, 3]]]])['rows'][0]['output'] == [2, 3]
    design = {'kind': 'design'}
    code = ('class Avg:\n    def __init__(self, k):\n        self.q = deque(maxlen=k)\n'
            '    def next(self, v):\n        self.q.append(v)\n        return sum(self.q) / len(self.q)\n')
    assert judge.execute(design, code, 'solve', [[['Avg', 'next', 'next', 'next'], [[2], [1], [3], [5]]]])['rows'][0]['output'] \
        == [None, 1.0, 2.0, 4.0]


def test_in_place_output_and_checker():
    inplace = {'kind': 'function', 'method': 'f', 'params': [{'name': 'a', 'type': 'List[int]'}], 'output': 'arg:0',
               'compare': 'exact'}
    assert judge.execute(inplace, 'class Solution:\n    def f(self, a):\n        a.sort()\n', 'solve', [[[3, 1, 2]]])['rows'][0]['output'] == [1, 2, 3]
    rec = {'kind': 'function', 'method': 'f', 'params': [{'name': 'n', 'type': 'int'}], 'compare': 'check',
           'reference': 'class Solution:\n    def f(self, n):\n        return list(range(n))\n\ndef check(args, output, expected):\n'
                        '    return sorted(output) == sorted(expected)\n',
           'visible': [{'args': [3], 'expected': [0, 1, 2]}], 'small': [], 'large': []}
    assert judge.submit(rec, 'class Solution:\n    def f(self, n):\n        return list(range(n))[::-1]\n')['status'] == 'Accepted'
    assert judge.submit(rec, 'class Solution:\n    def f(self, n):\n        return [0] * n\n')['status'] == 'Wrong Answer'


# ---- generation's checks (no model) ------------------------------------------------------------------------------------
def test_build_proves_and_stores_the_reference_answers():
    rec = generate.build(PROBLEM, META, {'REFERENCE': REF, 'BRUTE': BRUTE}, S.signature(STARTER))
    assert rec['status'] == 'ready' and rec['counts']['visible'] == 2 and rec['counts']['small'] == 23 and rec['counts']['large'] == 1
    assert rec['examples'] == ['[[0,30],[5,10],[15,20]]', '[[7,10],[2,4]]'] and 'starter' not in rec
    assert judge.submit(rec, BRUTE)['status'] in ('Accepted', 'Time Limit Exceeded')


def test_build_rejects_a_reference_that_misses_the_examples_or_a_disagreeing_brute():
    wrong = {**META, 'examples': [{'args': [[[0, 30], [5, 10]]], 'expected': 3}]}
    with pytest.raises(model_io.ModelError, match='examples'):
        generate.build(PROBLEM, wrong, {'REFERENCE': REF, 'BRUTE': BRUTE}, S.signature(STARTER))
    off = 'class Solution:\n    def minMeetingRooms(self, intervals):\n        return min(len(intervals), 2)\n'
    with pytest.raises(model_io.ModelError, match='disagree'):
        generate.build(PROBLEM, META, {'REFERENCE': REF, 'BRUTE': off}, S.signature(STARTER))


def test_unsupported_and_parse():
    meta, blocks = generate.parse('<<<META>>>\n{"supported": false, "reason": "multithreaded"}\n<<<END>>>\n')
    assert generate.build(PROBLEM, meta, blocks, None) == {'status': 'unsupported', 'reason': 'multithreaded'}
    with pytest.raises(model_io.ModelError):
        generate.parse('no blocks here')


def test_a_failed_rewrite_keeps_the_tests_that_worked():
    from tests.fake_store import FakeStore
    store = FakeStore('u')
    generate.save(store, 'x', {'status': 'ready', 'reference': 'r', 'counts': {'small': 1}})
    generate.save(store, 'x', {'status': 'failed', 'error': 'model said no'})
    rec = store.get_track_record(generate.TRACK, 'x')
    assert rec['status'] == 'ready' and rec['reference'] == 'r' and rec['rewrite_error'] == 'model said no'
    generate.save(store, 'y', {'status': 'failed', 'error': 'e'})
    assert store.get_track_record(generate.TRACK, 'y')['status'] == 'failed'
