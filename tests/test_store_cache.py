"""Writes are folded into the store's cached lists instead of forcing a reload.

Pure: the helpers run on plain data, and FirestoreStore runs against a tiny
in-memory stand-in that counts how often a collection is streamed.
"""
import uuid

from server import store


def _key():
    return ("test", uuid.uuid4().hex)


def _warm(key, value):
    store._invalidate(key)
    assert store._cached(key, lambda: value) == value


def test_a_write_updates_a_warm_entry_without_a_reload():
    key = _key()
    _warm(key, [{"id": "a", "n": 1}])
    before = store._revisions[key]
    store._patch(key, store._upsert("id", {"id": "b", "n": 2}))
    store._patch(key, store._upsert("id", {"id": "a", "n": 3}))
    assert store._cached(key, lambda: 1 / 0) == [{"id": "a", "n": 3}, {"id": "b", "n": 2}]
    assert store._revisions[key] == before + 2   # the client still sees a change


def test_a_write_with_nothing_cached_caches_nothing():
    key = _key()
    store._patch(key, store._upsert("id", {"id": "a"}))
    assert store._cached(key, lambda: ["loaded"]) == ["loaded"]


def test_a_merge_the_cache_cannot_apply_falls_back_to_a_reload():
    key = _key()
    _warm(key, [{"id": "a", "m": {"x": 1}}])
    store._patch(key, store._merge("id", "a", {"m.x": 2}))   # nested path
    assert store._cached(key, lambda: ["reloaded"]) == ["reloaded"]
    _warm(key, [{"id": "a"}])
    store._patch(key, store._merge("id", "missing", {"n": 1}))
    assert store._cached(key, lambda: ["reloaded"]) == ["reloaded"]


def test_merge_is_shallow_like_update_and_can_reorder():
    key = _key()
    _warm(key, [{"id": "a", "started_at": 2, "n": 1}, {"id": "b", "started_at": 1}])
    store._patch(key, store._merge("id", "b", {"started_at": 3}, store._newest_first))
    assert [r["id"] for r in store._cached(key, lambda: 1 / 0)] == ["b", "a"]


def test_an_older_revision_never_replaces_a_newer_one():
    key = _key()
    _warm(key, [{"id": "a", "revision": 3}])
    store._patch(key, store._upsert("id", {"id": "a", "revision": 2}, newer=True))
    assert store._cached(key, lambda: 1 / 0) == [{"id": "a", "revision": 3}]


def test_drop_removes_the_row():
    key = _key()
    _warm(key, [{"_key": "a"}, {"_key": "b"}])
    store._patch(key, store._drop("_key", "a"))
    assert store._cached(key, lambda: 1 / 0) == [{"_key": "b"}]


def test_the_cache_keeps_its_own_copy_shaped_as_firestore_returns_it():
    key = _key()
    _warm(key, [])
    doc = {"id": "a", "points": ("p1", "p2"), "events": [1]}
    store._patch(key, store._upsert("id", doc))
    doc["events"].append(2)
    assert store._cached(key, lambda: 1 / 0) == [{"id": "a", "points": ["p1", "p2"], "events": [1]}]


def test_a_load_overlapped_by_a_patched_write_is_not_cached():
    key = _key()
    store._invalidate(key)
    calls = []

    def loader():
        calls.append(1)
        if len(calls) == 1:
            store._patch(key, store._upsert("id", {"id": "a"}))
        return ["stale"] if len(calls) == 1 else ["fresh"]

    assert store._cached(key, loader) == ["stale"]
    assert store._cached(key, loader) == ["fresh"]


# ---- FirestoreStore against an in-memory stand-in --------------------------------
class _Snap:
    def __init__(self, id, data):
        self.id, self._data = id, data
        self.exists = data is not None

    def to_dict(self):
        return dict(self._data) if self._data is not None else None


class _Doc:
    def __init__(self, db, path, id):
        self.db, self.path, self.id = db, path, id

    def collection(self, name):
        return _Coll(self.db, self.path + (self.id, name))

    def set(self, data):
        self.db.data.setdefault(self.path, {})[self.id] = dict(data)

    def create(self, data):
        self.set(data)

    def update(self, fields):
        self.db.data[self.path][self.id].update(fields)

    def delete(self):
        self.db.data.get(self.path, {}).pop(self.id, None)

    def get(self):
        return _Snap(self.id, self.db.data.get(self.path, {}).get(self.id))


class _Coll:
    def __init__(self, db, path):
        self.db, self.path = db, path

    def document(self, id=None):
        return _Doc(self.db, self.path, id or uuid.uuid4().hex[:8])

    def stream(self):
        self.db.streams.append(self.path[-1])
        return [_Snap(k, v) for k, v in sorted(self.db.data.get(self.path, {}).items())]


class _DB:
    def __init__(self):
        self.data, self.streams = {}, []

    def collection(self, name):
        return _Coll(self, (name,))


def _store():
    s = object.__new__(store.FirestoreStore)
    s.uid, s.db = "cache-" + uuid.uuid4().hex, _DB()
    return s


def test_logging_and_annotating_a_solve_reads_attempts_once():
    s = _store()
    first = s.add_attempt({"slug": "two-sum"})
    assert [a["id"] for a in s.list_attempts()] == [first]
    second = s.add_attempt({"slug": "lru-cache"})
    s.update_attempt(first, {"rating": 4})
    rows = {a["id"]: a for a in s.list_attempts()}
    assert rows[first] == {"slug": "two-sum", "rating": 4, "id": first}
    assert rows[second]["slug"] == "lru-cache"
    assert s.db.streams == ["attempts"]


def test_answering_cards_reads_knowledge_events_once():
    s = _store()
    s.create_knowledge("knowledge_events", "app:1", {"points": ("a",)})
    assert len(s.list_knowledge("knowledge_events")) == 1
    for n in range(2, 6):
        s.create_knowledge("knowledge_events", f"app:{n}", {"points": ["a"]})
        assert len(s.list_knowledge("knowledge_events")) == n
    s.delete_knowledge("knowledge_events", "app:1")
    assert {e["_key"] for e in s.list_knowledge("knowledge_events")} == {f"app:{n}" for n in range(2, 6)}
    assert s.db.streams == ["knowledge_events"]


def test_queue_lists_are_cached_and_follow_writes():
    s = _store()
    assert s.list_approach_reviews() == [] and s.list_learning_state() == []
    s.upsert_approach_review("two-sum", {"due_date": "2026-12-07"})
    s.save_learning_state("k", {"step": 1})
    assert s.list_approach_reviews() == [{"due_date": "2026-12-07", "slug": "two-sum"}]
    assert s.list_learning_state() == [{"step": 1, "id": "k"}]
    assert sorted(s.db.streams) == ["approach_reviews", "learning_state"]


def test_reviews_enrichments_and_tracks_follow_writes():
    s = _store()
    s.list_reviews(), s.list_enrichments(), s.list_track_records("fundamentals")
    s.upsert_review("a", {"due_date": "x"})
    s.upsert_enrichment("att", {"category": "graphs"})
    s.delete_review("a")
    assert s.list_reviews() == []
    assert s.list_enrichments() == [{"category": "graphs", "attempt_id": "att"}]
    assert len(s.db.streams) == 3
