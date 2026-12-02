"""Runs inside the sandbox (coding/sandbox_boot.py --script), never imported by the server: LeetCode's driver, for the
local Premium judge. Reads _job.json and solution.py from the work directory and leaves RESULT.

Modes: `solve` runs the code on each case the way LeetCode calls it (a Solution method, a design class driven by its
operation list, or the problem's own driver) and returns plain JSON outputs; `check` runs the reference's check(args,
output, expected) for problems with more than one right answer; `cases` returns the reference's generate_cases().
Linked lists and trees go in and come out in LeetCode's list forms. A run stops at the first error, like LeetCode's."""
import contextlib
import copy
import io
import json
import random
import sys
import threading
import time
import traceback

PRELUDE = '''from typing import *
import collections, heapq, bisect, math, itertools, functools, string, re, random, operator
from collections import *
from heapq import *
from bisect import *
from itertools import *
from functools import *
from math import inf


class ListNode:
    def __init__(self, val=0, next=None):
        self.val = val
        self.next = next


class TreeNode:
    def __init__(self, val=0, left=None, right=None):
        self.val = val
        self.left = left
        self.right = right
'''
MAX_STDOUT = 2000


def strip(t):
    t = (t or '').replace(' ', '')
    while t.startswith('Optional[') and t.endswith(']'):
        t = t[len('Optional['):-1]
    return t


def to_list_node(ns, values):
    head = cur = None
    for v in values or []:
        node = ns['ListNode'](v)
        if head is None:
            head = cur = node
        else:
            cur.next = node
            cur = node
    return head


def to_tree(ns, values):
    if not values or values[0] is None:
        return None
    root = ns['TreeNode'](values[0])
    queue, i = [root], 1
    for node in queue:
        if i >= len(values):
            break
        for side in ('left', 'right'):
            if i < len(values) and values[i] is not None:
                child = ns['TreeNode'](values[i])
                setattr(node, side, child)
                queue.append(child)
            i += 1
    return root


def convert(ns, value, t):
    t = strip(t)
    if t.startswith('List[') and ('ListNode' in t or 'TreeNode' in t) and isinstance(value, list):
        return [convert(ns, v, t[5:-1]) for v in value]
    if t == 'ListNode':
        return to_list_node(ns, value)
    if t == 'TreeNode':
        return to_tree(ns, value)
    return value


def plain(x, depth=0):
    """A JSON value for an output, with nodes in LeetCode's list form."""
    if depth > 60:
        return repr(x)
    name = type(x).__name__
    if x is None or isinstance(x, (bool, int, str)):
        return x
    if isinstance(x, float):
        return x if x == x and x not in (float('inf'), float('-inf')) else repr(x)
    if name == 'ListNode' and hasattr(x, 'next'):
        out, seen = [], 0
        while x is not None and seen < 100_000:
            out.append(plain(x.val, depth + 1))
            x, seen = x.next, seen + 1
        return out
    if name == 'TreeNode' and hasattr(x, 'left'):
        out, queue = [], [x]
        for node in queue:
            out.append(None if node is None else plain(node.val, depth + 1))
            if node is not None and len(queue) < 200_000:
                queue += [node.left, node.right]
        while out and out[-1] is None:
            out.pop()
        return out
    if isinstance(x, dict):
        return {str(k): plain(v, depth + 1) for k, v in x.items()}
    if isinstance(x, (set, frozenset)):
        return sorted((plain(v, depth + 1) for v in x), key=lambda v: json.dumps(v, sort_keys=True))
    if isinstance(x, (list, tuple)) or hasattr(x, '__iter__') and not isinstance(x, (bytes, bytearray)):
        return [plain(v, depth + 1) for v in x]
    return repr(x)


def where(exc):
    """The error as LeetCode words it: 'Line 7 in twoSum: IndexError: ...', frames in the code under test only."""
    frames = [f for f in traceback.extract_tb(exc.__traceback__) if f.filename == 'solution.py']
    head = f'{type(exc).__name__}: {exc}'
    if isinstance(exc, SyntaxError) and exc.filename == 'solution.py':
        return f'Line {exc.lineno}: SyntaxError: {exc.msg}'
    if not frames:
        return head
    lines = [f'Line {f.lineno} in {f.name}' for f in reversed(frames)][:6]
    return f'{head}\n    ' + '\n    '.join(lines) if len(lines) > 1 else f'{lines[0]}: {head}'


def load(code, driver=''):
    ns = {'__name__': 'solution'}
    exec(PRELUDE, ns)
    exec(compile(code, 'solution.py', 'exec'), ns)
    if driver:
        exec(compile(driver, '_driver', 'exec'), ns)
    return ns


def call(ns, job, args):
    if 'run_case' in ns and job.get('driver'):
        return ns['run_case'](ns, args)
    if job['kind'] == 'design':
        ops, vals = args
        inst, out = None, []
        for op, v in zip(ops, vals):
            if inst is None:
                inst = ns[op](*v)
                out.append(None)
            else:
                out.append(getattr(inst, op)(*v))
        return out
    types = [p.get('type') for p in job.get('params') or []]
    real = [convert(ns, copy.deepcopy(a), types[i] if i < len(types) else '') for i, a in enumerate(args)]
    ret = getattr(ns['Solution'](), job['method'])(*real)
    output = job.get('output') or 'return'
    return real[int(output.split(':')[1])] if output.startswith('arg:') else ret


def solve(job, code):
    try:
        ns = load(code, job.get('driver', ''))
    except BaseException as e:
        return {'compile_error': where(e), 'rows': []}
    rows, started = [], time.monotonic()
    deadline = started + float(job.get('budget_sec') or 10)
    for args in job['cases']:
        buf = io.StringIO()
        t0 = time.monotonic()
        try:
            with contextlib.redirect_stdout(buf):
                out = plain(call(ns, job, args))
            rows.append({'output': out, 'stdout': buf.getvalue()[:MAX_STDOUT], 'ms': round((time.monotonic() - t0) * 1000, 2)})
        except RecursionError as e:
            rows.append({'error': where(e), 'stdout': buf.getvalue()[:MAX_STDOUT]})
            break
        except BaseException as e:
            rows.append({'error': where(e), 'stdout': buf.getvalue()[:MAX_STDOUT]})
            break
        if time.monotonic() > deadline:
            rows[-1]['tle'] = True
            break
    return {'compile_error': '', 'rows': rows, 'seconds': round(time.monotonic() - started, 3)}


def check(job, code):
    ns = load(code)
    return {'ok': [bool(ns['check'](copy.deepcopy(a), o, e)) for a, o, e in zip(job['cases'], job['outputs'], job['expected'])]}


def cases(job, code):
    ns = load(code)
    random.seed(7)
    made = ns['generate_cases']() if 'generate_cases' in ns else {}
    return {'small': list(made.get('small') or []), 'large': list(made.get('large') or [])}


def main():
    with open('_job.json', encoding='utf-8') as fh:
        job = json.load(fh)
    with open('solution.py', encoding='utf-8') as fh:
        code = fh.read()
    box = {}

    def go():
        try:
            box['out'] = {'solve': solve, 'check': check, 'cases': cases}[job['mode']](job, code)
        except BaseException as e:
            box['out'] = {'error': where(e)}

    try:   # a big stack for deep recursion on large cases, as LeetCode allows
        threading.stack_size(128 << 20)
        sys.setrecursionlimit(100_000)
        t = threading.Thread(target=go)
        t.start()
        t.join()
    except RuntimeError:   # no thread to be had under the process limit: the main stack, and a lower ceiling
        sys.setrecursionlimit(8_000)
        go()
    return box.get('out') or {'error': 'The run stopped without a result'}


RESULT = main()
