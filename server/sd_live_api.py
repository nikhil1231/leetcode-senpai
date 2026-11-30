"""HTTP for the live system design interview (sd_live.py has the logic).

Each interview is a track record ("sd_live"); its ink strokes live in a record of their own ("sd_live_ink") so the
interview stays small. What you say and draw is saved before any model call. Model calls run outside the per-interview
lock, so speech keeps landing while the interviewer thinks; an automatic turn whose reply comes back after you have
started speaking again is dropped (barge-in), a turn you asked for is kept.

The interviewer needs a model: without one the mode is unavailable, and the board still works. Voice and handwriting
need OpenRouter (transcription, the vision reader) and degrade to typing and an unread sketch.

The cases are the worked designs from the simulators (web/public/walkthrough, read once at start) and the casebook
cases that have no worked design. A casebook case a worked design replaces is hidden from the list but still serves
interviews that used it.
"""
import asyncio
import base64
import json
import logging
import os
import secrets
import time
from typing import Optional

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field

from . import llm, model_areas, sd_live as L
from .coding import model_io
from .system_design_content import CASES
from .tracks.http import put, store_for

log = logging.getLogger(__name__)
router = APIRouter(prefix='/api/system-design/live', tags=['sd-live'])
TRACK, INK = 'sd_live', 'sd_live_ink'
REPLY_TOKENS = 900
WALKTHROUGH = os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', 'web', 'public', 'walkthrough')
REPLACED = {'feed': 'news-feed', 'chat': 'whatsapp', 'ratelimiter': 'rate-limiter', 'notifications': 'notification-system',
            'typeahead': 'search-autocomplete', 'video': 'video-streaming', 'kv': 'kv-store', 'crawler': 'web-crawler',
            'payments': 'payment-system', 'links': 'url-shortener'}
_locks: dict[str, asyncio.Lock] = {}
_busy: set[str] = set()


class InkView(BaseModel):
    description: str = Field(max_length=1500)


class Board(BaseModel):
    nodes: list[dict] = Field(default_factory=list, max_length=80)
    edges: list[dict] = Field(default_factory=list, max_length=200)
    notes: str = Field(default='', max_length=6000)


class StartBody(BaseModel):
    case_id: Optional[str] = None
    prompt: str = Field(default='', max_length=600)
    minutes: int = 45


class BoardBody(BaseModel):
    board: Board
    graph: dict = Field(default_factory=dict)       # the canvas as the builder saves it, to restore it anywhere
    strokes: Optional[list] = None


class SpeechBody(BaseModel):
    audio: str = Field(max_length=8_000_000)
    dur: int = 0


class TurnBody(BaseModel):
    text: str = Field(default='', max_length=L.TEXT_MAX)
    board: Optional[Board] = None
    graph: Optional[dict] = None
    ink_hash: str = Field(default='', max_length=64)
    ink_png: str = Field(default='', max_length=3_000_000)
    auto: bool = False


def _worked():
    try:
        with open(os.path.join(WALKTHROUGH, 'index.json'), encoding='utf-8') as f:
            ids = [d['id'] for d in json.load(f)['designs']]
        out = {}
        for i in ids:
            with open(os.path.join(WALKTHROUGH, f'{i}.json'), encoding='utf-8') as f:
                out[i] = L.worked_case(json.load(f))
        return out
    except (OSError, ValueError, KeyError) as e:
        log.warning('Live interview: the worked designs could not be read (%s); only the casebook cases are offered', e)
        return {}


WORKED = _worked()
ALL_CASES = {**{k: {**c, 'group': 'More cases'} for k, c in CASES.items()}, **WORKED}
LISTED = [*WORKED, *(k for k in CASES if REPLACED.get(k) not in WORKED)]


def available():
    return {'interviewer': model_io.available(), 'voice': llm.enabled(), 'ink': llm.enabled()}


def public(rec):
    """The interview as the page sees it: the interviewer's private notes stay private until it is over."""
    out = {k: v for k, v in rec.items() if k not in ('seen',)}
    if rec.get('status') == 'open':
        out.pop('notes', None)
    return out


def _get(store, iid):
    rec = store.get_track_record(TRACK, iid)
    if not rec:
        raise HTTPException(404, 'No such interview')
    return rec


def _open(rec):
    if rec.get('status') != 'open':
        raise HTTPException(409, 'This interview is finished.')


async def _update(store, iid, change):
    """Read, change and save under the interview's lock. `change(rec)` returns the new record or None for no write."""
    async with _locks.setdefault(iid, asyncio.Lock()):
        rec = _get(store, iid)
        new = change(rec)
        return rec if new is None else put(store, TRACK, iid, new, rec['revision'])


def _view(rec):
    return L.board_view({**(rec.get('board') or {}), 'ink': (rec.get('ink') or {}).get('desc', '')})


def _case(rec):
    return ALL_CASES.get(rec.get('case_id') or '')


def _ask(system, user, check):
    """Blocking: one JSON object from the interviewer's model, one retry if it is unusable."""
    last = None
    for _ in range(2):
        text, model = model_io.chat('sd_interviewer', system, user if not last else
                                    f'{user}\n\nYour previous reply was rejected: {last}. Reply again, as one JSON object only.',
                                    timeout=90, max_tokens=REPLY_TOKENS)
        try:
            d = model_io.extract_json(text)
            check(d)
            return d, model
        except (model_io.ModelError, ValueError) as e:
            last = str(e)
    raise model_io.ModelError(last)


def _describe_ink(png_b64, view, previous):
    """Blocking. The handwriting in words, from the vision model; None when it can't be read."""
    try:
        image = base64.b64decode(png_b64.split(',', 1)[-1])
        d = llm._raw_look(model_areas.model_for('sd_board'), L.INK_SYSTEM, L.ink_prompt(view, previous), image, 'image/png', InkView)
        return d['description'].strip()[:1500]
    except Exception as e:   # the interview goes on without it
        log.warning('sd_live: ink not read: %s', type(e).__name__)
        return None


async def _interviewer_move(store, iid, auto, started):
    """Asks for the next move and stores it. Returns the move, or None when it was silent, skipped or overtaken."""
    rec = _get(store, iid)
    view = _view(rec)
    if auto and not L.anything_new(rec, view):
        return None
    elapsed = (time.time() - rec['started_at']) / 60
    try:
        d, model = await asyncio.to_thread(_ask, L.SYSTEM, L.prompt(rec, view, _case(rec), elapsed, auto=auto),
                                           lambda x: L.check_reply(x, auto))
    except model_io.ModelError as e:
        if auto:
            return None
        raise HTTPException(502, f'The interviewer did not answer ({e}). What you said is saved; hand over again.') from e
    move = L.fold_reply(d, rec.get('notes', ''))
    kept = []

    def store_move(cur):
        ts = L.turns(cur)
        if auto and ts and ts[-1].get('role') == 'you' and ts[-1].get('updated', 0) > started:
            return None                                       # you started talking again: the moment has passed
        if ts and ts[-1].get('role') == 'interviewer' and ts[-1].get('at', 0) > started:
            return None                                       # another turn answered first
        new = {**cur, 'notes': move['notes'], 'checked_at': time.time()}
        if move['kind'] != 'silent':
            now_view = _view(cur)
            turn = {'role': 'interviewer', 'kind': move['kind'], 'text': move['text'], 'at': time.time(), 'model': model}
            if L.board_diff(cur.get('seen') or {}, now_view) or not cur.get('seen'):
                turn['board'] = L.board_text(now_view)          # what it saw, for the replay; only when it changed
            new.update(turns=ts + [turn], seen=now_view)
        kept.append(True)
        return new
    await _update(store, iid, store_move)
    if not kept or move['kind'] == 'silent':
        return None
    return {'kind': move['kind'], 'text': move['text']}


@router.get('')
def list_interviews(store=Depends(store_for)):
    recs = sorted(store.list_track_records(TRACK), key=lambda r: r.get('started_at', 0), reverse=True)
    rows = [{'id': r['id'], 'case_id': r.get('case_id'), 'title': r.get('title', ''), 'started_at': r.get('started_at'), 'status': r.get('status'),
             'minutes': r.get('minutes'), 'turns': L.yours(r), 'summary': (r.get('debrief') or {}).get('summary', '')} for r in recs]
    cases = [{'id': k, 'title': c['title'], 'summary': c.get('summary', ''), 'group': c['group'], 'difficulty': c.get('difficulty', ''),
              'worked': c.get('worked')} for k, c in ((k, ALL_CASES[k]) for k in LISTED)]
    return {'interviews': rows, 'cases': cases, 'available': available(), 'minutes': L.MINUTES}


@router.post('')
async def start(body: StartBody, store=Depends(store_for)):
    if not model_io.available():
        raise HTTPException(503, 'The interviewer needs a model, and none is configured.')
    case = ALL_CASES.get(body.case_id or '')
    if not case and len(body.prompt.strip()) < 8:
        raise HTTPException(422, 'Pick a case or say what you would like to design.')
    iid = secrets.token_hex(6)
    now = time.time()
    put(store, TRACK, iid, {'case_id': body.case_id if case else None, 'prompt': body.prompt.strip(),
                            'title': case['title'] if case else body.prompt.strip()[:80],
                            'minutes': body.minutes if body.minutes in L.MINUTES else 45, 'status': 'open',
                            'started_at': now, 'turns': [], 'board': {}, 'graph': {}, 'notes': '', 'seen': {}})
    error = None
    try:
        await _interviewer_move(store, iid, False, now)
    except HTTPException as e:
        error = e.detail                                      # the interview exists; the page offers to retry the opening
    return {'interview': public(_get(store, iid)), 'error': error}


@router.get('/{iid}')
def get_interview(iid: str, store=Depends(store_for)):
    ink = store.get_track_record(INK, iid) or {}
    rec = _get(store, iid)
    return {'interview': public(rec), 'strokes': ink.get('strokes') or [], 'available': available(),
            'worked': (_case(rec) or {}).get('worked')}


@router.put('/{iid}/board')
async def save_board(iid: str, body: BoardBody, store=Depends(store_for)):
    """The board as it stands, saved every few seconds while it changes. No model call."""
    def change(rec):
        _open(rec)
        return {**rec, 'board': body.board.model_dump(), 'graph': body.graph}
    saved = await _update(store, iid, change)
    truncated = False
    if body.strokes is not None:
        strokes, truncated = L.clean_strokes(body.strokes)
        old = store.get_track_record(INK, iid)
        try:
            put(store, INK, iid, {'strokes': strokes, 'at': time.time()}, old['revision'] if old else None)
        except HTTPException:
            pass                                              # a newer save won; the next one carries everything
    return {'ok': True, 'revision': saved['revision'], 'ink_truncated': truncated}


@router.post('/{iid}/speech')
async def speech(iid: str, body: SpeechBody, store=Depends(store_for)):
    """One spoken clip: transcribed, joined to your open turn, never kept as audio."""
    _open(_get(store, iid))
    if not llm.enabled():
        raise HTTPException(503, 'Voice needs transcription, which needs OpenRouter.')
    text = await asyncio.to_thread(llm.transcribe, body.audio, 'wav')
    if not text or not text.strip():
        return {'text': '', 'interview': None}
    saved = await _update(store, iid, lambda rec: {**rec, 'turns': L.add_speech(L.turns(rec), text, time.time())})
    return {'text': text.strip(), 'interview': public(saved)}


@router.post('/{iid}/turn')
async def turn(iid: str, body: TurnBody, store=Depends(store_for)):
    """Your typed words and the board (saved first), then the interviewer's move. `auto` is a check-in after a pause:
    the interviewer may stay silent, nothing new skips the model, and a busy interview skips it too."""
    started = time.time()
    if iid in _busy:
        if body.auto:
            return {'interview': None, 'move': None}
        raise HTTPException(409, 'The interviewer is still answering.')
    _busy.add(iid)
    try:
        def change(rec):
            _open(rec)
            if L.yours(rec) >= L.MAX_TURNS and not body.auto:
                raise HTTPException(429, 'That is a long interview. Press Finish for the debrief.')
            new = {**rec, 'turns': L.add_speech(L.turns(rec), body.text, started)}
            if body.board is not None:
                new['board'] = body.board.model_dump()
            if body.graph is not None:
                new['graph'] = body.graph
            if not body.ink_hash:
                new['ink'] = {}
            return new if new != rec else None
        rec = await _update(store, iid, change)
        ink = rec.get('ink') or {}
        if body.ink_hash and body.ink_png and body.ink_hash != ink.get('hash') and llm.enabled():
            desc = await asyncio.to_thread(_describe_ink, body.ink_png, L.board_view(rec.get('board')), ink.get('desc', ''))
            if desc is not None:
                await _update(store, iid, lambda r: {**r, 'ink': {'hash': body.ink_hash, 'desc': desc}})
        move = await _interviewer_move(store, iid, body.auto, started)
        return {'interview': public(_get(store, iid)), 'move': move}
    finally:
        _busy.discard(iid)


@router.post('/{iid}/finish')
async def finish(iid: str, body: Optional[BoardBody] = None, store=Depends(store_for)):
    rec = _get(store, iid)
    _open(rec)
    if body:
        rec = await _update(store, iid, lambda r: {**r, 'board': body.board.model_dump(), 'graph': body.graph})
    if not L.yours(rec):
        saved = await _update(store, iid, lambda r: {**r, 'status': 'done', 'ended_at': time.time()})
        return {'interview': public(saved)}
    try:
        d, model = await asyncio.to_thread(_ask, L.DEBRIEF, L.debrief_prompt(rec, _view(rec), _case(rec)), L.check_debrief)
    except model_io.ModelError as e:
        raise HTTPException(502, f'The debrief could not be written ({e}). Your interview is saved; press Finish again.') from e
    now = time.time()
    saved = await _update(store, iid, lambda r: {**r, 'status': 'done', 'ended_at': now, 'debrief': L.fold_debrief(d, now, model)})
    return {'interview': public(saved)}
