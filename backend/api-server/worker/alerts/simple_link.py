"""Simple account linking: the baseline grouping of the rule_engine study, bounded for the service.

Seeds that are time-neighbours on a shared account (as its sender or receiver) within
``link_gap_us`` are linked; chains of links form one block. Amounts and direction are not read
(study: money_laundry_ai_ code/rule_engine gen_lib.link_by_account).

Unlike the study's baseline the service version
- is bounded: a link that would push a block past ``core_max`` transactions or ``span_max_us``
  is not adopted and stays as a boundary link; closer neighbours are adopted first;
- skips busy accounts: an account with at least ``hub_min_activity`` transactions (either
  direction) from ``hub_window_us`` before the earlier seed to ``hub_window_us`` after the
  later one links nothing (0 = no such rule);
- honours published Alerts as the block generator does: a pinned group keeps its seeds, two
  pinned groups are never joined, and a group published under another policy (or already past
  ``core_max``) is frozen: it neither grows nor lends its seeds.

The output has the block generator's shape (BlockBatch). Every adopted link is one
SHARED_ACCOUNT witness of its two seeds, so the lifecycle rule "a seed stays while a witness
covers it" applies unchanged. Blocks have no CONNECTION and no CONTEXT members.
"""
from collections import Counter, defaultdict
from dataclasses import asdict, dataclass
import hashlib
import json

from alerts.block_graph import UNASSIGNED_PRIORITY, BlockBatch, BlockGraph, BlockInputError
from alerts.flow_graph import HOUR_US, UnassignedSeed, Witness

KIND = "SHARED_ACCOUNT"


@dataclass(frozen=True, slots=True)
class SimplePolicy:
    version: str = "simple-link-1"
    link_gap_us: int = 168 * HOUR_US
    core_max: int = 64
    span_max_us: int = 336 * HOUR_US
    hub_min_activity: int = 512
    hub_window_us: int = 72 * HOUR_US
    link_max: int = 32
    # The pipeline reads these two from every policy. Blocks here have no CONTEXT members:
    # the pad only frames the evidence's context query, and no score below 1 is held for them.
    context_pad_us: int = 24 * HOUR_US
    context_score_min: float = 1.0

    def validate(self):
        positive = (self.link_gap_us, self.span_max_us, self.hub_window_us, self.link_max)
        non_negative = (self.hub_min_activity, self.context_pad_us)
        if (not self.version or type(self.version) is not str
                or any(type(value) is not int or value < 1 for value in positive)
                or any(type(value) is not int or value < 0 for value in non_negative)
                or type(self.core_max) is not int or self.core_max < 2
                or self.span_max_us < self.link_gap_us
                or type(self.context_score_min) is not float or not 0 <= self.context_score_min <= 1):
            raise ValueError("Invalid simple link policy")


def build_simple_graphs(index, seed_ids, policy, *, seed_groups=(), context_eligible=None):
    """Blocks of already-classified seeds; arguments and result as build_block_graphs.

    ``context_eligible`` is accepted for the shared call and not read.
    """
    policy.validate()
    return _Build(index, seed_ids, policy, seed_groups).run()


class _Build:
    def __init__(self, index, seed_ids, policy, seed_groups):
        edges = index.edges
        self.index, self.policy, self.edges = index, policy, edges
        self.times, self.sources, self.targets, self.ids = (
            edges.occurred_us, edges.from_accounts, edges.to_accounts, edges.tx_ids)
        self.seed_ids = frozenset(seed_ids)
        self.seeds = sorted({edges.position(key) for key in self.seed_ids}, key=self.ids.__getitem__)
        self.seed_groups = seed_groups
        self.parent = {s: s for s in self.seeds}
        self.members = {s: {s} for s in self.seeds}
        # Transaction IDs counted against core_max: the block's seeds and, for a pinned
        # group, every core member it already published.
        self.reserved = {s: {self.ids[s]} for s in self.seeds}
        self.bounds = {s: (self.times[s], self.times[s]) for s in self.seeds}
        self.pinned = {s: None for s in self.seeds}
        self.frozen = {s: False for s in self.seeds}
        self.pairs = {s: set() for s in self.seeds}     # adopted links as (tx_id, tx_id)
        self.shared = {s: set() for s in self.seeds}    # accounts of the adopted links
        self.limits = defaultdict(set)
        self.links = []                                 # links not adopted: (seed, seed, kind)
        self.link_seeds = set()
        self.busy_cache = {}
        self.stats = Counter()
        self.visits = 0

    def find(self, s):
        while self.parent[s] != s:
            self.parent[s] = self.parent[self.parent[s]]
            s = self.parent[s]
        return s

    def merge(self, a, b):
        survivor, other = sorted((a, b), key=self.ids.__getitem__)
        self.parent[other] = survivor
        self.members[survivor] |= self.members.pop(other)
        self.reserved[survivor] |= self.reserved.pop(other)
        self.pairs[survivor] |= self.pairs.pop(other)
        self.shared[survivor] |= self.shared.pop(other)
        low, high = self.bounds.pop(other)
        self.bounds[survivor] = (min(self.bounds[survivor][0], low), max(self.bounds[survivor][1], high))
        if self.pinned[survivor] is None:
            self.pinned[survivor] = self.pinned[other]
        self.pinned.pop(other)
        self.frozen[survivor] = self.frozen[survivor] or self.frozen.pop(other)
        return survivor

    def pin_groups(self):
        seen = set()
        for group_index, group in enumerate(self.seed_groups):
            group = tuple(group)
            owned, historical_core = group[0], group[1]
            legacy = bool(group[4]) if len(group) > 4 else False
            selected = sorted({self.edges.position(key) for key in owned if key in self.seed_ids},
                              key=self.ids.__getitem__)
            if not selected:
                continue
            if seen & set(selected):
                raise BlockInputError("INVALID_SEED_GROUPS")
            seen.update(selected)
            root = selected[0]
            for other in selected[1:]:
                root = self.merge(self.find(root), self.find(other))
            self.pinned[root] = group_index
            self.reserved[root].update(int(key) for key in historical_core)
            self.frozen[root] = legacy or len(self.reserved[root]) > self.policy.core_max
            for key in historical_core:
                try:
                    at = self.times[self.edges.position(int(key))]
                except ValueError:
                    continue  # Held evidence outside the window counts for capacity, not for time.
                self.bounds[root] = (min(self.bounds[root][0], at), max(self.bounds[root][1], at))

    def busy(self, account, low, high):
        if not self.policy.hub_min_activity:
            return False
        key = (account, low, high)
        cached = self.busy_cache.get(key)
        if cached is None:
            activity = 0
            for adjacency in (self.index.incoming, self.index.outgoing):
                _, begin, end = self.index.interval(adjacency, account, low, high)
                activity += end - begin
            cached = self.busy_cache[key] = activity >= self.policy.hub_min_activity
        return cached

    def candidates(self):
        """Time-neighbouring seeds of each account within the gap, closest first."""
        touching = defaultdict(list)
        for s in self.seeds:
            for account in {self.sources[s], self.targets[s]}:
                touching[account].append(s)
        found = []
        for account, rows in touching.items():
            rows.sort(key=lambda pos: (self.times[pos], self.ids[pos]))
            for a, b in zip(rows, rows[1:]):
                gap = self.times[b] - self.times[a]
                if gap <= self.policy.link_gap_us:
                    found.append((gap, self.times[a], self.ids[a], self.ids[b], account, a, b))
        found.sort()
        self.visits += len(found)
        return found

    def hold(self, a, b, kind, flag=None):
        self.links.append((a, b, kind))
        self.link_seeds.update((a, b))
        if flag is not None:
            self.limits[a].add(flag)
            self.limits[b].add(flag)
        self.stats["held_" + kind] += 1

    def link(self):
        policy = self.policy
        for _, _, _, _, account, a, b in self.candidates():
            left, right = self.find(a), self.find(b)
            if self.frozen[left] or self.frozen[right]:
                self.stats["links_frozen"] += 1
                continue
            if self.busy(account, self.times[a] - policy.hub_window_us, self.times[b] + policy.hub_window_us):
                self.limits[a].add("AMBIGUOUS_HUB")
                self.limits[b].add("AMBIGUOUS_HUB")
                self.stats["links_busy_account"] += 1
                continue
            root = left
            if left != right:
                if self.pinned[left] is not None and self.pinned[right] is not None:
                    self.hold(a, b, "BOUNDARY_OPEN_PAIR")   # two published Alerts are never joined
                    continue
                if len(self.reserved[left] | self.reserved[right]) > policy.core_max:
                    self.hold(a, b, "BOUNDARY_CAP", "CORE_CAP")
                    continue
                low = min(self.bounds[left][0], self.bounds[right][0])
                high = max(self.bounds[left][1], self.bounds[right][1])
                if high - low > policy.span_max_us:
                    self.hold(a, b, "BOUNDARY_SPAN", "COMPONENT_SPAN")
                    continue
                root = self.merge(left, right)
            self.pairs[root].add(tuple(sorted((self.ids[a], self.ids[b]))))
            self.shared[root].add(account)
            self.stats["links_adopted"] += 1

    def output(self):
        policy = self.policy
        roots = sorted({self.find(s) for s in self.seeds}, key=self.ids.__getitem__)
        publishable = {root for root in roots if self.pairs[root] and not self.frozen[root]}
        held = defaultdict(dict)
        for a, b, kind in self.links:
            left, right = self.find(a), self.find(b)
            if left == right or left not in publishable or right not in publishable:
                continue
            tx_ids = tuple(sorted((self.ids[a], self.ids[b])))
            for x, y in ((left, right), (right, left)):
                previous = held[x].get((y, kind))
                if previous is None or tx_ids < previous:
                    held[x][(y, kind)] = tx_ids
        graphs, covered = [], set()
        for root in roots:
            if root not in publishable:
                if self.frozen[root]:
                    for s in self.members[root]:
                        self.limits[s].add("FROZEN_LEGACY")
                continue
            witnesses = tuple(Witness(KIND, pair) for pair in sorted(self.pairs[root]))
            core = {self.edges.position(key) for witness in witnesses for key in witness.tx_ids}
            times = [self.times[pos] for pos in core]
            first, last = min(times), max(times)
            if (not core <= self.members[root] or last - first > policy.span_max_us
                    or len({self.ids[pos] for pos in core} | self.reserved[root]) > policy.core_max):
                raise BlockInputError("SELF_CHECK: simple link block breaks its bounds")
            limits = set().union(*(self.limits[s] for s in self.members[root]))
            links = sorted(held[root].items(), key=lambda item: (item[1], item[0][1]))
            if len(links) > policy.link_max:
                links = links[:policy.link_max]
                limits.add("LINK_SELECTION")
            graphs.append(BlockGraph(
                tuple(sorted(self.ids[pos] for pos in core)), (), (), witnesses, tuple(sorted(limits)),
                tuple(sorted((Witness(kind, tx_ids) for (_, kind), tx_ids in links),
                             key=lambda w: (w.kind, w.tx_ids))),
                tuple(sorted(self.shared[root])), first - policy.context_pad_us,
                last + policy.context_pad_us, self.pinned[root]))
            covered |= core
        unassigned = []
        for s in self.seeds:
            if s in covered:
                continue
            flags = set(self.limits[s])
            if s in self.link_seeds:
                flags.add("LINK_ONLY")
            reason = next((name for name in UNASSIGNED_PRIORITY if name in flags), "NO_STRUCTURE")
            unassigned.append(UnassignedSeed(self.ids[s], reason))
        digest = hashlib.sha256(json.dumps(asdict(policy), sort_keys=True,
                                           separators=(",", ":")).encode("utf-8")).hexdigest()
        self.stats["graphs"] = len(graphs)
        self.stats["unassigned"] = len(unassigned)
        return BlockBatch(tuple(graphs), tuple(unassigned), (), self.visits, digest,
                          dict(sorted(self.stats.items())))

    def run(self):
        self.pin_groups()
        self.link()
        return self.output()
