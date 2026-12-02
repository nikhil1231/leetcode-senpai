"""Pure rules for the local Premium judge: which problems it takes, the method a starter declares, the test box's
LeetCode format, how an answer is compared, and the editor's result shapes (leetcode.run_code / submit_code). No I/O,
no model calls."""
import ast
import json
import math
import secrets
import time

VERSION = 1                 # of the generation prompt and record shape; a record keeps the version it was made with
LANG = 'python3'
COMPARE = ('exact', 'unordered', 'unordered_deep', 'float', 'check')
KINDS = ('function', 'design')
MAX_CASES = {'visible': 8, 'small': 60, 'large': 6}
MAX_CASE_BYTES = 400_000    # one stored case, as JSON
MAX_SUITE_BYTES = 700_000   # every stored case together (a Firestore document is at most 1 MiB)
BUDGET_SEC = (2.0, 10.0)    # a Submit's time limit: 8 times the reference's, inside these bounds
FLOAT_TOL = 1e-5


def applies(p, premium=False):
    """Whether this problem is judged here: LeetCode Premium, while the account has no Premium (config), and not one of
    the custom questions, which have their own judge."""
    p = p or {}
    return bool(p.get('paid_only')) and not premium and p.get('source') != 'custom' \
        and (p.get('editor_lang') or LANG) == LANG


def ready(rec):
    return bool(rec) and rec.get('status') == 'ready'


def overlay(p, rec):
    """The problem as the editor sees it while it is judged here: Python only, and what generation supplied where the
    stored problem has nothing (a starter, a statement, examples). The stored problem itself is never changed."""
    snippets = dict(p.get('snippets') or {})
    starter = snippets.get(LANG) or (p.get('starter_code') if (p.get('editor_lang') or LANG) == LANG else None)
    rec = rec if ready(rec) else {}
    starter = starter or rec.get('starter')
    out = {**p, 'local_judge': True, 'editor_lang': LANG, 'question_id': p.get('question_id') or 'local',
           'snippets': {LANG: starter} if starter else {}, 'starter_code': starter}
    if not p.get('content_html') and rec.get('statement_html'):
        out['content_html'] = rec['statement_html']
    if rec.get('examples'):
        out['example_testcases'] = rec['examples'] if not p.get('example_testcases') else p['example_testcases']
    return out


# ---- the starter's signature ------------------------------------------------------------------------------------------
def signature(starter):
    """{kind, method, params: [{name, type}]} from LeetCode's Python starter, or None when it can't be read. A Solution
    class with one method is a function problem; any other class is a design problem driven by an operation list."""
    try:
        tree = ast.parse(starter or '')
    except SyntaxError:
        try:   # a starter's method bodies are empty; give them one
            tree = ast.parse('\n'.join(line + ('\n' + ' ' * (len(line) - len(line.lstrip()) + 4) + 'pass'
                                               if line.rstrip().endswith(':') and 'def ' in line else '')
                                       for line in (starter or '').splitlines()))
        except SyntaxError:
            return None
    classes = [n for n in tree.body if isinstance(n, ast.ClassDef)]
    sol = next((c for c in classes if c.name == 'Solution'), None)
    if sol:
        fns = [n for n in sol.body if isinstance(n, ast.FunctionDef) and not n.name.startswith('_')]
        if not fns:
            return None
        fn = fns[0]
        return {'kind': 'function', 'method': fn.name,
                'params': [{'name': a.arg, 'type': ast.unparse(a.annotation) if a.annotation else ''} for a in fn.args.args[1:]]}
    others = [c for c in classes if c.name not in ('ListNode', 'TreeNode', 'Node')]
    if others:
        return {'kind': 'design', 'method': others[-1].name, 'params': []}
    return None


# ---- the test box -----------------------------------------------------------------------------------------------------
def arity(rec):
    return 2 if rec.get('kind') == 'design' else max(1, len(rec.get('params') or []))


def fmt(value):
    return json.dumps(value, separators=(',', ':'), ensure_ascii=False)


def case_text(args):
    return '\n'.join(fmt(a) for a in args)


def parse_input(text, n):
    """The test box (one JSON value per line, `n` lines a case) -> ([args, ...], error)."""
    lines = [line.strip() for line in (text or '').split('\n') if line.strip()]
    if not lines:
        return [], 'The test input is empty. Add a case in Tests first.'
    if len(lines) % n:
        return [], f'Each case is {n} line{"s" if n > 1 else ""}, one per argument; the box has {len(lines)}.'
    out = []
    for i in range(0, len(lines), n):
        args = []
        for line in lines[i:i + n]:
            try:
                args.append(json.loads(line))
            except ValueError:
                return [], f'Not a value this judge can read: {line[:80]} (write strings in double quotes, lists as [1,2]).'
        out.append(args)
    return out, None


# ---- comparing an answer ----------------------------------------------------------------------------------------------
def _key(v):
    return json.dumps(v, sort_keys=True)


def _deep_sort(v):
    return sorted((_deep_sort(x) for x in v), key=_key) if isinstance(v, list) else v


def _close(a, b):
    if isinstance(a, bool) or isinstance(b, bool):
        return type(a) is type(b) and a == b
    if isinstance(a, (int, float)) and isinstance(b, (int, float)):
        return math.isclose(a, b, rel_tol=FLOAT_TOL, abs_tol=FLOAT_TOL)
    if isinstance(a, list) and isinstance(b, list):
        return len(a) == len(b) and all(_close(x, y) for x, y in zip(a, b))
    return a == b


def same(output, expected, mode):
    """Whether an output matches. 'check' outputs are judged by the reference's check() in the sandbox instead."""
    if mode == 'float':
        return _close(output, expected)
    if mode == 'unordered' and isinstance(output, list) and isinstance(expected, list):
        return sorted(map(_key, output)) == sorted(map(_key, expected))
    if mode == 'unordered_deep':
        return _key(_deep_sort(output)) == _key(_deep_sort(expected))
    return _key(output) == _key(expected)


def budget(ref_seconds):
    return round(min(BUDGET_SEC[1], max(BUDGET_SEC[0], 8 * (ref_seconds or 0))), 2)


# ---- the editor's result shapes ----------------------------------------------------------------------------------------
def _status(rows, verdicts, compile_error, timed_out):
    if compile_error:
        return 'Compile Error'
    for row, ok in zip(rows, verdicts):
        if row.get('error'):
            return 'Runtime Error'
        if not ok:
            return 'Wrong Answer'
        if row.get('tle'):
            return 'Time Limit Exceeded'
    if timed_out:
        return 'Time Limit Exceeded'
    return 'Accepted'


def run_view(cases, result, expected, verdicts, timed_out=False):
    """leetcode.run_code's shape for a Run on `cases` (args lists)."""
    rows, cerr = result.get('rows') or [], result.get('compile_error') or ''
    status = _status(rows, verdicts, cerr, timed_out)
    error_row = next((r for r in rows if r.get('error')), None)
    error = cerr or (error_row or {}).get('error') or (status if status == 'Time Limit Exceeded' else None)
    out = [{'input': case_text(cases[i]), 'output': fmt(rows[i]['output']) if i < len(rows) and 'output' in rows[i] else None,
            'expected': fmt(expected[i]) if i < len(expected) else None,
            'stdout': rows[i].get('stdout', '') if i < len(rows) else '', 'ok': i < len(verdicts) and verdicts[i]}
           for i in range(len(cases))]
    ms = sum(r.get('ms') or 0 for r in rows)
    return {'status': status if error else 'Accepted', 'passed': not error and all(c['ok'] for c in out),
            'correct': sum(c['ok'] for c in out), 'total': len(out), 'cases': [] if cerr else out, 'error': error,
            'runtime': f'{round(ms)} ms', 'input': case_text(cases[len(rows) - 1]) if error_row and rows else None,
            'stdout': [r.get('stdout', '') for r in rows] if error else [], 'local_judge': True}


def submit_view(cases, result, expected, verdicts, timed_out=False):
    """leetcode.submit_code's shape: the first case that failed, as LeetCode shows its last test case."""
    rows, cerr = result.get('rows') or [], result.get('compile_error') or ''
    status = _status(rows, verdicts, cerr, timed_out)
    passed = 0
    for i, row in enumerate(rows):
        if row.get('error') or not verdicts[i] or row.get('tle'):
            break
        passed += 1
    bad = passed if status != 'Accepted' and passed < len(cases) else None
    row = rows[bad] if bad is not None and bad < len(rows) else {}
    ms = sum(r.get('ms') or 0 for r in rows)
    return {'status': status, 'accepted': status == 'Accepted', 'submission_id': 'lp-' + secrets.token_hex(8),
            'finished_at': int(time.time()), 'correct': 0 if cerr else passed, 'total': len(cases),
            'input': _clip(case_text(cases[bad])) if bad is not None else None,
            'expected': _clip(fmt(expected[bad])) if bad is not None and status == 'Wrong Answer' else None,
            'output': _clip(fmt(row['output'])) if 'output' in row and status == 'Wrong Answer' else None,
            'stdout': row.get('stdout') or None, 'error': cerr or row.get('error') or None,
            'runtime_percentile': None, 'memory_percentile': None,
            'runtime': f'{round(ms)} ms', 'memory': None, 'local_judge': True}


def _clip(text, limit=3000):
    return text if len(text) <= limit else text[:limit] + ' …'


def public(rec):
    """What the browser may know about a problem's tests: never the reference, the hidden cases or the checker."""
    if not rec:
        return {'status': 'missing'}
    return {'status': rec.get('status'), 'error': rec.get('error'), 'reason': rec.get('reason'),
            'counts': rec.get('counts'), 'made_at': rec.get('made_at'), 'model': rec.get('model')}
