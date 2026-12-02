"""Writing a Premium problem's tests: one model call, then proof by running before anything is stored.

The model writes a reference solution, an independent brute-force solution, a case generator (and a checker when more
than one answer is right). Nothing it claims is trusted on its own: the reference must reproduce the statement's
examples, the brute force must agree with the reference on every small case, and every expected answer stored is the
reference's actual output. A reply that fails a check goes back to the model with the failure, up to ATTEMPTS times.
Runs in a background thread, one problem at a time for the process (LocalRouter has few slots, the box is shared)."""
import json
import logging
import re
import threading
import time

from .. import coach
from ..coding import model_io
from ..store import get_store
from . import judge, spec as S

log = logging.getLogger(__name__)
TRACK = 'premium_judge'
AREA = 'premium_tests'
ATTEMPTS = 3
BLOCK = re.compile(r'^<<<(META|REFERENCE|BRUTE|DRIVER|STARTER|STATEMENT)>>>[ \t]*\n(.*?)\n?<<<END>>>[ \t]*$', re.S | re.M)

SYSTEM = """You write the judge for a LeetCode problem so it can be practised offline in Python 3: a correct reference
solution, an independent brute force, and test cases. Your code is run and checked: the reference must reproduce the
examples, and the brute force must agree with it on every small case. Reply only with these blocks, in this order:

<<<META>>>
{"supported": true, "reason": "",
 "kind": "function" or "design",
 "method": "the Solution method name (function) or the class name (design)",
 "params": [{"name": "nums", "type": "List[int]"}, ...],      // function kind: the method's parameters, in order
 "output": "return",                                          // or "arg:0" when the method modifies an argument in place and returns None
 "compare": "exact" | "unordered" | "unordered_deep" | "float" | "check",
 "examples": [{"args": [...], "expected": ...}, ...]}          // the statement's examples, exactly as it gives them
<<<END>>>
<<<REFERENCE>>>
the reference solution, plus
def generate_cases():
    return {"small": [args, ...], "large": [args, ...]}
<<<END>>>
<<<BRUTE>>>
a second, deliberately simple solution (brute force or exhaustive search) with the same class and method
<<<END>>>

Rules:
- Values are JSON, in LeetCode's text form: a linked list or binary tree is its list form ([1,2,null,3] level order for a
  tree), a char is a one-letter string. Use the parameter type "ListNode" / "TreeNode" (or List[...] of them) for those
  and the judge converts them; return them as nodes and it converts back.
- function kind: each case's args is the list of arguments. design kind: each case's args is [operations, arguments],
  e.g. [["MovingAverage","next","next"], [[3],[1],[10]]], and the expected output is the list of results, null for the
  constructor and for methods that return nothing.
- compare: "unordered" when the top-level list may be in any order, "unordered_deep" when inner lists may be too,
  "float" for answers within 1e-5, "check" when several different answers are right (any valid ordering, any one of
  several paths). For "check", the REFERENCE block also defines check(args, output, expected) -> bool, which receives
  plain JSON values and decides whether output is a right answer.
- generate_cases(): 25 to 50 small cases (inputs tiny enough for the brute force: edge cases first, such as empty,
  single element, duplicates, negatives, all equal, disconnected, then varied random ones) and 2 to 5 large cases near
  the stated constraints, built with `random` (already seeded). Every case must satisfy the problem's constraints and
  guarantees. Keep each large case under 20,000 values in total: big enough that a quadratic solution runs out of
  time, small enough to store.
- The code may use the standard library; typing names, collections, heapq, bisect, itertools, functools and math are
  already imported, and ListNode / TreeNode already exist (do not redefine them).
- If the problem is given a starter, keep its class, method name and parameters exactly.
- If no starter is given, add a <<<STARTER>>> block: the LeetCode-style Python 3 starter (class and signature with type
  hints, body `pass`). If no statement is given, add a <<<STATEMENT>>> block: the problem statement as simple HTML
  (<p>, <pre>, <code>, <strong>Example 1:</strong>, a Constraints list), written in your own words.
- Set "supported": false with a short reason, and no other blocks, only when the problem cannot be judged by calling
  Python code on inputs: any problem whose solution uses threads, locks or a thread pool ("multithreaded", "print in
  order", "blocking queue", a concurrent crawler), SQL or shell problems, or interactive problems whose hidden API
  cannot be simulated. The judge runs one thread. An interactive problem whose API can be simulated, or a codec checked by
  decode(encode(x)) == x, is supported: add a <<<DRIVER>>> block defining run_case(ns, args), which builds the call from
  the namespace `ns` (where the solution's classes live) and returns the output to compare.
- Never print. Never read files or the network."""


def parse(text):
    blocks = {name: body for name, body in BLOCK.findall(text or '')}
    if 'META' not in blocks:
        raise model_io.ModelError('No <<<META>>> block')
    meta = model_io.extract_json(blocks['META'])
    return meta, blocks


def prompt(p, sig):
    parts = [f"Problem: {p.get('title') or p['slug']} (leetcode.com/problems/{p['slug']}/), {p.get('difficulty') or ''}"]
    if p.get('content_html'):
        parts.append('STATEMENT:\n' + coach.statement_text(p['content_html'], limit=9000))
    else:
        parts.append('STATEMENT: not available here. Write it (the <<<STATEMENT>>> block) from what you know of this '
                     'LeetCode problem, then judge that statement.')
    starter = (p.get('snippets') or {}).get(S.LANG) or (p.get('starter_code') if (p.get('editor_lang') or S.LANG) == S.LANG else None)
    if starter:
        parts.append('STARTER (keep this signature):\n' + starter)
        if sig:
            parts.append('Read from the starter: ' + json.dumps(sig))
    else:
        parts.append('STARTER: none; write one in a <<<STARTER>>> block.')
    if p.get('example_testcases'):
        parts.append("LeetCode's example inputs (one argument per line):\n" + '\n---\n'.join(p['example_testcases']))
    return '\n\n'.join(parts)


def _check_meta(meta, blocks, sig):
    if meta.get('supported') is False:
        return
    if meta.get('kind') not in S.KINDS:
        raise model_io.ModelError(f'kind must be one of {S.KINDS}')
    if meta.get('compare') not in S.COMPARE:
        raise model_io.ModelError(f'compare must be one of {S.COMPARE}')
    for name in ('REFERENCE', 'BRUTE'):
        if not (blocks.get(name) or '').strip():
            raise model_io.ModelError(f'The <<<{name}>>> block is missing')
    if 'def generate_cases' not in blocks['REFERENCE']:
        raise model_io.ModelError('The reference does not define generate_cases()')
    if meta['compare'] == 'check' and 'def check' not in blocks['REFERENCE']:
        raise model_io.ModelError('compare is "check" but the reference does not define check()')
    if not isinstance(meta.get('examples'), list) or not meta['examples']:
        raise model_io.ModelError('No examples')
    if sig and sig['kind'] != meta['kind'] and not blocks.get('DRIVER'):
        raise model_io.ModelError(f"The starter is a {sig['kind']} problem, not {meta['kind']}")


def _agree(rec, cases, got, want, what):
    """Raise ModelError at the first case where `got` is not a right answer against `want`."""
    if rec['compare'] == 'check':
        ok = judge.execute(rec, rec['reference'], 'check', cases, outputs=got, expected=want).get('ok')
        if not isinstance(ok, list):
            raise model_io.ModelError(f'check() failed to run on {what}')
    else:
        ok = [S.same(g, w, rec['compare']) for g, w in zip(got, want)]
    for i, good in enumerate(ok):
        if not good:
            raise model_io.ModelError(f'{what}: case {i + 1} with args {S.fmt(cases[i])[:400]} gave '
                                      f'{S.fmt(got[i])[:200]}, expected {S.fmt(want[i])[:200]}')


def build(p, meta, blocks, sig):
    """A checked, storable record from the model's reply, or ModelError saying what failed. Blocking (runs code)."""
    _check_meta(meta, blocks, sig)
    if meta.get('supported') is False:
        return {'status': 'unsupported', 'reason': str(meta.get('reason') or 'Not testable in Python here')[:300]}
    rec = {'kind': meta['kind'], 'method': meta.get('method'), 'params': meta.get('params') or [],
           'output': meta.get('output') or 'return', 'compare': meta['compare'], 'reference': blocks['REFERENCE'],
           'brute': blocks['BRUTE'], 'driver': blocks.get('DRIVER') or ''}
    if sig and not rec['driver']:
        rec.update({k: sig[k] for k in ('kind', 'method')})
        if sig['kind'] == 'function':
            rec['params'] = [{**q, 'type': q['type'] or next((m.get('type', '') for m in rec['params'] if m.get('name') == q['name']), '')}
                             for q in sig['params']]
    if not re.fullmatch(r'(return|arg:\d)', rec['output']):
        raise model_io.ModelError('output must be "return" or "arg:N"')
    n = S.arity(rec)
    examples = [e for e in meta['examples'] if isinstance(e, dict) and isinstance(e.get('args'), list)][:S.MAX_CASES['visible']]
    if any(len(e['args']) != n for e in examples) and not rec['driver']:
        raise model_io.ModelError(f'Every example needs {n} args')
    ex_args = [e['args'] for e in examples]

    def outs(code, cases, what):
        try:
            return judge.outputs(rec, code, cases)
        except ValueError as e:
            raise model_io.ModelError(f'{what} failed: {str(e)[:500]}')

    ref_ex, _ = outs(rec['reference'], ex_args, 'The reference on the examples')
    _agree(rec, ex_args, ref_ex, [e.get('expected') for e in examples], "The reference does not reproduce the statement's examples")
    brute_ex, _ = outs(rec['brute'], ex_args, 'The brute force on the examples')
    _agree(rec, ex_args, brute_ex, ref_ex, 'The brute force disagrees with the reference on the examples')

    made = judge.execute(rec, rec['reference'], 'cases', [])
    if made.get('error') or not isinstance(made.get('small'), list):
        raise model_io.ModelError(f"generate_cases() failed: {made.get('error') or 'no small cases'}"[:500])
    small = [c for c in made['small'] if isinstance(c, list) and len(c) == n][:S.MAX_CASES['small']]
    large = [c for c in made.get('large') or [] if isinstance(c, list) and len(c) == n][:S.MAX_CASES['large']]
    large = [c for c in large if len(json.dumps(c)) <= S.MAX_CASE_BYTES]
    if len(small) < 10:
        raise model_io.ModelError(f'generate_cases() gave {len(small)} usable small cases; give at least 25, each a list of {n} args')
    ref_small, _ = outs(rec['reference'], small, 'The reference on the small cases')
    brute_small, _ = outs(rec['brute'], small, 'The brute force on the small cases')
    _agree(rec, small, brute_small, ref_small, 'The brute force and the reference disagree on a small case')
    ref_large, ref_sec = outs(rec['reference'], large, 'The reference on the large cases') if large else ([], 0)

    rec['visible'] = [{'args': a, 'expected': e} for a, e in zip(ex_args, ref_ex)]
    rec['small'] = [{'args': a, 'expected': e} for a, e in zip(small, ref_small)]
    rec['large'] = [{'args': a, 'expected': e} for a, e in zip(large, ref_large)]
    while len(json.dumps(rec)) > S.MAX_SUITE_BYTES and rec['large']:
        rec['large'].pop()
    if len(json.dumps(rec)) > S.MAX_SUITE_BYTES:
        raise model_io.ModelError('The cases are too big to store; make the small cases smaller')
    rec['budget_sec'] = S.budget(ref_sec)
    rec['counts'] = {k: len(rec[k]) for k in ('visible', 'small', 'large')}
    rec['examples'] = [S.case_text(a) for a in ex_args]
    if blocks.get('STARTER') and not ((p.get('snippets') or {}).get(S.LANG) or p.get('starter_code')):
        rec['starter'] = blocks['STARTER'].strip() + '\n'
    if blocks.get('STATEMENT') and not p.get('content_html'):
        rec['statement_html'] = blocks['STATEMENT'].strip()
    rec['status'] = 'ready'
    return rec


def make(p):
    """Blocking: a record for problem `p` (ready, unsupported or failed)."""
    starter = (p.get('snippets') or {}).get(S.LANG) or p.get('starter_code')
    sig = S.signature(starter) if starter else None
    user = prompt(p, sig)
    last, model = None, None
    for _ in range(ATTEMPTS):
        ask = user if not last else f'{user}\n\nYour previous reply failed its check: {last}\nFix it and reply again with every block.'
        try:
            text, model = model_io.chat(AREA, SYSTEM, ask, timeout=600, max_tokens=model_io.REPOSITORY_TOKENS)
            meta, blocks = parse(text)
            rec = build(p, meta, blocks, sig)
            return {**rec, 'model': model}
        except model_io.ModelError as e:
            last = str(e)[:900]
            log.warning('premium tests for %s rejected: %s', p['slug'], last)
    return {'status': 'failed', 'error': last, 'model': model}


# ---- the background job -----------------------------------------------------------------------------------------------
_busy: set = set()
_one = threading.Lock()


def generating(uid, slug):
    return (uid, slug) in _busy


def save(store, slug, rec):
    """Store a new record. A rewrite that failed keeps the tests that worked, noting why the new ones didn't."""
    old = store.get_track_record(TRACK, slug)
    if rec.get('status') != 'ready' and S.ready(old):
        rec = {**{k: v for k, v in old.items() if k not in ('id', 'revision')},
               'rewrite_error': rec.get('error') or rec.get('reason')}
        return store.put_track_record(TRACK, slug, rec, expected_revision=old.get('revision'))
    doc = {**rec, 'slug': slug, 'version': S.VERSION, 'made_at': int(time.time())}
    return store.put_track_record(TRACK, slug, doc, expected_revision=(old or {}).get('revision'))


def _work(uid, slug):
    try:
        with _one:
            store = get_store(uid)
            p = store.get_problem(slug)
            if p:
                save(store, slug, make(p))
    except Exception as e:   # a failure is stored so the editor can say so and offer to try again
        log.exception('premium tests for %s', slug)
        try:
            save(get_store(uid), slug, {'status': 'failed', 'error': f'{type(e).__name__}: {e}'[:400]})
        except Exception:
            pass
    finally:
        _busy.discard((uid, slug))


def kick(uid, slug):
    """Start writing a problem's tests in the background, unless that is already happening. False with no model."""
    if not model_io.available():
        return False
    if (uid, slug) in _busy:
        return True
    _busy.add((uid, slug))
    threading.Thread(target=_work, args=(uid, slug), daemon=True).start()
    return True
