import os
import sys

import pytest

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from tests.fake_store import FakeStore  # noqa: E402


@pytest.fixture(autouse=True)
def _no_polite_delay(monkeypatch):
    """Zero the bulk-import politeness sleep so tests aren't slow."""
    from server import catalog, importer
    monkeypatch.setattr(importer, "POLITE_DELAY", 0)
    monkeypatch.setattr(catalog, "POLITE_DELAY", 0)


@pytest.fixture(autouse=True)
def _fasanara_focus_off(monkeypatch):
    """The focus is on by default in the app; tests of everything else start without it."""
    from server import config
    monkeypatch.setitem(config.DEFAULT_SETTINGS, "fasanara_focus", False)


@pytest.fixture(autouse=True)
def _no_fsrs_fuzz(monkeypatch):
    """FSRS fuzzes intervals by design, so two identical advances land on
    different dates. Off in tests, so they can say what a card should do."""
    from server import fsrs_engine
    monkeypatch.setattr(fsrs_engine, "_scheduler",
                        fsrs_engine.make_scheduler(enable_fuzzing=False))


@pytest.fixture
def store():
    return FakeStore()


@pytest.fixture(autouse=True)
def _offline_practice_isolated(monkeypatch, tmp_path):
    """Tests never probe the real network or touch the real offline mirror."""
    from server import config, connectivity
    monkeypatch.setattr(connectivity, "online", lambda: True)
    monkeypatch.setattr(config, "PRACTICE_OFFLINE_PATH", str(tmp_path / "practice_offline.json"))


@pytest.fixture(autouse=True)
def _offline_llm_catalog(monkeypatch):
    """Settings tests never call the public catalog or use real LLM keys."""
    from server import llm
    monkeypatch.setattr(llm.config, "OPENROUTER_API_KEY", None)
    monkeypatch.setattr(llm, "_catalog", [])
    monkeypatch.setattr(llm, "_catalog_expires", float("inf"))
    monkeypatch.setattr(llm.config, "LOCALROUTER_URL", "")
    from server import model_areas
    monkeypatch.setattr(model_areas, "_chosen", {})


@pytest.fixture(autouse=True)
def _no_unmocked_model_calls(monkeypatch, request):
    from server import llm
    if request.module.__name__ == 'tests.test_llm':
        return
    def reject(*args, **kwargs):
        raise RuntimeError("Unmocked model call in test")
    monkeypatch.setattr(llm, "_raw_generate", reject)
    monkeypatch.setattr(llm, "_raw_transcribe", reject)
    monkeypatch.setattr(llm, "_raw_image", reject)
    monkeypatch.setattr(llm, "_raw_look", reject)
