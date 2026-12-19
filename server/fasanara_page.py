"""/api/fasanara: the multiple choice practice on the take-home, shown at /companies/fasanara/quiz (web/src/features/fasanara), and
the confidence marked on each row of the syllabus page: one document per topic id, read by nothing else.
Delete with the focus: this file and the Fasanara entry in web/src/lib/companies.ts and its pages."""
import random
import time
from typing import Literal

from fastapi import APIRouter, Depends, HTTPException, Path
from pydantic import BaseModel, Field

from . import auth, fasanara
from .store import get_store

CONFIDENCE = 'fasanara_confidence'

router = APIRouter(prefix='/api/fasanara', tags=['fasanara'])


class Answer(BaseModel):
    slug: str = Field(max_length=80)
    pick: int = Field(ge=0, le=3, strict=True)


class Confidence(BaseModel):
    level: Literal['low', 'medium', 'high'] | None   # None: back to unset


@router.get('/confidence')
def confidence(uid: str = Depends(auth.require_user)):
    return {'levels': {d['_key']: d['level'] for d in get_store(uid).list_knowledge(CONFIDENCE)}}


@router.put('/confidence/{topic}')
def set_confidence(body: Confidence, topic: str = Path(pattern=r'^[a-z0-9-]{1,60}$'), uid: str = Depends(auth.require_user)):
    store = get_store(uid)
    if body.level:
        store.put_knowledge(CONFIDENCE, topic, {'level': body.level})
    else:
        store.delete_knowledge(CONFIDENCE, topic)
    return {'level': body.level}


@router.get('')
def questions(uid: str = Depends(auth.require_user)):
    done = fasanara.progress(get_store(uid))
    keys = ('slug', 'subtopic', 'prompt', 'options', 'answer', 'why', 'claim')
    return {'questions': [{**{k: p[k] for k in keys}, 'status': fasanara.status(p['slug'], done)}
                          for p in fasanara.queue(done, random.Random())]}


@router.post('/answer')
def answer(body: Answer, uid: str = Depends(auth.require_user)):
    point = fasanara.point(fasanara.PREFIX + body.slug)
    if not point:
        raise HTTPException(404, 'No such question')
    right = body.pick == point['answer']
    fasanara.record(get_store(uid), body.slug, right, time.time())
    return {'right': right}
