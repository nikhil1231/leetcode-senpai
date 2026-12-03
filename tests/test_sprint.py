"""Pattern sprint v2: the pure parts (sprint.py) and the AI question checks that need no model (sprint_gen.py)."""
import random

from server import sprint as S
from server import sprint_catalog, sprint_gen

NOW = 10_000_000
DAY = 86_400


def _pool(pats=None, per=6):
    out = []
    for c in pats or S.PATTERNS:
        for j in range(per):
            out.append({'key': f'{c}-{j}', 'slug': f'{c}-{j}', 'pattern': c, 'difficulty': S.DIFFICULTIES[j % 3],
                        'accepted': [c], 'source': 'library' if j < 2 else 'catalog', 'score': j})
    return out


def test_prefs_fill_defaults_and_drop_invalid_values():
    p = S.prefs({'difficulties': ['Hard', 'Bogus'], 'patterns': ['tree', 'nope'], 'size': 7, 'seconds': 90, 'ai': 1})
    assert p == {'difficulties': ['Hard'], 'patterns': ['tree'], 'size': 10, 'seconds': 90, 'ai': True}
    assert S.prefs(None) == S.DEFAULT_PREFS
    assert S.chosen_patterns(S.prefs({})) == S.PATTERNS


def test_prefs_saved_before_patterns_keep_their_categories_as_patterns():
    assert S.prefs({'categories': ['Stack', 'Tries']})['patterns'] == ['stack', 'mono_stack', 'trie']


def test_verdict_is_correct_for_the_primary_and_partial_for_another_accepted_pattern():
    acc = ['sliding_window', 'two_pointers']
    assert S.verdict('sliding_window', acc) == 'correct'
    assert S.verdict('two_pointers', acc) == 'partial'
    assert S.verdict('hash', acc) == 'wrong'
    assert S.verdict('', acc) == 'skipped'


def test_items_from_before_patterns_get_one():
    old = {'key': 'koko-eating-bananas', 'slug': 'koko-eating-bananas', 'title': 'Koko Eating Bananas',
           'category': 'Binary Search', 'accepted': ['Binary Search'], 'tags': ['Array', 'Binary Search'], 'source': 'library'}
    item = S.with_pattern(old, old['category'])
    assert item['pattern'] == 'bs_answer' and item['accepted'] == ['bs_answer', 'binary_search']
    assert item['category'] == 'Binary Search'
    ai = S.with_pattern({'key': 'ai:x', 'category': 'Trees', 'source': 'ai'})
    assert ai['pattern'] == 'tree' and ai['accepted'] == ['tree']
    assert S.with_pattern(item) is item


def test_titles_that_name_the_technique_are_hidden():
    assert S.masked_title('Sliding Window Maximum') is None
    assert S.masked_title('Implement Trie (Prefix Tree)') is None
    assert S.masked_title('Validate Binary Search Tree') == 'Validate Binary Search Tree'
    assert S.masked_title('Car Fleet') == 'Car Fleet'


def test_catalog_entries_skip_premium_and_problems_no_pattern_fits():
    row = {'slug': 'a', 'title': 'A', 'difficulty': 'Medium', 'tags': ['Tree', 'Depth-First Search'], 'paid_only': False}
    e = S.catalog_entry(row)
    assert (e['pattern'], e['accepted'], e['category']) == ('tree', ['tree'], 'Trees')
    assert S.catalog_entry({**row, 'paid_only': True}) is None
    assert S.catalog_entry({**row, 'tags': ['Database']}) is None
    assert S.catalog_entry({**row, 'tags': ['Array', 'Simulation']}) is None
    built = sprint_catalog.build([row, {**row, 'slug': 'b', 'tags': ['Database']}])
    assert list(built) == ['Trees'] and built['Trees'][0]['slug'] == 'a'


def test_weight_favours_missed_and_unseen_patterns():
    weak = S.weight({'answered': 6, 'missed': 5})
    unseen = S.weight(None)
    strong = S.weight({'answered': 10, 'missed': 0})
    assert weak > unseen > strong
    answers = [{'key': 'x', 'pattern': 'tree', 'verdict': 'partial', 'at': NOW},
               {'key': 'y', 'pattern': None, 'category': 'Trees', 'verdict': 'wrong', 'at': NOW}]   # before patterns
    assert S.pattern_stats(answers, NOW) == {'tree': {'answered': 1, 'correct': 0, 'missed': 0.5}}


def test_eligibility_brings_misses_back_after_a_day_and_rests_correct_answers():
    last = {'miss': {'verdict': 'wrong', 'at': NOW - 2 * DAY}, 'fresh_miss': {'verdict': 'partial', 'at': NOW - 3600},
            'right': {'verdict': 'correct', 'at': NOW - 3 * DAY}, 'old': {'verdict': 'correct', 'at': NOW - 30 * DAY}}
    assert S.eligibility('miss', last, NOW) == 'due'
    assert S.eligibility('fresh_miss', last, NOW) is None
    assert S.eligibility('right', last, NOW) is None
    assert S.eligibility('old', last, NOW) == 'fresh'
    assert S.eligibility('new', last, NOW) == 'fresh'


def test_compose_respects_size_filters_and_interleaves_patterns():
    p = S.prefs({'size': 20, 'difficulties': ['Easy', 'Medium'], 'patterns': ['tree', 'graph', 'stack', 'trie']})
    reps = S.compose(_pool(per=9), [], p, NOW, random.Random(8))
    assert len(reps) == 20
    assert {r['pattern'] for r in reps} <= {'tree', 'graph', 'stack', 'trie'}
    assert {r['difficulty'] for r in reps} <= {'Easy', 'Medium'}
    assert len({r['key'] for r in reps}) == 20
    assert all(a['pattern'] != b['pattern'] for a, b in zip(reps, reps[1:]))
    assert all(r['reason'] and not r['returning'] for r in reps)


def test_compose_brings_back_due_misses_but_not_recent_correct_answers():
    answers = [{'key': 'tree-1', 'pattern': 'tree', 'verdict': 'wrong', 'at': NOW - 2 * DAY},
               {'key': 'tree-0', 'pattern': 'tree', 'verdict': 'correct', 'at': NOW - DAY}]
    p = S.prefs({'size': 10, 'patterns': ['tree', 'graph']})
    reps = S.compose(_pool(['tree', 'graph']), answers, p, NOW, random.Random(8))
    keys = [r['key'] for r in reps]
    assert 'tree-1' in keys and 'tree-0' not in keys
    back = next(r for r in reps if r['key'] == 'tree-1')
    assert back['returning'] and 'missed' in back['reason']


def test_compose_mixes_in_unseen_ai_questions_only_when_asked():
    ai = [{'key': f'ai:q{i}', 'pattern': 'tree', 'difficulty': 'Medium', 'source': 'ai', 'created_at': i,
           'seen_at': NOW if i == 0 else None} for i in range(4)]
    p = S.prefs({'size': 10, 'patterns': ['tree', 'graph'], 'difficulties': ['Medium', 'Easy', 'Hard']})
    off = S.compose(_pool(['tree', 'graph']), [], p, NOW, random.Random(8), ai)
    assert not any(r['source'] == 'ai' for r in off)
    on = S.compose(_pool(['tree', 'graph']), [], {**p, 'ai': True}, NOW, random.Random(8), ai)
    used = [r['key'] for r in on if r['source'] == 'ai']
    assert used and 'ai:q0' not in used               # a seen question is not served again
    assert used == sorted(used)                       # in the order they were written


def test_compose_with_one_pattern_fills_the_round_from_it():
    p = S.prefs({'size': 10, 'patterns': ['trie'], 'difficulties': list(S.DIFFICULTIES)})
    reps = S.compose(_pool(['trie'], per=12), [], p, NOW, random.Random(8))
    assert len(reps) == 10 and {r['pattern'] for r in reps} == {'trie'}


def test_a_pattern_needs_a_block_once_every_block_has_been_entered():
    assert S.needs_block([])
    unopened = [{'id': 'a', 'block': 'trees-1', 'created_at': 1}, {'id': 'b', 'block': 'trees-1', 'created_at': 2}]
    assert not S.needs_block(unopened)
    opened = [{**unopened[0], 'seen_at': 5}, unopened[1]]
    assert S.needs_block(opened)
    assert not S.needs_block(opened, generating=True)
    assert not S.needs_block(opened + [{'id': 'c', 'block': 'trees-2', 'created_at': 9}])
    assert S.next_block_id('heap', [{'category': 'Heap / Priority Queue', 'block': 'x'}]) == 'heap-2'   # an older record
    assert S.next_block_id('mono_stack', []) == 'mono-stack-1'
    assert S.ai_status([{'category': 'Trees'}, {'pattern': 'bfs', 'category': 'Graphs'}], patterns=['tree', 'bfs', 'graph']) == {
        'tree': {'ready': 1, 'total': 1, 'generating': False}, 'bfs': {'ready': 1, 'total': 1, 'generating': False},
        'graph': {'ready': 0, 'total': 0, 'generating': False}}
    assert S.block_difficulties(['Easy', 'Hard', 'Medium'], 5) == ['Medium', 'Easy', 'Hard', 'Medium', 'Easy']


STATEMENT = ('<p>Given an array of daily prices, return the length of the longest stretch with at most k distinct '
             'prices.</p><p><strong>Example 1:</strong></p><pre>Input: prices = [1,2,1,3], k = 2\nOutput: 3</pre>'
             '<p><strong>Example 2:</strong></p><pre>Input: prices = [4,4], k = 1\nOutput: 2</pre>'
             '<p><strong>Constraints:</strong></p><ul><li><code>1 &lt;= n &lt;= 10^5</code></li></ul>')
SPEC = {'pattern': 'sliding_window', 'difficulty': 'Medium', 'block': 'sliding-window-1', 'taken_titles': ['Fruit Into Baskets']}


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


def test_long_story_set_ups_are_rejected_and_framings_rotate():
    story = '<p>' + 'The gallery keeps a ledger of every lantern it lends. ' * 15 + '</p>'
    assert any('before the examples' in p for p in sprint_gen.structure_problems('Prices', story + STATEMENT, SPEC))
    prompts = [sprint_gen.writer_prompt({**SPEC, 'frame': f}) for f in sprint_gen.FRAMES]
    assert all('Framing:' in p for p in prompts) and sum('Plain: no story' in p for p in prompts) >= 3


def test_unseen_questions_from_older_writing_rules_are_not_served():
    old, seen_old = {'status': 'ready'}, {'status': 'ready', 'seen_at': 5.0}
    new, dropped = {'status': 'ready', 'gen': sprint_gen.GEN}, {'status': 'discarded', 'gen': sprint_gen.GEN}
    assert [sprint_gen.current(q) for q in (old, seen_old, new, dropped)] == [False, True, True, False]


def test_a_blind_check_must_agree_on_the_pattern_examples_and_difficulty():
    q = {'pattern': 'sliding_window', 'difficulty': 'Medium'}
    good = {'pattern': 'Sliding window', 'also': ['Two pointers', 'Bogus', 'Sliding window'], 'difficulty': 'Medium',
            'examples': [{'n': 1, 'matches': True}, {'n': 2, 'matches': True}], 'well_posed': True, 'issues': []}
    assert sprint_gen.check(q, good) == (True, [], ['two_pointers'])
    ok, problems, _ = sprint_gen.check(q, {**good, 'pattern': 'Two pointers'})
    assert not ok and 'read it as Two pointers' in problems[0]
    ok, problems, _ = sprint_gen.check(q, {**good, 'examples': [{'n': 1, 'matches': True}, {'n': 2, 'matches': False}]})
    assert not ok and 'example 2' in problems[0]
    assert not sprint_gen.check({**q, 'difficulty': 'Easy'}, good)[0]
    ok, problems, _ = sprint_gen.check(q, {**good, 'difficulty': 'Hard'})    # harder than its label fails
    assert not ok and 'too hard' in problems[0]
    assert sprint_gen.check(q, {**good, 'difficulty': 'Easy'})[0]           # a step easier is fine
    assert not sprint_gen.check(q, {**good, 'well_posed': False, 'issues': ['k may be 0']})[0]


def test_make_repairs_once_then_returns_a_verified_question(monkeypatch):
    calls = []
    replies = iter([
        {'title': 'Stretch Of Prices', 'statement_html': STATEMENT, 'signal': 's', 'tags': ['Array']},
        {'pattern': 'Two pointers', 'difficulty': 'Medium', 'examples': [{'n': 1, 'matches': True}, {'n': 2, 'matches': True}],
         'well_posed': True},
        {'title': 'Longest Calm Stretch', 'statement_html': STATEMENT, 'signal': 's', 'tags': ['Array']},
        {'pattern': 'Sliding window', 'also': [], 'difficulty': 'Medium',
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
    assert q['title'] == 'Longest Calm Stretch' and q['accepted'] == ['sliding_window']
    assert (q['pattern'], q['category']) == ('sliding_window', 'Sliding Window')
    assert q['verify']['attempts'] == 2
    assert 'read it as Two pointers' in calls[2]
    assert 'Sliding window' in calls[0] and 'Monotonic stack' in calls[0]   # the writer sees the pattern list          # the repair saw why the first one failed


async def test_a_block_opened_while_it_was_written_is_followed_by_the_next(monkeypatch):
    from tests.fake_store import FakeStore
    store = FakeStore('u')
    monkeypatch.setattr(sprint_gen, 'get_store', lambda uid: store)
    written = []

    def fake_make(spec):
        n = len(written)
        written.append(spec['block'])
        q = {'id': f'q{n}', 'key': f'ai:q{n}', 'pattern': spec['pattern'], 'block': spec['block'], 'title': f'T{n}',
             'difficulty': spec['difficulty'], 'created_at': n, 'seen_at': None, 'status': 'ready', 'gen': sprint_gen.GEN}
        if n == 0:
            q['seen_at'] = 1.0       # the learner opened the first block before it was finished
        return q
    monkeypatch.setattr(sprint_gen, 'make', fake_make)
    sprint_gen._busy.add(('u', 'tree'))
    await sprint_gen.write_block('u', 'tree', ['Medium'], [])
    assert written == ['tree-1'] * S.BLOCK_SIZE + ['tree-2'] * S.BLOCK_SIZE
    assert ('u', 'tree') not in sprint_gen._busy
