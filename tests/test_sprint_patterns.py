"""The sprint's pattern set and how a problem's tags, curated category and title map onto it. Pure."""
from server import sprint_patterns as P
from server.neetcode150 import CATEGORY_ORDER


def test_every_pattern_has_a_home_category_and_a_group():
    assert len(P.IDS) == len(set(P.IDS)) == 24
    assert all(p['home'] in CATEGORY_ORDER and p['group'] in P.GROUPS and p['about'] for p in P.PATTERNS)
    assert set(P.DEFAULT) == set(CATEGORY_ORDER)          # every NeetCode category maps back to a pattern
    assert all(P.home(P.DEFAULT[c]) == c for c in CATEGORY_ORDER)
    assert set(P.PRIORITY) == set(P.IDS)
    assert all(p in P.BY_ID and all(a in P.BY_ID for a in extra) for p, extra in P.OVERRIDES.values())


def test_the_curated_category_picks_among_the_tagged_patterns():
    tags = ['Array', 'Hash Table', 'Sliding Window', 'Two Pointers']
    assert P.classify('x', tags, 'Sliding Window') == ('sliding_window', ['sliding_window', 'two_pointers'])
    assert P.classify('x', tags, 'Two Pointers')[0] == 'two_pointers'
    assert P.classify('x', tags, None)[0] == 'sliding_window'       # no category: the most telling tag
    assert P.classify('x', ['Array'], 'Greedy') == ('greedy', ['greedy'])
    assert P.classify('x', [], 'Graphs')[0] == 'graph'           # untagged: the category's commoner pattern
    assert P.classify('x', [], 'Advanced Graphs')[0] == 'shortest_path'


def test_a_monotonic_stack_beats_a_plain_stack():
    assert P.classify('x', ['Array', 'Stack', 'Monotonic Stack'], 'Stack')[0] == 'mono_stack'
    assert P.classify('x', ['String', 'Stack'], 'Stack') == ('stack', ['stack'])


def test_graph_problems_split_into_traversal_and_bfs_by_the_dfs_tag():
    both = ['Depth-First Search', 'Breadth-First Search', 'Graph Theory', 'Hash Table']
    assert P.classify('clone', both, 'Graphs') == ('graph', ['graph', 'bfs'])
    assert P.classify('steps', ['Breadth-First Search', 'Graph Theory', 'Array'], 'Graphs')[0] == 'bfs'
    assert P.classify('x', ['Union-Find', 'Graph Theory'], None)[0] == 'graph'
    assert 'union_find' in P.classify('x', ['Union-Find', 'Graph Theory'], None)[1]


def test_a_tree_accepts_bfs_but_not_graph_traversal():
    tags = ['Tree', 'Depth-First Search', 'Breadth-First Search', 'Binary Tree']
    assert P.classify('depth', tags, 'Trees') == ('tree', ['tree', 'bfs'])


def test_dp_splits_on_a_matrix():
    assert P.classify('x', ['Array', 'Dynamic Programming'], '1-D DP')[0] == 'dp1'
    assert P.classify('x', ['Array', 'Dynamic Programming', 'Matrix'], None)[0] == 'dp2'


def test_titles_fill_gaps_in_the_tags():
    assert P.classify('x', ['Array', 'Sorting'], None, 'Remove Covered Intervals')[0] == 'intervals'
    assert P.classify('x', ['Array', 'Sweep Line'], None, 'Brightest Position')[0] == 'intervals'
    assert P.classify('x', ['Array', 'Binary Search'], None, 'Minimum Speed to Arrive on Time')[0] == 'bs_answer'
    assert P.classify('x', ['Array', 'Binary Search'], None, 'Search Insert Position')[0] == 'binary_search'


def test_overrides_win_where_tags_mislead():
    assert P.classify('koko-eating-bananas', ['Array', 'Binary Search'], 'Binary Search') == \
        ('bs_answer', ['bs_answer', 'binary_search'])
    assert P.classify('course-schedule', ['Depth-First Search', 'Graph Theory', 'Topological Sort'], 'Graphs')[0] == 'topo'
    assert P.classify('top-k-frequent-elements', ['Hash Table', 'Heap (Priority Queue)'], 'Arrays & Hashing')[0] == 'heap'


def test_generic_patterns_are_never_a_second_answer():
    _, acc = P.classify('x', ['Hash Table', 'Math', 'Two Pointers'], 'Two Pointers')
    assert acc == ['two_pointers']
    assert P.classify('x', ['Hash Table', 'Counting'], 'Arrays & Hashing') == ('hash', ['hash'])


def test_nothing_fits_a_database_problem():
    assert P.classify('x', ['Database'], None) == (None, [])


def test_resolve_reads_ids_labels_and_old_categories():
    assert P.resolve('mono_stack') == 'mono_stack'
    assert P.resolve('Monotonic stack') == 'mono_stack'
    assert P.resolve('Heap / Priority Queue') == 'heap'
    assert P.resolve('Arrays & Hashing') == 'hash'
    assert P.resolve('nonsense') is None


def test_the_web_app_lists_the_same_patterns_in_the_same_order():
    import pathlib
    import re
    src = (pathlib.Path(__file__).parents[1] / 'web/src/features/run/sprint/model.ts').read_text()
    block = src[src.index('export const PATTERNS'):src.index('].map(')]
    rows = re.findall(r'\["([^"]+)", "([^"]+)", "([^"]+)"\]', block)
    assert rows == [(p['id'], p['label'], p['group']) for p in P.PATTERNS]
