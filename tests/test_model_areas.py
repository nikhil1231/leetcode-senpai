"""Settings > AI models: each area's model, following the main model, what each kind may offer, saving, and older GPT
models read as the newest of their class."""
import pytest

from server import config, llm, model_areas as ma
from tests.fake_store import FakeStore

CATALOG = [
    {'id': 'openai/gpt-6.1-terra', 'supported_parameters': ['structured_outputs'],
     'architecture': {'input_modalities': ['text', 'image'], 'output_modalities': ['text']}},
    {'id': 'deepseek/deepseek-v4.1-flash', 'supported_parameters': ['structured_outputs'],
     'architecture': {'input_modalities': ['text'], 'output_modalities': ['text']}},
    {'id': 'moonshotai/kimi-k3.1', 'supported_parameters': [], 'architecture': {'output_modalities': ['text']}},
    {'id': 'google/gemini-nano-banana-3', 'supported_parameters': [],
     'architecture': {'input_modalities': ['text', 'image'], 'output_modalities': ['image', 'text']}},
]
SONNET = 'anthropic/claude-sonnet-5.5'


@pytest.fixture
def models(monkeypatch):
    monkeypatch.setattr(llm, '_catalog', CATALOG)
    monkeypatch.setattr(llm, '_local_models', lambda: frozenset({SONNET, 'anthropic/claude-opus-5.5'}))
    monkeypatch.setattr(config, 'TUTOR_MODEL', SONNET)


def test_every_area_has_a_model_and_conversation_follows_the_main_one(models):
    assert ma.model_for('main') == SONNET and ma.model_for('drip') == SONNET
    assert ma.model_for('coach') == ma.model_for('debrief') == 'anthropic/claude-opus-5.5'   # their own defaults
    assert ma.model_for('grading') == 'deepseek/deepseek-v4.1-flash'   # structured: not the main model
    ma.apply({'models': {'main': 'deepseek/deepseek-v4.1-flash', 'coach': 'anthropic/claude-opus-5.5'}, 'llm_model': 'openai/gpt-6.1-terra'})
    assert ma.model_for('drip') == 'deepseek/deepseek-v4.1-flash' and ma.model_for('coach') == 'anthropic/claude-opus-5.5'
    assert ma.model_for('analysis') == 'openai/gpt-6.1-terra'


def test_each_kind_offers_what_its_calls_can_use(models):
    ids = lambda kind: [o['id'] for o in ma.options(kind)]  # noqa: E731
    assert ids('chat')[:2] == ['anthropic/claude-opus-5.5', SONNET] and all(o['free'] for o in ma.options('chat')[:2])
    assert 'moonshotai/kimi-k3.1' in ids('chat') and 'moonshotai/kimi-k3.1' not in ids('structured')
    assert ids('vision') == ['openai/gpt-6.1-terra']
    assert ids('image') == ['google/gemini-nano-banana-3']
    assert not any(m.startswith('anthropic/') for k in ('structured', 'vision', 'image') for m in ids(k))
    assert 'elevenlabs/scribe-v2' in ids('stt')
    areas = {a['key']: a for a in ma.describe()}
    assert set(areas) == set(ma.BY_KEY) and areas['main']['free'] and areas['drip']['follows_main']
    assert ids('local') == ['anthropic/claude-opus-5.5', SONNET]   # LocalRouter's models and nothing else


def test_saving_checks_each_choice_and_blank_goes_back(models):
    store = FakeStore('u')
    with pytest.raises(ValueError, match='only used through LocalRouter'):
        ma.save(store, {'grading': SONNET})   # structured calls go to OpenRouter
    with pytest.raises(ValueError, match='not available'):
        ma.save(store, {'grading': 'moonshotai/kimi-k3.1'})
    ma.save(store, {'grading': 'openai/gpt-6.1-terra', 'coach': 'anthropic/claude-opus-5.5', 'analysis': 'deepseek/deepseek-v4.1-flash'})
    assert ma.model_for('grading') == 'openai/gpt-6.1-terra' and store.get_settings()['llm_model'] == 'deepseek/deepseek-v4.1-flash'
    ma.save(store, {'coach': ''})
    assert ma.model_for('coach') == 'anthropic/claude-opus-5.5' and 'coach' not in store.get_settings()['models']
    with pytest.raises(ValueError, match='not served by LocalRouter'):
        ma.save(store, {'debrief': 'openai/gpt-6.1-terra'})
    ma.save(store, {'debrief': SONNET})
    assert ma.model_for('debrief') == SONNET


@pytest.mark.parametrize('saved, default, expected', [
    ('', 'google/gemini-nano-banana-3', 'google/gemini-nano-banana-3'),
    ('', 'google/gemini-nano-banana-2.1', 'google/gemini-nano-banana-3'),
    ('google/gemini-nano-banana-2.1', 'vendor/custom', 'google/gemini-nano-banana-3'),
    ('vendor/custom', 'google/gemini-nano-banana-3', 'vendor/custom'),
    ('', 'vendor/custom', 'vendor/custom'),
])
def test_wallpaper_upgrades_the_previous_default_without_rewriting_settings(models, monkeypatch, saved, default, expected):
    monkeypatch.setattr(config, 'WALL_IMAGE_MODEL', default)
    settings = {'models': {'wall_image': saved, 'wall_review': 'openai/gpt-6.1-terra'}}
    ma.apply(settings)
    assert ma.model_for('wall_image') == expected
    assert ma.model_for('wall_review') == 'openai/gpt-6.1-terra'
    assert settings['models']['wall_image'] == saved


@pytest.mark.parametrize('saved, used', [
    ('openai/gpt-5.6-luna', 'openai/gpt-6-luna'), ('openai/gpt-6.1-sol', 'openai/gpt-6.2-sol'),
    ('~openai/gpt-sol-latest', 'openai/gpt-6.2-sol'), ('openai/gpt-6-astra', 'openai/gpt-6.2-astra'),
    ('openai/gpt-6.1-terra', 'openai/gpt-6.1-terra'), ('openai/gpt-6-sol-pro', 'openai/gpt-6.2-sol-pro'),
    ('openai/gpt-7-sol', 'openai/gpt-7-sol'), ('deepseek/deepseek-v4.1-flash', 'deepseek/deepseek-v4.1-flash')])
def test_older_gpt_choices_are_read_as_the_newest_of_their_class(models, saved, used):
    ma.apply({'models': {'sd_tutor': saved}, 'llm_model': saved})
    assert ma.model_for('sd_tutor') == used and ma.model_for('analysis') == used
    assert llm._resolve_openrouter_model(saved) == used
