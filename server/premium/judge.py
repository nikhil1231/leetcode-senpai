"""Running code for the local Premium judge in the Python sandbox (coding/sandbox.py, script mode with harness.py).
The reference solution and the hidden cases stay on the server; a Run's expected answers come from running the
reference on the same input, as LeetCode's Run does."""
import json
from pathlib import Path

from ..coding import sandbox
from . import spec as S

HARNESS = (Path(__file__).parent / 'harness.py').read_text()
WALL_PAD = 3       # past the time budget, before the sandbox's 15 CPU seconds end it as a crash


def execute(rec, code, mode, cases, budget=None, **extra):
    """-> the harness's result for `mode`, or {'error', 'timed_out'} when the process itself failed. Blocking."""
    job = {'mode': mode, 'kind': rec.get('kind'), 'method': rec.get('method'), 'params': rec.get('params'),
           'output': rec.get('output') or 'return', 'driver': rec.get('driver') or '', 'cases': cases,
           'budget_sec': budget or S.BUDGET_SEC[1], **extra}
    files = {'_job.json': json.dumps(job), 'solution.py': code, '_harness.py': HARNESS}
    wall = min(sandbox.WALL_SEC, (budget or S.BUDGET_SEC[1]) + WALL_PAD)
    got = sandbox.run_script(files, '_harness.py', wall=wall)
    res = got.get('result')
    if got['timed_out']:
        return {**(res or {}), 'timed_out': True, 'rows': (res or {}).get('rows') or []}
    if not isinstance(res, dict):
        return {'error': got.get('error') or 'The run crashed (out of memory, or killed by a limit)', 'rows': [],
                'tail': got.get('tail', '')}
    if res.get('error') and not res.get('rows'):
        return {**res, 'rows': []}
    return res


def outputs(rec, code, cases, budget=None):
    """The outputs of `code` on `cases`, or raise ValueError naming what went wrong (for the reference and validation)."""
    res = execute(rec, code, 'solve', cases, budget)
    rows = res.get('rows') or []
    if res.get('compile_error') or res.get('error') or res.get('timed_out'):
        raise ValueError(res.get('compile_error') or res.get('error') or 'timed out')
    bad = next((r for r in rows if r.get('error') or r.get('tle')), None)
    if bad or len(rows) != len(cases):
        raise ValueError((bad or {}).get('error') or 'ran out of time' if bad else 'stopped early')
    return [r['output'] for r in rows], res.get('seconds') or 0


def verdicts(rec, cases, result, expected):
    """Pass/fail for each row the run produced, in order; a row with no output (it raised) fails."""
    rows = result.get('rows') or []
    done = [i for i, r in enumerate(rows) if 'output' in r]
    ok = [False] * len(rows)
    if not done:
        return ok
    if rec.get('compare') == 'check':
        got = execute(rec, rec['reference'], 'check', [cases[i] for i in done], outputs=[rows[i]['output'] for i in done],
                      expected=[expected[i] for i in done])
        marks = got.get('ok')
        if not isinstance(marks, list) or len(marks) != len(done):
            raise ValueError(f"The checker failed: {got.get('error') or 'no verdicts'}")
    else:
        marks = [S.same(rows[i]['output'], expected[i], rec.get('compare')) for i in done]
    for i, m in zip(done, marks):
        ok[i] = bool(m)
    return ok


def _crash_row(res):
    """A process that died (memory, a limit) reads as a runtime error on the case it was on."""
    if res.get('error') and not res.get('compile_error') and not res.get('timed_out'):
        return {**res, 'rows': [*(res.get('rows') or []), {'error': res['error'], 'stdout': ''}]}
    return res


def run(rec, code, cases):
    """The Run button: the reference answers the same cases, then the code is compared with it."""
    try:
        expected, _ = outputs(rec, rec['reference'], cases)
    except ValueError as e:
        return {'ok': False, 'error': f'These inputs break the reference solution ({str(e)[:300]}). Check they meet the constraints.'}
    res = execute(rec, code, 'solve', cases, S.BUDGET_SEC[1])
    res = _crash_row(res)
    try:
        ok = verdicts(rec, cases, res, expected)
    except ValueError as e:
        return {'ok': False, 'error': str(e)}
    return {'ok': True, 'result': S.run_view(cases, res, expected, ok, res.get('timed_out'))}


def suite(rec):
    """Every stored case in order (examples, then small, then large) with its expected answer."""
    cases, expected = [], []
    for part in ('visible', 'small', 'large'):
        for c in rec.get(part) or []:
            cases.append(c['args'])
            expected.append(c['expected'])
    return cases, expected


def submit(rec, code):
    cases, expected = suite(rec)
    res = execute(rec, code, 'solve', cases, rec.get('budget_sec') or S.BUDGET_SEC[1])
    res = _crash_row(res)
    ok = verdicts(rec, cases, res, expected)
    return S.submit_view(cases, res, expected, ok, res.get('timed_out'))
