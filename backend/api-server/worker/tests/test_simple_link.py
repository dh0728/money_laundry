"""Contract of simple account linking (alerts/simple_link.py)."""
from dataclasses import replace
import random
import unittest

from alerts.block_graph import BlockInputError
from alerts.flow_graph import EdgeTable, FlowIndex, HOUR_US, Witness
from alerts.simple_link import KIND, SimplePolicy, build_simple_graphs

DAY = 24
# Unbounded like the study's baseline: only the gap decides.
LOOSE = dict(core_max=10_000, span_max_us=10_000 * HOUR_US, hub_min_activity=0)


def table(rows):
    """rows: (tx_id, hour, sender, receiver[, usd]). Account codes follow sorted names."""
    edges = EdgeTable()
    names = sorted({name for row in rows for name in row[2:4]})
    accounts = {name: code for code, name in enumerate(names, 1)}
    for row in rows:
        edges.append(row[0], int(row[1] * HOUR_US), accounts[row[2]], accounts[row[3]],
                     round((row[4] if len(row) > 4 else 1000.0) * 1_000_000))
    return edges


def reference(rows, seeds, gap_hours):
    """The study's rule (gen_lib.link_by_account): groups of two or more seeds."""
    seeds = sorted(seeds)
    by_id = {row[0]: row for row in rows}
    parent = {s: s for s in seeds}

    def find(x):
        while parent[x] != x:
            parent[x] = parent[parent[x]]
            x = parent[x]
        return x
    ends = sorted({(account, by_id[s][1], s) for s in seeds for account in by_id[s][2:4]})
    for (account, at, s), (other_account, other_at, other) in zip(ends, ends[1:]):
        if account == other_account and other_at - at <= gap_hours:
            parent[find(other)] = find(s)
    groups = {}
    for s in seeds:
        groups.setdefault(find(s), []).append(s)
    return sorted(tuple(group) for group in groups.values() if len(group) >= 2)


class SimpleLinkTests(unittest.TestCase):
    def build(self, rows, seeds, groups=(), **options):
        return build_simple_graphs(FlowIndex(table(rows)), seeds, replace(SimplePolicy(), **options),
                                   seed_groups=groups)

    def blocks(self, batch):
        return [graph.seed_ids for graph in batch.graphs]

    def reasons(self, batch):
        return {item.tx_id: item.reason for item in batch.unassigned}

    def test_seeds_sharing_an_account_form_one_block_whatever_the_direction_or_amount(self):
        rows = [(1, 0, "A", "B", 9000), (2, 1, "C", "B", 10), (3, 2, "B", "D", 500),   # all touch B
                (4, 3, "X", "Y"), (5, 4, "Q", "Q")]
        batch = self.build(rows, [1, 2, 3, 4, 5])
        graph, = batch.graphs
        self.assertEqual(graph.seed_ids, (1, 2, 3))
        self.assertEqual((graph.connection_ids, graph.context_ids), ((), ()))
        # Neighbours in time on the shared account: one witness per adopted link.
        self.assertEqual(graph.witnesses, (Witness(KIND, (1, 2)), Witness(KIND, (2, 3))))
        self.assertEqual(self.reasons(batch), {4: "NO_STRUCTURE", 5: "NO_STRUCTURE"})
        self.assertEqual(batch.rejected_relations, ())

    def test_non_seed_transactions_never_link_or_join(self):
        rows = [(1, 0, "A", "B"), (2, 1, "B", "C"), (3, 2, "C", "D")]
        batch = self.build(rows, [1, 3])        # 2 would connect them, but it is not a seed
        self.assertEqual((self.blocks(batch), self.reasons(batch)), ([], {1: "NO_STRUCTURE", 3: "NO_STRUCTURE"}))

    def test_gap_is_between_neighbours_so_a_chain_can_outlast_it(self):
        rows = [(1, 0, "A", "B"), (2, 5 * DAY, "A", "C"), (3, 10 * DAY, "A", "D"), (4, 30 * DAY, "A", "E")]
        batch = self.build(rows, [1, 2, 3, 4], link_gap_us=7 * DAY * HOUR_US, **LOOSE)
        self.assertEqual(self.blocks(batch), [(1, 2, 3)])    # 1 and 3 are 10 days apart, linked through 2
        self.assertEqual(self.reasons(batch), {4: "NO_STRUCTURE"})
        batch = self.build(rows, [1, 2, 3, 4], link_gap_us=4 * DAY * HOUR_US, **LOOSE)
        self.assertEqual(self.blocks(batch), [])

    def test_same_groups_as_the_study_baseline_when_unbounded(self):
        rng = random.Random(7)
        names = [f"N{i}" for i in range(40)]
        rows = [(i, rng.randrange(0, 20 * DAY), *rng.sample(names, 2)) for i in range(1, 301)]
        seeds = rng.sample(range(1, 301), 120)
        for gap in (DAY, 4 * DAY, 7 * DAY, 400 * DAY):
            batch = self.build(rows, seeds, link_gap_us=gap * HOUR_US, **LOOSE)
            self.assertEqual(sorted(self.blocks(batch)), reference(rows, seeds, gap), gap)

    def test_core_max_holds_the_link_and_closer_neighbours_come_first(self):
        # One account, seeds at hours 0, 1, 2, 10, 11: gaps 1, 1, 8, 1.
        rows = [(i + 1, hour, "A", f"R{i}") for i, hour in enumerate((0, 1, 2, 10, 11))]
        batch = self.build(rows, [1, 2, 3, 4, 5], core_max=3)
        self.assertEqual(self.blocks(batch), [(1, 2, 3), (4, 5)])
        first, second = batch.graphs
        self.assertIn("CORE_CAP", first.limits)
        self.assertEqual(first.boundary_witnesses, (Witness("BOUNDARY_CAP", (3, 4)),))
        self.assertEqual(second.boundary_witnesses, first.boundary_witnesses)
        # A seed left alone by the cap is reported with that reason.
        batch = self.build(rows[:3], [1, 2, 3], core_max=2)
        self.assertEqual((self.blocks(batch), self.reasons(batch)), ([(1, 2)], {3: "CORE_CAP"}))

    def test_span_max_holds_the_link(self):
        rows = [(1, 0, "A", "B"), (2, 3 * DAY, "A", "C"), (3, 6 * DAY, "A", "D")]
        batch = self.build(rows, [1, 2, 3], link_gap_us=4 * DAY * HOUR_US, span_max_us=5 * DAY * HOUR_US)
        self.assertEqual(self.blocks(batch), [(1, 2)])
        self.assertEqual(self.reasons(batch), {3: "COMPONENT_SPAN"})

    def test_busy_account_links_nothing_unless_the_rule_is_off(self):
        rows = [(1, 10, "A", "H"), (2, 11, "B", "H"), (3, 12, "A", "C")]
        rows += [(100 + i, 9 + i / 10, f"S{i}", "H") for i in range(20)]      # H receives 22 in the window
        batch = self.build(rows, [1, 2, 3], hub_min_activity=20, hub_window_us=6 * HOUR_US)
        self.assertEqual(self.blocks(batch), [(1, 3)])                          # A is quiet, H is busy
        self.assertEqual(self.reasons(batch), {2: "AMBIGUOUS_HUB"})
        self.assertEqual(batch.graphs[0].focal_accounts, (table(rows).from_accounts[0],))
        self.assertEqual(self.blocks(self.build(rows, [1, 2, 3], hub_min_activity=0)), [(1, 2, 3)])
        # Activity outside the window does not count.
        self.assertEqual(self.blocks(self.build(rows[:3] + [(100 + i, 500 + i, f"S{i}", "H") for i in range(20)],
                                                [1, 2, 3], hub_min_activity=20, hub_window_us=6 * HOUR_US)),
                         [(1, 2, 3)])

    def test_pinned_group_grows_and_two_pinned_groups_are_never_joined(self):
        rows = [(1, 0, "A", "B"), (2, 1, "A", "C"),      # published Alert 0
                (3, 5, "D", "E"), (4, 6, "D", "F"),      # published Alert 1
                (5, 2, "C", "D"),                         # new seed touching both (C at 1h, D at 3h)
                (6, 7, "F", "G")]                         # new seed touching Alert 1 only
        groups = [((1, 2), (1, 2), (1, 2)), ((3, 4), (3, 4), (3, 4))]
        batch = self.build(rows, [1, 2, 3, 4, 5, 6], groups)
        self.assertEqual(self.blocks(batch), [(1, 2, 5), (3, 4, 6)])     # 5 joins the closer neighbour
        self.assertEqual([graph.pinned_group for graph in batch.graphs], [0, 1])
        self.assertEqual(batch.graphs[0].boundary_witnesses, (Witness("BOUNDARY_OPEN_PAIR", (3, 5)),))
        # Without new seeds each published Alert is rebuilt as it was.
        batch = self.build(rows[:4], [1, 2, 3, 4], groups)
        self.assertEqual(self.blocks(batch), [(1, 2), (3, 4)])
        with self.assertRaises(BlockInputError):
            self.build(rows, [1, 2, 3], [((1, 2), (), ()), ((2, 3), (), ())])

    def test_frozen_group_neither_grows_nor_lends_its_seeds(self):
        rows = [(1, 0, "A", "B"), (2, 1, "A", "C"), (3, 2, "A", "D"), (4, 3, "A", "E")]
        legacy = [((1, 2), (1, 2), (1, 2), (), True)]         # published under another policy
        batch = self.build(rows, [1, 2, 3, 4], legacy)
        self.assertEqual(self.blocks(batch), [(3, 4)])
        self.assertEqual(self.reasons(batch), {1: "FROZEN_LEGACY", 2: "FROZEN_LEGACY"})
        # A group that already holds more than core_max is frozen too.
        batch = self.build(rows, [1, 2, 3, 4], [((1, 2), (1, 2, 91, 92), (1, 2))], core_max=3)
        self.assertEqual((self.blocks(batch), self.reasons(batch)[1]), ([(3, 4)], "FROZEN_LEGACY"))
        # Published core members count against the cap of a group that may still grow.
        batch = self.build(rows, [1, 2, 3, 4], [((1, 2), (1, 2, 91), (1, 2))], core_max=3)
        self.assertEqual(self.blocks(batch), [(1, 2), (3, 4)])

    def test_result_does_not_depend_on_input_order(self):
        rng = random.Random(3)
        names = [f"N{i}" for i in range(15)]
        rows = [(i, rng.randrange(0, 10 * DAY), *rng.sample(names, 2)) for i in range(1, 121)]
        seeds = rng.sample(range(1, 121), 60)
        expected = self.build(rows, seeds, core_max=5, link_gap_us=3 * DAY * HOUR_US)
        self.assertTrue(any("CORE_CAP" in graph.limits for graph in expected.graphs))
        for _ in range(5):
            rng.shuffle(seeds)
            self.assertEqual(self.build(rows, seeds, core_max=5, link_gap_us=3 * DAY * HOUR_US), expected)

    def test_invalid_policy_is_rejected(self):
        for options in (dict(core_max=1), dict(link_gap_us=0), dict(version=""), dict(hub_min_activity=-1),
                        dict(span_max_us=HOUR_US, link_gap_us=2 * HOUR_US), dict(context_score_min=1),
                        dict(core_max=True)):
            with self.subTest(options=options), self.assertRaises(ValueError):
                self.build([(1, 0, "A", "B")], [1], **options)


if __name__ == "__main__":
    unittest.main()
