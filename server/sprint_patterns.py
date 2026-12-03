"""The patterns a pattern sprint asks for: techniques you decide to use, not the input type a statement already names.

NeetCode's categories mix the two ("Trees" is an input, "Sliding Window" a technique) and fold several techniques into
"Arrays & Hashing" and "Stack". The sprint uses this finer set instead. Each pattern has a home NeetCode category, so
sprint answers still feed the per-category analytics, the scheduler and insights unchanged.

A problem's primary pattern comes from its LeetCode tags (which name techniques fairly well), constrained by the
library's curated category when there is one, with a few hand-checked overrides where the tags mislead. Every other
pattern its tags support is also accepted, as a partial answer. Pure: no I/O."""
import re

# (id, label, group, home NeetCode category, what it is, for the writer and the setup screen)
_ROWS = [
    ('hash', 'Hash map / counting', 'Arrays and strings', 'Arrays & Hashing',
     'Look things up or count them in a hash map or set: complements, frequencies, seen-before, grouping by a key.'),
    ('prefix', 'Prefix sums', 'Arrays and strings', 'Arrays & Hashing',
     'Running totals (or products) so any range, or every "everything except i", is answered in constant time.'),
    ('two_pointers', 'Two pointers', 'Arrays and strings', 'Two Pointers',
     'Two indices moving towards each other or in step, usually over sorted input or a string read from both ends.'),
    ('sliding_window', 'Sliding window', 'Arrays and strings', 'Sliding Window',
     'A contiguous range that grows on the right and shrinks on the left while a condition holds.'),
    ('binary_search', 'Binary search', 'Search', 'Binary Search',
     'Halve a sorted array, or a rotated or implicitly sorted one, to find a position.'),
    ('bs_answer', 'Binary search on the answer', 'Search', 'Binary Search',
     'Guess the answer and check it: the smallest speed, capacity or maximum for which a monotonic test passes.'),
    ('stack', 'Stack', 'Stacks and heaps', 'Stack',
     'Last in, first out: matching brackets, evaluating expressions, undoing, simulating a process.'),
    ('mono_stack', 'Monotonic stack', 'Stacks and heaps', 'Stack',
     'A stack kept in increasing or decreasing order to find the next greater or smaller element for every item.'),
    ('heap', 'Heap / top-k', 'Stacks and heaps', 'Heap / Priority Queue',
     'A priority queue for the k best, a running median, merging sorted streams or always taking the next smallest.'),
    ('intervals', 'Intervals', 'Ordering', 'Intervals',
     'Sort ranges by start (or end), then merge, insert or sweep over them.'),
    ('greedy', 'Greedy', 'Ordering', 'Greedy',
     'Take the locally best choice at each step, with an argument that it never needs undoing.'),
    ('tree', 'Tree recursion', 'Trees and graphs', 'Trees',
     'A recursive depth-first walk that returns values up the tree or passes bounds down it.'),
    ('bfs', 'BFS', 'Trees and graphs', 'Graphs',
     'Level by level from one or many sources: levels of a tree, fewest steps in an unweighted grid or graph.'),
    ('graph', 'Graph traversal', 'Trees and graphs', 'Graphs',
     'Visit everything reachable with depth-first search: islands, regions, cloning, cycle checks.'),
    ('union_find', 'Union-find', 'Trees and graphs', 'Graphs',
     'Merge sets as edges arrive and ask whether two things are already connected.'),
    ('topo', 'Topological sort', 'Trees and graphs', 'Advanced Graphs',
     'Order the nodes of a directed graph so each comes after its prerequisites, or show there is a cycle.'),
    ('shortest_path', 'Shortest path (weighted)', 'Trees and graphs', 'Advanced Graphs',
     'Cheapest route when edges have costs: Dijkstra, Bellman-Ford, or a spanning tree for the cheapest connection.'),
    ('backtracking', 'Backtracking', 'Search spaces', 'Backtracking',
     'Build every candidate choice by choice, undoing each choice: subsets, permutations, placements.'),
    ('dp1', '1-D DP', 'Search spaces', '1-D DP',
     'The answer for i is built from answers for smaller i: one index of state.'),
    ('dp2', '2-D / grid / string DP', 'Search spaces', '2-D DP',
     'Two indices of state: a grid, two strings, or an index with a remaining budget.'),
    ('trie', 'Trie', 'Specialised', 'Tries',
     'A prefix tree for many words: prefix lookups, autocomplete, searching a board for a dictionary.'),
    ('linked_list', 'Linked-list pointers', 'Specialised', 'Linked List',
     'Rewire or walk nodes with fast and slow pointers, reversal or a dummy head.'),
    ('bits', 'Bit manipulation', 'Specialised', 'Bit Manipulation',
     'XOR, masks and shifts on the binary representation.'),
    ('math', 'Math', 'Specialised', 'Math & Geometry',
     'A formula, number property or geometric fact does the work: digits, primes, rotations, coordinates.'),
]
PATTERNS = [{'id': r[0], 'label': r[1], 'group': r[2], 'home': r[3], 'about': r[4]} for r in _ROWS]
IDS = [p['id'] for p in PATTERNS]
BY_ID = {p['id']: p for p in PATTERNS}
BY_LABEL = {p['label']: p['id'] for p in PATTERNS}
GROUPS = list(dict.fromkeys(p['group'] for p in PATTERNS))
GENERIC = {'hash', 'math'}     # tagged on everything: a second answer only when it is the primary

# Each tag's pattern, under LeetCode's old and current tag names. Tree tags count as tree recursion; DFS on its own
# is graph traversal.
TAG = {
    'Hash Table': 'hash', 'Counting': 'hash', 'Prefix Sum': 'prefix', 'Two Pointers': 'two_pointers',
    'Sliding Window': 'sliding_window', 'Binary Search': 'binary_search', 'Stack': 'stack',
    'Monotonic Stack': 'mono_stack', 'Monotonic Queue': 'mono_stack', 'Heap (Priority Queue)': 'heap',
    'Line Sweep': 'intervals', 'Sweep Line': 'intervals', 'Greedy': 'greedy', 'Tree': 'tree', 'Binary Tree': 'tree', 'Binary Search Tree': 'tree',
    'Breadth-First Search': 'bfs', 'Depth-First Search': 'graph', 'Graph': 'graph', 'Graph Theory': 'graph',
    'Union Find': 'union_find', 'Union-Find': 'union_find', 'Topological Sort': 'topo', 'Shortest Path': 'shortest_path',
    "Dijkstra's Algorithm": 'shortest_path', 'Minimum Spanning Tree': 'shortest_path',
    'Backtracking': 'backtracking', 'Trie': 'trie', 'Linked List': 'linked_list', 'Bit Manipulation': 'bits',
    'Bitmask': 'bits', 'Math': 'math', 'Geometry': 'math', 'Number Theory': 'math', 'Combinatorics': 'math',
}
# When a problem has several, the most telling one wins (a tagged monotonic stack beats a tagged stack).
PRIORITY = ['topo', 'shortest_path', 'trie', 'mono_stack', 'sliding_window', 'backtracking', 'dp2', 'dp1',
            'bs_answer', 'binary_search', 'heap', 'prefix', 'intervals', 'linked_list', 'tree', 'bfs', 'graph',
            'union_find', 'stack', 'two_pointers', 'bits', 'greedy', 'hash', 'math']
DEFAULT = {p['home']: p['id'] for p in reversed(PATTERNS)}   # each NeetCode category's first pattern
DEFAULT.update({'Arrays & Hashing': 'hash', 'Graphs': 'graph', 'Advanced Graphs': 'shortest_path'})   # the commoner one
INTERVALS = re.compile(r'\b(intervals?|meeting rooms?|overlapping|ranges? to)\b', re.I)
# A binary-searched title asking for the least or most of a quantity is usually a search over the answer.
ON_ANSWER = re.compile(r'\b(minimi[sz]ed? (the )?maximum|maximi[sz]ed? (the )?minimum|minimum (speed|time|limit|capacity|days))\b', re.I)

# Hand-checked where tags mislead: (primary, extra accepted).
OVERRIDES = {
    'koko-eating-bananas': ('bs_answer', ['binary_search']),
    'capacity-to-ship-packages-within-d-days': ('bs_answer', ['binary_search']),
    'split-array-largest-sum': ('bs_answer', ['binary_search', 'dp2']),
    'minimized-maximum-of-products-distributed-to-any-store': ('bs_answer', ['binary_search']),
    'find-the-smallest-divisor-given-a-threshold': ('bs_answer', ['binary_search']),
    'magnetic-force-between-two-balls': ('bs_answer', ['binary_search']),
    'minimum-number-of-days-to-make-m-bouquets': ('bs_answer', ['binary_search']),
    'minimum-time-to-complete-trips': ('bs_answer', ['binary_search']),
    'maximum-candies-allocated-to-k-children': ('bs_answer', ['binary_search']),
    'kth-smallest-element-in-a-sorted-matrix': ('heap', ['bs_answer', 'binary_search']),
    'find-k-th-smallest-pair-distance': ('bs_answer', ['binary_search', 'two_pointers']),
    'median-of-two-sorted-arrays': ('binary_search', []),
    'time-based-key-value-store': ('binary_search', ['hash']),
    'redundant-connection': ('union_find', ['graph']),
    'number-of-connected-components-in-an-undirected-graph': ('union_find', ['graph', 'bfs']),
    'graph-valid-tree': ('union_find', ['graph', 'bfs']),
    'accounts-merge': ('union_find', ['graph']),
    'number-of-provinces': ('graph', ['union_find', 'bfs']),
    'number-of-islands': ('graph', ['bfs', 'union_find']),
    'max-area-of-island': ('graph', ['bfs', 'union_find']),
    'rotting-oranges': ('bfs', ['graph']),
    'walls-and-gates': ('bfs', ['graph']),
    'shortest-path-in-binary-matrix': ('bfs', []),
    'word-ladder': ('bfs', ['hash']),
    'open-the-lock': ('bfs', ['hash']),
    'binary-tree-level-order-traversal': ('bfs', ['tree']),
    'binary-tree-right-side-view': ('bfs', ['tree']),
    'course-schedule': ('topo', ['graph']),
    'course-schedule-ii': ('topo', ['graph']),
    'alien-dictionary': ('topo', ['graph']),
    'min-cost-to-connect-all-points': ('shortest_path', ['union_find', 'greedy']),
    'network-delay-time': ('shortest_path', ['heap']),
    'swim-in-rising-water': ('shortest_path', ['heap', 'bs_answer', 'union_find']),
    'cheapest-flights-within-k-stops': ('shortest_path', ['bfs', 'dp2']),
    'reconstruct-itinerary': ('graph', []),
    'clone-graph': ('graph', ['bfs', 'hash']),
    'pacific-atlantic-water-flow': ('graph', ['bfs']),
    'surrounded-regions': ('graph', ['bfs', 'union_find']),
    'top-k-frequent-elements': ('heap', ['hash']),
    'kth-largest-element-in-an-array': ('heap', ['two_pointers']),
    'k-closest-points-to-origin': ('heap', ['math']),
    'task-scheduler': ('greedy', ['heap', 'hash']),
    'product-of-array-except-self': ('prefix', []),
    'subarray-sum-equals-k': ('prefix', ['hash']),
    'contains-duplicate': ('hash', []),
    'longest-consecutive-sequence': ('hash', ['union_find']),
    'encode-and-decode-strings': ('hash', []),
    'valid-sudoku': ('hash', []),
    'container-with-most-water': ('two_pointers', ['greedy']),
    'trapping-rain-water': ('two_pointers', ['mono_stack', 'prefix', 'dp1']),
    'best-time-to-buy-and-sell-stock': ('sliding_window', ['greedy', 'dp1']),
    'sliding-window-maximum': ('mono_stack', ['sliding_window', 'heap']),
    'largest-rectangle-in-histogram': ('mono_stack', []),
    'car-fleet': ('mono_stack', ['stack', 'greedy']),
    'min-stack': ('stack', []),
    'find-the-duplicate-number': ('linked_list', ['two_pointers', 'binary_search', 'bits']),
    'lru-cache': ('linked_list', ['hash']),
    'merge-k-sorted-lists': ('heap', ['linked_list']),
    'copy-list-with-random-pointer': ('linked_list', ['hash']),
    'implement-trie-prefix-tree': ('trie', []),
    'design-add-and-search-words-data-structure': ('trie', ['backtracking']),
    'word-search-ii': ('trie', ['backtracking']),
    'word-search': ('backtracking', ['graph']),
    'kth-smallest-element-in-a-bst': ('tree', []),
    'find-median-from-data-stream': ('heap', []),
    'design-twitter': ('heap', ['hash']),
    'last-stone-weight': ('heap', []),
    'kth-largest-element-in-a-stream': ('heap', []),
    'jump-game': ('greedy', ['dp1']),
    'jump-game-ii': ('greedy', ['bfs', 'dp1']),
    'gas-station': ('greedy', []),
    'hand-of-straights': ('greedy', ['hash', 'heap']),
    'merge-triplets-to-form-target-triplet': ('greedy', []),
    'partition-labels': ('greedy', ['hash', 'two_pointers']),
    'valid-parenthesis-string': ('greedy', ['dp2', 'stack']),
    'maximum-subarray': ('dp1', ['greedy']),
    'meeting-rooms': ('intervals', []),
    'meeting-rooms-ii': ('intervals', ['heap', 'prefix']),
    'minimum-interval-to-include-each-query': ('intervals', ['heap', 'binary_search']),
    'non-overlapping-intervals': ('intervals', ['greedy']),
    'rotate-image': ('math', []),
    'spiral-matrix': ('math', []),
    'set-matrix-zeroes': ('math', ['hash']),
    'happy-number': ('math', ['hash', 'linked_list']),
    'multiply-strings': ('math', []),
    'detect-squares': ('hash', ['math']),
    'pow-x-n': ('math', []),
    'plus-one': ('math', []),
    'sum-of-two-integers': ('bits', []),
    'missing-number': ('bits', ['math', 'hash']),
    'reverse-integer': ('math', []),
    'longest-increasing-path-in-a-matrix': ('dp2', ['graph', 'topo']),
    'distinct-subsequences': ('dp2', []),
    'burst-balloons': ('dp2', []),
    'regular-expression-matching': ('dp2', ['backtracking']),
    'coin-change': ('dp1', ['bfs']),
    'coin-change-ii': ('dp2', []),
    'target-sum': ('dp2', ['backtracking']),
    'partition-equal-subset-sum': ('dp2', ['dp1']),
    'word-break': ('dp1', ['trie', 'backtracking']),
    'decode-ways': ('dp1', []),
    'palindromic-substrings': ('dp2', ['two_pointers']),
    'longest-palindromic-substring': ('dp2', ['two_pointers']),
    'unique-paths': ('dp2', ['math']),
    'best-time-to-buy-and-sell-stock-with-cooldown': ('dp1', ['dp2']),
}


def label(pid):
    return BY_ID[pid]['label'] if pid in BY_ID else pid


def home(pid):
    return BY_ID[pid]['home'] if pid in BY_ID else None


def from_tags(tags, title=''):
    """Every pattern the tags support, most telling first. DP splits on a matrix, two strings or a budget."""
    tags = set(tags or [])
    found = {TAG[t] for t in tags if t in TAG}
    if 'Dynamic Programming' in tags:
        found.add('dp2' if tags & {'Matrix'} else 'dp1')
    if INTERVALS.search(title or '') and tags & {'Array', 'Sorting', 'Greedy', 'Line Sweep', 'Sweep Line'}:
        found.add('intervals')
    if 'binary_search' in found and ON_ANSWER.search(title or ''):
        found.add('bs_answer')
    return [p for p in PRIORITY if p in found]


def accepted(primary, tags=(), title='', also=()):
    """The primary first, then every other pattern the tags (or a checker's `also`) support, the generic ones excepted."""
    rest = [p for p in dict.fromkeys([*also, *from_tags(tags, title)]) if p in BY_ID and p != primary and p not in GENERIC]
    if primary == 'tree':        # a DFS tag on a tree is the tree recursion itself
        rest = [p for p in rest if p != 'graph']
    return [primary] + rest


def classify(slug, tags=(), category=None, title=''):
    """-> (primary pattern, accepted patterns with the primary first), or (None, []) when nothing fits (SQL, shell,
    plain simulation).

    `category` is the problem's curated NeetCode category (library problems; None for the catalogue, whose category is
    itself only tag-derived): the primary is the most telling tagged pattern whose home is that category, else the
    category's own pattern. Without one, the most telling tagged pattern wins."""
    candidates = from_tags(tags, title)
    if slug in OVERRIDES:
        primary, extra = OVERRIDES[slug]
        return primary, accepted(primary, tags, title, extra)
    in_home = [p for p in candidates if home(p) == category]
    if in_home:
        primary = in_home[0]
    elif category in DEFAULT:
        primary = DEFAULT[category]
    elif candidates:
        primary = candidates[0]
    else:
        return None, []
    if primary in ('bfs', 'graph') and {'bfs', 'graph'} <= set(candidates):
        primary = 'graph' if 'Depth-First Search' in set(tags or []) else 'bfs'
    return primary, accepted(primary, tags, title)


def resolve(value):
    """A pattern id from an id, a label, or a NeetCode category (an answer from before patterns), else None."""
    if value in BY_ID:
        return value
    return BY_LABEL.get(value) or DEFAULT.get(value)


def from_category(category):
    """The pattern an AI question stored before patterns existed is counted under."""
    return DEFAULT.get(category)
