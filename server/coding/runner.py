"""Running an exercise's tests: the visible ones for the learner's Run button, and everything at submission and validation.
Visible tests live in the exercise's files; hidden tests exist only in the stored exercise and are added to the sandbox
directory for a run, never sent anywhere."""
import difflib

from . import sandbox, spec as S


def modules(tests):
    return sorted(p[:-3].replace('/', '.') for p in tests if p.endswith('.py') and not p.endswith('__init__.py'))


def overlay(ex, learner=None, fixed=False):
    """The repository to run: the original files, with the learner's edits (editable files only) or the reference fix."""
    files = dict(ex['files'])
    if fixed:
        files.update(ex.get('reference_fix') or {})
    for p, code in (learner or {}).items():
        if p in (ex.get('editable') or []) and isinstance(code, str) and len(code) <= S.MAX_FILE_BYTES:
            files[p] = code
    return files


def _run(ex, files, tests, hidden=None):
    if ex.get('language') == 'java':
        from . import java_sandbox
        result = java_sandbox.run_tests(files, tests, hidden=hidden)
    elif ex.get('language', 'python') != 'python':
        raise sandbox.SandboxError('Only Python and Java execution is supported')
    else:
        result = sandbox.run_tests(files, modules(tests), hidden=hidden)
    if result.get('loaderror') or result.get('timed_out') or result.get('crashed') or not result.get('rows'):
        result['rows'] = [*(result.get('rows') or []), {'id': 'runner.execution', 'status': 'error',
                         'message': result.get('loaderror') or ('Test run timed out' if result.get('timed_out') else 'Test run did not finish')}]
    return result


def run_visible(ex, learner=None):
    return _run(ex, overlay(ex, learner), ex['visible_tests'])


def run_hidden(ex, learner=None, fixed=False):
    return _run(ex, overlay(ex, learner, fixed), ex['hidden_tests'], hidden=ex['hidden_tests'])


def run_own(ex, learner, against):
    """Your own test against the code you were given ('original'), your edits ('yours') or the reference fix ('fix').
    Only your test runs, so a test that does not compile never breaks the exercise's own tests."""
    path = (S.own_test(ex) or (None,))[0]
    code = (learner or {}).get(path)
    if not path or not isinstance(code, str):
        raise sandbox.SandboxError('There is no test of yours to run')
    files = overlay(ex, learner if against == 'yours' else None, fixed=against == 'fix')
    files[path] = code
    return _run(ex, files, {path: code})


def ran(result):
    """A sandbox summary, or an empty one when the run never got as far as the tests (it did not compile, or timed out)."""
    if result.get('loaderror') or result.get('timed_out') or result.get('crashed'):
        return {'passed': 0, 'total': 0, 'failed': []}
    return sandbox.summary(result)


def learner_rows(result, keep_messages=True):
    """Rows safe to send to the learner. Hidden-test messages stay server-side until the review."""
    return [{'id': r['id'].split('.', 1)[-1], 'status': r['status'], 'message': r['message'] if keep_messages else ''} for r in result.get('rows') or []]


def unified(ex, learner, fixed=False):
    """Unified diff of the original sources against the learner's edits (or the reference fix)."""
    after = overlay(ex, learner, fixed)
    out = []
    for p in sorted(ex.get('editable') or []):
        a, b = ex['files'][p], after.get(p, ex['files'][p])
        if a != b:
            out += difflib.unified_diff(a.splitlines(True), b.splitlines(True), f'a/{p}', f'b/{p}', n=3)
    return ''.join(out)[:20_000]


def check_exercise(ex):
    """Validation by running it: the repository imports, the baseline works, the bug reproduces, the reference fix passes
    everything, and the results are the same twice. -> list of {name, ok, detail}."""
    checks = []

    def add(name, ok, detail=''):
        checks.append({'name': name, 'ok': bool(ok), 'detail': '' if ok else detail})
        return ok
    base_v, base_h = run_visible(ex), run_hidden(ex)
    for label, r in (('visible', base_v), ('hidden', base_h)):
        add(f'{label} tests load and finish', not r.get('loaderror') and not r['timed_out'] and not r['crashed'] and r['rows'],
            r.get('loaderror') or ('timed out' if r['timed_out'] else 'no results' if not r['rows'] else ''))
    if not all(c['ok'] for c in checks):
        return checks
    sv, sh = sandbox.summary(base_v), sandbox.summary(base_h)
    add('baseline works', sv['passed'] >= 1, f"visible {sv['passed']}/{sv['total']} pass")
    add('the bug reproduces in the visible tests', sv['failed'], 'no visible test fails on the buggy code')
    add('hidden tests catch the bug', sh['failed'], 'no hidden test fails on the buggy code')
    add('at least two hidden tests', sh['total'] >= 2, f"{sh['total']} hidden")
    fv = run_visible({**ex, 'files': overlay(ex, fixed=True)})
    fh = run_hidden(ex, fixed=True)
    fvs, fhs = sandbox.summary(fv), sandbox.summary(fh)
    add('the reference fix passes the visible tests', fvs['total'] and not fvs['failed'] and not fv['timed_out'], ', '.join(fvs['failed'][:3]))
    add('the reference fix passes the hidden tests', fhs['total'] and not fhs['failed'] and not fh['timed_out'], ', '.join(fhs['failed'][:3]))
    plan = ex.get('assistant_plan') or {}
    if plan.get('flawed_files'):
        bad = {**ex, 'reference_fix': plan['flawed_files']}
        flaw_v, flaw_h = sandbox.summary(run_visible({**ex, 'files': overlay(bad, fixed=True)})), sandbox.summary(run_hidden(bad, fixed=True))
        if plan['kind'] == 'invented-api':
            add('the flawed patch breaks when run', flaw_v['failed'] or flaw_h['failed'], 'the flawed patch runs cleanly')
        else:
            add('the flawed patch passes the visible tests', not flaw_v['failed'], ', '.join(flaw_v['failed'][:3]))
            add('the flawed patch fails a hidden test', flaw_h['failed'], 'the flawed patch passes everything')
    again = sandbox.summary(run_visible(ex))
    add('results are repeatable', again == sv, 'the buggy code gave different results twice')
    return checks


PROBE = '''import contextlib
import io
import runpy
import unittest


class Output(unittest.TestCase):
    def test_output(self):
        buf = io.StringIO()
        with contextlib.redirect_stdout(buf):
            runpy.run_path({entry!r}, run_name='__main__')
        raise AssertionError('<<' 'OUT>>' + buf.getvalue() + '<<' 'END>>')   # split, so the traceback's source line has no marker
'''


def run_program(ex):
    """What the exercise's predict program prints, run in the sandbox like the tests. -> {output, error}. Python runs it
    through a one-off probe test (so the same audit hook applies); Java runs its main method under the test policy."""
    entry = (ex.get('predict') or {}).get('entry')
    if not entry or entry not in ex['files']:
        return {'output': '', 'error': 'There is no program to run'}
    if ex.get('language') == 'java':
        from . import java_sandbox
        r = java_sandbox.run_main(ex['files'], entry)
        return {'output': r['output'], 'error': 'timed out' if r['timed_out'] else r['error']}
    if ex.get('language') != 'python':
        return {'output': '', 'error': 'Only Python and Java programs can be run'}
    r = sandbox.run_tests(ex['files'], ['cp_output_probe'], hidden={'cp_output_probe.py': PROBE.format(entry=entry)})
    row = next(iter(r.get('rows') or []), None)
    found = row and row['status'] == 'failed' and '<<OUT>>' in row['message'] and '<<END>>' in row['message']
    if not found:
        return {'output': '', 'error': 'timed out' if r.get('timed_out') else (row or {}).get('message') or r.get('loaderror') or 'the program did not finish'}
    msg = row['message']
    return {'output': msg[msg.index('<<OUT>>') + 7:msg.rindex('<<END>>')], 'error': ''}


def check_program(ex):
    """Validation of an exact-output question: the program runs, prints a short answer, and prints the same twice.
    -> (expected output or None, checks)."""
    first, second = run_program(ex), run_program(ex)
    lines = S.output_lines(first['output'])
    checks = [
        {'name': 'the program runs', 'ok': not first['error'], 'detail': first['error'][:300]},
        {'name': 'the program prints a short answer', 'ok': 0 < len(lines) <= S.MAX_OUTPUT_LINES and len(first['output']) <= S.MAX_OUTPUT_CHARS,
         'detail': f"{len(lines)} lines, {len(first['output'])} characters"},
        {'name': 'the output is repeatable', 'ok': first['output'] == second['output'], 'detail': 'two runs printed different output'},
    ]
    for c in checks:
        if c['ok']:
            c['detail'] = ''
    return ('\n'.join(lines) if all(c['ok'] for c in checks) else None), checks
