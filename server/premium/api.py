"""HTTP API for the local Premium judge (/api/premium/...), and the hooks main.py's editor calls: a Premium problem's
Run and Submit come here instead of LeetCode's judge, which refuses them without a subscription. Opening the problem
starts writing its tests in the background; the editor is usable meanwhile and judging waits until they are ready."""
import asyncio

from fastapi import APIRouter, Depends, HTTPException

from .. import auth, config
from ..store import get_store
from . import generate, judge, spec as S

router = APIRouter(prefix='/api/premium', tags=['premium'])


def local(p):
    return S.applies(p, config.LEETCODE_PREMIUM)


def record(store, slug):
    return store.get_track_record(generate.TRACK, slug)


def state(store, uid, slug, start=True):
    """The tests' public status; starts writing them when there are none."""
    rec = record(store, slug)
    if generate.generating(uid, slug):
        return {**S.public(rec), 'status': 'generating'}
    if not rec and start:
        return {'status': 'generating' if generate.kick(uid, slug) else 'no_model'}
    return S.public(rec)


def overlay(store, uid, p):
    """The problem as the editor sees it (Python only, generated starter and statement where missing), and the tests'
    status under `local_judge`."""
    rec = record(store, p['slug'])
    st = state(store, uid, p['slug'])
    return {**S.overlay(p, rec), 'local_judge_status': st}


def _ready(store, uid, slug):
    rec = record(store, slug)
    if S.ready(rec):
        return rec, None
    st = state(store, uid, slug)['status']
    return None, {'generating': 'The tests for this Premium problem are still being written. Try again in a moment.',
                  'no_model': 'Writing tests for a Premium problem needs a model, and none is configured.',
                  'unsupported': "This Premium problem can't be judged here: " + ((rec or {}).get('reason') or 'it needs LeetCode') + '.',
                  }.get(st, "Writing this problem's tests failed. Use Rewrite tests to try again.")


async def editor_run(store, uid, p, code, data_input):
    rec, err = _ready(store, uid, p['slug'])
    if err:
        return {'ok': False, 'error': err}
    text = data_input if data_input and data_input.strip() else '\n'.join(rec.get('examples') or [])
    cases, err = S.parse_input(text, S.arity(rec))
    if err:
        return {'ok': False, 'error': err}
    if len(cases) > 20:
        return {'ok': False, 'error': 'A Run takes at most 20 cases.'}
    out = await asyncio.to_thread(judge.run, rec, code, cases)
    return {**out, 'data_input': text}


async def editor_submit(store, uid, p, code):
    """-> (result, error)."""
    rec, err = _ready(store, uid, p['slug'])
    if err:
        return None, err
    try:
        return await asyncio.to_thread(judge.submit, rec, code), None
    except ValueError as e:
        return None, str(e)


@router.get('/{slug}/status')
def status(slug: str, uid: str = Depends(auth.require_user)):
    store = get_store(uid)
    if not local(store.get_problem(slug)):
        raise HTTPException(404, 'Not a Premium problem judged here')
    return state(store, uid, slug)


@router.post('/{slug}/regenerate')
def regenerate(slug: str, uid: str = Depends(auth.require_user)):
    """Write the tests again (they looked wrong, or the last try failed). The old ones serve until the new are ready."""
    store = get_store(uid)
    if not local(store.get_problem(slug)):
        raise HTTPException(404, 'Not a Premium problem judged here')
    if not generate.kick(uid, slug):
        raise HTTPException(503, 'Writing tests needs a model, and none is configured.')
    return {'status': 'generating'}
