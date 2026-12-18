"""/api/fasanara: the multiple choice practice on the take-home, shown at /companies/fasanara/quiz (web/src/features/fasanara).
Delete with the focus: this file and the Fasanara entry in web/src/lib/companies.ts and its pages."""
import random
import time

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field

from . import auth, fasanara
from .store import get_store

router = APIRouter(prefix='/api/fasanara', tags=['fasanara'])


class Answer(BaseModel):
    slug: str = Field(max_length=80)
    pick: int = Field(ge=0, le=3, strict=True)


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
