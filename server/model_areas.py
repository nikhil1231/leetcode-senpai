"""Which model each part of the app uses, chosen per area in Settings. Pure lookups plus one settings write.

Each area has a kind (what its calls need), a default (the env setting it replaced), and the user's choice, kept in
settings["models"] (the analysis area keeps its old home, settings["llm_model"]). Conversation areas may "follow the
main model": that is the tutor's voice. The coach pill in the sidebar shows the page coach's model. An older GPT of a
class is read as the newest (llm.upgrade_model), so a saved or env choice moves up without a data change. `apply` loads the choices at
startup and on every save, as voice.apply does, so call sites ask `model_for(key)` with no settings in hand.

Kinds and where their models come from:
  chat        plain text chat: LocalRouter's models (free, the Claude subscriptions) and OpenRouter's text models.
              Anthropic models normally run only on LocalRouter; the OpenRouter fallback uses GPT-6.2 Sol.
  local       plain text chat on LocalRouter only, never OpenRouter: an area whose whole point is the model.
  structured  JSON-schema output: OpenRouter models that support structured outputs, never Anthropic.
  vision      structured, reading an image too.
  image       draws images.
  speech, stt not in OpenRouter's catalog: a short known list.
"""
import os
from dataclasses import dataclass
from typing import Callable, Optional

from . import config, llm


@dataclass(frozen=True)
class Area:
    key: str
    label: str
    uses: str
    kind: str
    default: Callable[[], str]
    follows_main: bool = False


MAIN = 'main'
AREAS = [
    Area(MAIN, 'Main model', "The tutor's voice in lessons and checks, Ripple Ops, Night Shift, and the voice sample.",
         'chat', lambda: config.TUTOR_MODEL),
    Area('coach', 'Page coach', 'The chat on each page, shown in the sidebar pill.', 'chat',
         lambda: 'anthropic/claude-opus-5.5'),
    Area('drip', 'Telegram, feed and walk replies', "Phrasing each card and answering back in the asker's voice.",
         'chat', lambda: config.TUTOR_MODEL, follows_main=True),
    Area('grading', 'Grading answers', 'Marking answers on Telegram, the feed and walks.', 'structured',
         lambda: 'deepseek/deepseek-v4.1-flash'),
    Area('notes', 'Notes and debriefs', 'What the tutor records from your answers, session debriefs, Ripple Ops scoring '
         'and scenarios, and handover notes.', 'structured', lambda: config.TUTOR_NOTES_MODEL),
    Area('analysis', 'Analysis', "Problem enrichment, Senpai's daily plan and run reviews, and mistake explanations.",
         'structured', lambda: config.LLM_MODEL),
    Area('run_coach', 'Problem coach', 'Hints and replies while you solve a problem, and the chat after it is '
         'accepted.', 'structured', lambda: llm.GPT_LATEST['sol']),
    Area('debrief', 'Solve debrief', 'The debrief after a solve in the editor: how it went, what to try next, and what '
         'keeps coming up across your solves. LocalRouter only.', 'local', lambda: 'anthropic/claude-opus-5.5'),
    Area('sd_tutor', 'System design coach', 'Hints and replies while you work a design.', 'structured',
         lambda: os.environ.get('SD_TUTOR_MODEL', llm.GPT_LATEST['sol'])),
    Area('sd_assessor', 'System design assessor', 'Marking a finished design against the criteria.', 'structured',
         lambda: os.environ.get('SD_ASSESSOR_MODEL', llm.GPT_LATEST['astra'])),
    Area('wall_review', 'Wall poster words and review', "Writes each poster's text and checks the drawn poster.",
         'vision', lambda: config.WALL_REVIEW_MODEL),
    Area('wall_image', 'Wall poster image', 'Draws the posters.', 'image', lambda: config.WALL_IMAGE_MODEL),
    Area('podcast_writer', 'Podcast script', "Writes Ripple After Dark when the scheduled job didn't.", 'chat',
         lambda: 'anthropic/claude-opus-5.5'),
    Area('podcast_voice', 'Podcast voices', 'Reads the episode aloud.', 'speech', lambda: 'google/gemini-3.8-flash-tts'),
    Area('coding_gen', 'Coding exercises', 'Writes and checks the repositories in Coding Practice.', 'chat',
         lambda: 'anthropic/claude-sonnet-5.5'),
    Area('coding', 'Coding examiner and assistant', 'Marks Coding Practice answers and plays the AI assistant in AI-assisted sessions.',
         'chat', lambda: 'anthropic/claude-sonnet-5.5'),
    Area('coding_interview', 'Coding practice interviewer', 'Plays the interviewer you talk a Coding Practice exercise '
         'through with, and writes the debrief at the end.', 'chat', lambda: 'anthropic/claude-sonnet-5.5'),
    Area('sd_interviewer', 'System design interviewer', 'Plays the interviewer in live system design interviews and writes '
         'the debrief at the end.', 'chat', lambda: 'anthropic/claude-sonnet-5.5'),
    Area('sd_board', 'Whiteboard reader', 'Reads your handwriting in a live system design interview, only when it has '
         'changed, so the interviewer can follow it.', 'vision', lambda: config.WALL_REVIEW_MODEL),
    Area('concurrency_gen', 'Concurrency questions', 'Writes the custom concurrency questions and solves them '
         'independently to check they are fair.', 'chat', lambda: 'anthropic/claude-sonnet-5.5'),
    Area('premium_tests', 'Premium problem tests', 'Writes the reference solution and test cases that judge LeetCode '
         'Premium problems here.', 'chat', lambda: 'anthropic/claude-sonnet-5.5'),
    Area('sprint_gen', 'Pattern sprint questions', 'Writes the AI questions in pattern sprints and solves each one blind '
         'to check it before it is served.', 'chat', lambda: 'anthropic/claude-opus-5.5'),
    Area('sprint_signal', 'Pattern sprint signals', 'Says what in a LeetCode problem outside your library points at its '
         'pattern, for the sprint answer screen. Written once per problem and kept. LocalRouter only.', 'local',
         lambda: 'anthropic/claude-sonnet-5.5'),
    Area('stt', 'Dictation', 'Transcribes spoken answers before grading.', 'stt', lambda: config.STT_MODEL),
]
BY_KEY = {a.key: a for a in AREAS}
KNOWN = {'speech': ['google/gemini-3.8-flash-tts'],
         'stt': ['elevenlabs/scribe-v2', 'openai/gpt-4o-mini-transcribe', 'deepgram/nova-3']}

_chosen: dict = {}


def apply(settings: Optional[dict]):
    """Load the saved choices (settings["models"], and llm_model for analysis)."""
    global _chosen
    settings = settings or {}
    chosen = {k: v for k, v in (settings.get('models') or {}).items() if k in BY_KEY and isinstance(v, str)}
    if settings.get('llm_model'):
        chosen['analysis'] = llm.normalize_model(settings['llm_model'])
    _chosen = chosen


def model_for(key: str) -> str:
    """The model an area uses now: the saved choice, else the main model for an area that follows it, else the default."""
    area = BY_KEY[key]
    picked = (_chosen.get(key) or '').strip()
    if not picked and area.follows_main:
        return model_for(MAIN)
    model = picked or area.default()
    # Nikhil's wallpaper upgrade (2026-12-11), including the previous saved/env default.
    if key == 'wall_image' and model == 'google/gemini-nano-banana-2.1':
        model = 'google/gemini-nano-banana-3'
    return llm.upgrade_model(model)


def free(model: str) -> bool:
    return model.lstrip('~') in llm._local_models()


def options(kind: str) -> list[dict]:
    """[{id, free}] a dropdown offers for a kind: LocalRouter's models first for chat, then OpenRouter's."""
    if kind in KNOWN:
        return [{'id': m, 'free': False} for m in KNOWN[kind]]
    local = sorted(llm._local_models()) if kind in ('chat', 'local') else []
    if kind == 'local':
        return [{'id': m, 'free': True} for m in local]
    paid = [m for m in llm.catalog(kind) if m not in local]
    return [{'id': m, 'free': True} for m in local] + [{'id': m, 'free': False} for m in paid]


def describe() -> list[dict]:
    """Every area for the Settings page: what it's for, what it uses now, and what it could use."""
    out, cache = [], {}
    for a in AREAS:
        current = model_for(a.key)
        opts = cache.setdefault(a.kind, options(a.kind))
        if current not in {o['id'] for o in opts}:
            opts = [{'id': current, 'free': free(current)}, *opts]
        out.append({'key': a.key, 'label': a.label, 'uses': a.uses, 'kind': a.kind, 'model': current,
                    'chosen': _chosen.get(a.key, ''), 'default': a.default(), 'follows_main': a.follows_main,
                    'free': free(current), 'options': opts})
    return out


def check(key: str, model: str) -> Optional[str]:
    """Why a choice can't be saved, or None. Blank always works: back to the default (or the main model)."""
    if key not in BY_KEY:
        return f'unknown area {key}'
    model = model.strip()
    if not model:
        return None
    area = BY_KEY[key]
    if area.kind in KNOWN:
        return None if model in KNOWN[area.kind] or model == area.default() else f'{model} is not a {area.kind} model this app knows'
    if area.kind == 'local':
        return None if free(model) else f'{model} is not served by LocalRouter'
    if llm.forbidden_model(model) and not (area.kind == 'chat' and free(model)):
        return 'Anthropic models are only used through LocalRouter, and only for conversation'
    if not llm.valid_model(model) and not free(model):
        return f'{model} is not a model ID'
    if model not in {o['id'] for o in options(area.kind)}:
        return f'{model} is not available for {area.label.lower()}'
    return None


def save(store, changes: dict) -> dict:
    """Store choices {area: model or ''} and apply them. Raises ValueError with the first problem."""
    for key, model in changes.items():
        problem = check(key, model or '')
        if problem:
            raise ValueError(problem)
    settings = store.get_settings() or {}
    chosen = dict(settings.get('models') or {})
    updates = {}
    for key, model in changes.items():
        model = (model or '').strip()
        if key == 'analysis':
            updates['llm_model'], updates['llm_provider'] = (model or config.LLM_MODEL), 'openrouter'
        elif model:
            chosen[key] = model
        else:
            chosen.pop(key, None)
    updates['models'] = chosen
    store.update_settings(updates)
    apply(store.get_settings())
    return {'areas': describe()}
