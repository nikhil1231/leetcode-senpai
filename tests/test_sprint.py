"""Pattern sprint v2: the pure parts (sprint.py) and the AI question checks that need no model (sprint_gen.py)."""
import random

from server import sprint as S
from server import sprint_catalog, sprint_gen

NOW = 10_000_000
DAY = 86_400


def _pool(cats=None, per=6):
    out = []
    for c in cats or S.CATEGORIES:
        for j in range(per):
            out.append({'key': f'{c}-{j}', 'slug': f'{c}-{j}', 'category': c, 'difficulty': S.DIFFICULTIES[j % 3],
                        'accepted': [c], 'source': 'library' if j < 2 else 'catalog', 'score': j})
    return out


def test_prefs_fill_defaults_and_drop_invalid_values():
    p = S.prefs({'difficulties': ['Hard', 'Bogus'], 'categories': ['Trees', 'Nope'], 'size': 7, 'seconds': 90, 'ai': 1})
    assert p == {'difficulties': ['Hard'], 'categories': ['Trees'], 'size': 10, 'seconds': 90, 'ai': True}
    assert S.prefs(None) == S.DEFAULT_PREFS
    assert S.chosen_categories(S.prefs({})) == S.CATEGORIES


def test_verdict_is_correct_for_the_primary_and_partial_for_a_tag_supported_category():
    acc = S.accepted('Sliding Window', ['Array', 'Hash Table', 'Sliding Window', 'Two Pointers'])
    assert acc == ['Sliding Window', 'Two Pointers']           # Arrays & Hashing is too generic to count
    assert S.verdict('Sliding Window', acc) == 'correct'
    assert S.verdict('Two Pointers', acc) == 'partial'
    assert S.verdict('Arrays & Hashing', acc) == 'wrong'
    assert S.verdict('', acc) == 'skipped'


def test_dynamic_programming_tags_split_by_matrix():
    assert S.tag_categories(['Dynamic Programming', 'Matrix']) == {'2-D DP', 'Math & Geometry'}
    assert S.tag_categories(['Dynamic Programming', 'String']) == {'1-D DP', 'Arrays & Hashing'}


def test_titles_that_name_the_technique_are_hidden():
    assert S.masked_title('Sliding Window Maximum') is None
    assert S.masked_title('Implement Trie (Prefix Tree)') is None
    assert S.masked_title('Validate Binary Search Tree') == 'Validate Binary Search Tree'
    assert S.masked_title('Car Fleet') == 'Car Fleet'


def test_catalog_entries_skip_premium_and_non_dsa_problems():
    row = {'slug': 'a', 'title': 'A', 'difficulty': 'Medium', 'tags': ['Tree'], 'paid_only': False}
    assert S.catalog_entry(row, 'Trees')['accepted'] == ['Trees']
    assert S.catalog_entry({**row, 'paid_only': True}, 'Trees') is None
    assert S.catalog_entry(row, 'Unclassified') is None
    assert S.catalog_entry(row, 'SQL Joins') is None
    built = sprint_catalog.build([row, {**row, 'slug': 'b', 'tags': ['Database']}])
    assert list(built) == ['Trees'] and built['Trees'][0]['slug'] == 'a'


def test_category_weight_favours_missed_and_unseen_categories():
    weak = S.category_weight({'answered': 6, 'missed': 5})
    unseen = S.category_weight(None)
    strong = S.category_weight({'answered': 10, 'missed': 0})
    assert weak > unseen > strong
    assert S.category_stats([{'key': 'x', 'category': 'Trees', 'verdict': 'partial', 'at': NOW}], NOW) == \
        {'Trees': {'answered': 1, 'correct': 0, 'missed': 0.5}}


def test_eligibility_brings_misses_back_after_a_day_and_rests_correct_answers():
    last = {'miss': {'verdict': 'wrong', 'at': NOW - 2 * DAY}, 'fresh_miss': {'verdict': 'partial', 'at': NOW - 3600},
            'right': {'verdict': 'correct', 'at': NOW - 3 * DAY}, 'old': {'verdict': 'correct', 'at': NOW - 30 * DAY}}
    assert S.eligibility('miss', last, NOW) == 'due'
    assert S.eligibility('fresh_miss', last, NOW) is None
    assert S.eligibility('right', last, NOW) is None
    assert S.eligibility('old', last, NOW) == 'fresh'
    assert S.eligibility('new', last, NOW) == 'fresh'


def test_compose_respects_size_filters_and_interleaves_categories():
    p = S.prefs({'size': 20, 'difficulties': ['Easy', 'Medium'], 'categories': ['Trees', 'Graphs', 'Stack', 'Tries']})
    reps = S.compose(_pool(per=9), [], p, NOW, random.Random(8))
    assert len(reps) == 20
    assert {r['category'] for r in reps} <= {'Trees', 'Graphs', 'Stack', 'Tries'}
    assert {r['difficulty'] for r in reps} <= {'Easy', 'Medium'}
    assert len({r['key'] for r in reps}) == 20
    assert all(a['category'] != b['category'] for a, b in zip(reps, reps[1:]))
    assert all(r['reason'] and not r['returning'] for r in reps)


def test_compose_brings_back_due_misses_but_not_recent_correct_answers():
    answers = [{'key': 'Trees-1', 'category': 'Trees', 'verdict': 'wrong', 'at': NOW - 2 * DAY},
               {'key': 'Trees-0', 'category': 'Trees', 'verdict': 'correct', 'at': NOW - DAY}]
    p = S.prefs({'size': 10, 'categories': ['Trees', 'Graphs']})
    reps = S.compose(_pool(['Trees', 'Graphs']), answers, p, NOW, random.Random(8))
    keys = [r['key'] for r in reps]
    assert 'Trees-1' in keys and 'Trees-0' not in keys
    back = next(r for r in reps if r['key'] == 'Trees-1')
    assert back['returning'] and 'missed' in back['reason']


def test_compose_mixes_in_unseen_ai_questions_only_when_asked():
    ai = [{'key': f'ai:q{i}', 'category': 'Trees', 'difficulty': 'Medium', 'source': 'ai', 'created_at': i,
           'seen_at': NOW if i == 0 else None} for i in range(4)]
    p = S.prefs({'size': 10, 'categories': ['Trees', 'Graphs'], 'difficulties': ['Medium', 'Easy', 'Hard']})
    off = S.compose(_pool(['Trees', 'Graphs']), [], p, NOW, random.Random(8), ai)
    assert not any(r['source'] == 'ai' for r in off)
    on = S.compose(_pool(['Trees', 'Graphs']), [], {**p, 'ai': True}, NOW, random.Random(8), ai)
    used = [r['key'] for r in on if r['source'] == 'ai']
    assert used and 'ai:q0' not in used               # a seen question is not served again
    assert used == sorted(used)                       # in the order they were written


def test_compose_with_one_category_fills_the_round_from_it():
    p = S.prefs({'size': 10, 'categories': ['Tries'], 'difficulties': list(S.DIFFICULTIES)})
    reps = S.compose(_pool(['Tries'], per=12), [], p, NOW, random.Random(8))
    assert len(reps) == 10 and {r['category'] for r in reps} == {'Tries'}


def test_a_category_needs_a_block_once_every_block_has_been_entered():
    assert S.needs_block([])
    unopened = [{'id': 'a', 'block': 'trees-1', 'created_at': 1}, {'id': 'b', 'block': 'trees-1', 'created_at': 2}]
    assert not S.needs_block(unopened)
    opened = [{**unopened[0], 'seen_at': 5}, unopened[1]]
    assert S.needs_block(opened)
    assert not S.needs_block(opened, generating=True)
    assert not S.needs_block(opened + [{'id': 'c', 'block': 'trees-2', 'created_at': 9}])
    assert S.next_block_id('Heap / Priority Queue', [{'category': 'Heap / Priority Queue', 'block': 'x'}]) == 'heap-priority-queue-2'
    assert S.block_difficulties(['Easy', 'Hard', 'Medium'], 5) == ['Medium', 'Easy', 'Hard', 'Medium', 'Easy']


STATEMENT = ('<p>Given an array of daily prices, return the length of the longest stretch with at most k distinct '
             'prices.</p><p><strong>Example 1:</strong></p><pre>Input: prices = [1,2,1,3], k = 2\nOutput: 3</pre>'
             '<p><strong>Example 2:</strong></p><pre>Input: prices = [4,4], k = 1\nOutput: 2</pre>'
             '<p><strong>Constraints:</strong></p><ul><li><code>1 &lt;= n &lt;= 10^5</code></li></ul>')
SPEC = {'category': 'Sliding Window', 'difficulty': 'Medium', 'block': 'sliding-window-1', 'taken_titles': ['Fruit Into Baskets']}


def test_structure_checks_reject_leaks_missing_sections_and_taken_titles():
    assert sprint_gen.structure_problems('Stretch Of Prices', STATEMENT, SPEC) == []
    assert any('names the technique' in p for p in
               sprint_gen.structure_problems('Prices', STATEMENT.replace('stretch', 'sliding window'), SPEC))
    assert any('Constraints' in p for p in
               sprint_gen.structure_problems('Prices', STATEMENT.replace('Constraints', 'Limits'), SPEC))
    assert any('already' in p for p in sprint_gen.structure_problems('Fruit into baskets', STATEMENT, SPEC))
    q = sprint_gen.assemble(SPEC, {'title': 'Stretch Of Prices', 'statement_html': STATEMENT + '<script>x</script>',
                                   'signal': 'longest contiguous run under a limit', 'tags': ['Array']}, 'm')
    assert '<script>' not in q['statement_html'] and q['key'] == 'ai:' + q['id'] and q['seen_at'] is None


def test_a_blind_check_must_agree_on_the_category_examples_and_difficulty():
    q = {'category': 'Sliding Window', 'difficulty': 'Medium'}
    good = {'category': 'Sliding Window', 'also': ['Two Pointers', 'Bogus'], 'difficulty': 'Hard',
            'examples': [{'n': 1, 'matches': True}, {'n': 2, 'matches': True}], 'well_posed': True, 'issues': []}
    assert sprint_gen.check(q, good) == (True, [], ['Two Pointers'])
    ok, problems, _ = sprint_gen.check(q, {**good, 'category': 'Two Pointers'})
    assert not ok and 'read it as Two Pointers' in problems[0]
    ok, problems, _ = sprint_gen.check(q, {**good, 'examples': [{'n': 1, 'matches': True}, {'n': 2, 'matches': False}]})
    assert not ok and 'example 2' in problems[0]
    assert not sprint_gen.check({**q, 'difficulty': 'Easy'}, good)[0]
    assert not sprint_gen.check(q, {**good, 'well_posed': False, 'issues': ['k may be 0']})[0]


def test_make_repairs_once_then_returns_a_verified_question(monkeypatch):
    calls = []
    replies = iter([
        {'title': 'Stretch Of Prices', 'statement_html': STATEMENT, 'signal': 's', 'tags': ['Array']},
        {'category': 'Two Pointers', 'difficulty': 'Medium', 'examples': [{'n': 1, 'matches': True}, {'n': 2, 'matches': True}],
         'well_posed': True},
        {'title': 'Longest Calm Stretch', 'statement_html': STATEMENT, 'signal': 's', 'tags': ['Array']},
        {'category': 'Sliding Window', 'also': [], 'difficulty': 'Medium',
         'examples': [{'n': 1, 'matches': True}, {'n': 2, 'matches': True}], 'well_posed': True},
    ])

    def fake_ask(area, system, user, **kw):
        calls.append(user)
        data = next(replies)
        if kw.get('check'):
            kw['check'](data)
        return data, 'model-x'
    monkeypatch.setattr(sprint_gen.model_io, 'ask_json', fake_ask)
    q = sprint_gen.make(SPEC)
    assert q['title'] == 'Longest Calm Stretch' and q['accepted'] == ['Sliding Window']
    assert q['verify']['attempts'] == 2
    assert 'read it as Two Pointers' in calls[2]          # the repair saw why the first one failed


def test_interval_problems_are_filed_under_intervals_despite_having_no_tag():
    row = {'slug': 'x-unknown', 'title': 'Remove Covered Intervals', 'difficulty': 'Medium', 'tags': ['Array', 'Sorting']}
    assert sprint_catalog.category(row) == 'Intervals'
    assert sprint_catalog.category({**row, 'title': 'Brightest Position', 'tags': ['Array', 'Line Sweep']}) == 'Intervals'
    assert sprint_catalog.category({**row, 'title': 'Interval Tree Paths', 'tags': ['Tree']}) == 'Trees'


async def test_a_block_opened_while_it_was_written_is_followed_by_the_next(monkeypatch):
    from tests.fake_store import FakeStore
    store = FakeStore('u')
    monkeypatch.setattr(sprint_gen, 'get_store', lambda uid: store)
    written = []

    def fake_make(spec):
        n = len(written)
        written.append(spec['block'])
        q = {'id': f'q{n}', 'key': f'ai:q{n}', 'category': spec['category'], 'block': spec['block'], 'title': f'T{n}',
             'difficulty': spec['difficulty'], 'created_at': n, 'seen_at': None, 'status': 'ready'}
        if n == 0:
            q['seen_at'] = 1.0       # the learner opened the first block before it was finished
        return q
    monkeypatch.setattr(sprint_gen, 'make', fake_make)
    sprint_gen._busy.add(('u', 'Trees'))
    await sprint_gen.write_block('u', 'Trees', ['Medium'], [])
    assert written == ['trees-1'] * S.BLOCK_SIZE + ['trees-2'] * S.BLOCK_SIZE
    assert ('u', 'Trees') not in sprint_gen._busy
