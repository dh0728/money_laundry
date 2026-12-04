"""The pinned Alert generation setting -> generator policy, and its contract with the settings catalog.

The catalog (src/main/resources/rules/alert-settings.json) and the V4 default row are what
Spring validates and stores; the worker must accept every value they allow.
"""
from dataclasses import replace
import json
from math import gcd
from pathlib import Path
import unittest

from alerts.alert_policy import build
from alerts.block_graph import BlockPolicy
from alerts.simple_link import SimplePolicy

RESOURCES = Path(__file__).resolve().parents[2] / 'src/main/resources'
HOUR_US = 3_600_000_000


def pinned(version='alg-0123456789ab', method='ALGORITHM', **params):
    return dict(method=method, policyVersion=version, params=params)


class Catalog:
    """One method of the settings catalog and Spring's display -> stored conversion."""

    def __init__(self, key='ALGORITHM'):
        catalog = json.loads((RESOURCES / 'rules/alert-settings.json').read_text(encoding='utf-8'))
        self.default_version = catalog['defaultPolicyVersion']
        self.methods = {m['key']: m['available'] for m in catalog['methods']}
        method = next(m for m in catalog['methods'] if m['key'] == key)
        self.fields = {f['key']: f for f in method['fields']}
        self.rules = method['rules']

    def stored(self, **values):
        out = {}
        for key, field in self.fields.items():
            value = values.get(key, field['default'])
            if field['kind'] == 'HOURS':
                out[key] = int(value) * HOUR_US
            elif field['kind'] == 'DECIMAL':
                out[key] = float(value)
            elif field['kind'] == 'RATIO_PERCENT':
                divisor = gcd(int(value), 100)
                out['ratio_num'], out['ratio_den'] = int(value) // divisor, 100 // divisor
            else:
                out[key] = int(value)
        return out

    def allowed(self, **values):
        full = {key: values.get(key, field['default']) for key, field in self.fields.items()}
        return all(full[rule['left']] >= full[rule['right']] for rule in self.rules)


class AlertPolicyTests(unittest.TestCase):
    def test_default_values_give_the_default_policy_under_the_code_version(self):
        default = BlockPolicy()
        self.assertEqual(build(pinned(version=default.version)), default)
        self.assertEqual(build(pinned(version=default.version, core_max=default.core_max)), default)
        # The name Spring stored is not used when nothing differs: published Alerts keep growing.
        self.assertEqual(build(pinned(version='alg-0123456789ab')).version, default.version)

    def test_changed_values_give_that_policy_under_the_pinned_version(self):
        policy = build(pinned(core_max=32, hop_lag_us=24 * HOUR_US, context_score_min=1))
        self.assertEqual(policy, replace(BlockPolicy(), version='alg-0123456789ab', core_max=32,
                                         hop_lag_us=24 * HOUR_US, context_score_min=1.0))
        self.assertIs(type(policy.context_score_min), float)  # JSON 1 must not fail validate()

    def test_a_setting_this_code_cannot_run_is_rejected(self):
        for document in (None, dict(method='ALGORITHM', policyVersion='alg-0123456789ab'),
                         pinned(method='OTHER', core_max=32),               # no such generator
                         pinned(method='SIMPLE_LINK', hop_lag_us=HOUR_US),  # a value of the other method
                         pinned(method='SIMPLE_LINK', version=BlockPolicy().version),
                         pinned(method='SIMPLE_LINK', link_gap_us=48 * HOUR_US, span_max_us=24 * HOUR_US),
                         pinned(unknown=1),                                  # not a policy field
                         dict(method='ALGORITHM', policyVersion='alg-0123456789ab',
                              params=dict(version='x')),                     # the name is not a value
                         pinned(core_max=True), pinned(core_max=32.0), pinned(core_max='32'),
                         pinned(single_seed_shapes=False), pinned(relay_mode='STRONG'),
                         pinned(star_gap_us=10 * HOUR_US, star_width_us=5 * HOUR_US),  # validate()
                         pinned(version=None, core_max=32), pinned(version='', core_max=32),
                         pinned(version=BlockPolicy().version, core_max=32)):  # would not freeze
            with self.subTest(document=document), self.assertRaises(ValueError):
                build(document)

    def test_simple_link_setting_gives_a_simple_policy_under_the_pinned_version(self):
        policy = build(pinned(version='simple-0123456789ab', method='SIMPLE_LINK',
                              link_gap_us=96 * HOUR_US, hub_min_activity=0))
        self.assertEqual(policy, replace(SimplePolicy(), version='simple-0123456789ab',
                                         link_gap_us=96 * HOUR_US, hub_min_activity=0))
        # There is no default simple setting: default values still take the pinned name.
        self.assertEqual(build(pinned(version='simple-aaaaaaaaaaaa', method='SIMPLE_LINK')),
                         replace(SimplePolicy(), version='simple-aaaaaaaaaaaa'))

    def test_catalog_defaults_and_the_seeded_row_are_the_default_policy(self):
        catalog = Catalog()
        default = BlockPolicy()
        self.assertEqual(catalog.default_version, default.version)
        self.assertEqual(replace(default, **catalog.stored()), default)
        sql = (RESOURCES / 'db/migration/V4__alert_generation_settings.sql').read_text(encoding='utf-8')
        seeded = json.loads(sql[sql.index("'{") + 1:sql.index("}'") + 1])
        self.assertEqual(seeded, catalog.stored())
        self.assertIs(build(dict(method='ALGORITHM', policyVersion=default.version, params=seeded)).version,
                      default.version)

    def test_every_method_the_catalog_offers_has_a_generator(self):
        from alerts.alert_policy import POLICIES
        self.assertEqual({key for key, available in Catalog().methods.items() if available}, set(POLICIES))

    def test_every_value_the_catalog_allows_is_a_valid_policy(self):
        for key, kind in (('ALGORITHM', BlockPolicy), ('SIMPLE_LINK', SimplePolicy)):
            with self.subTest(method=key):
                self.check_catalog_edges(key, kind)

    def check_catalog_edges(self, method, kind):
        catalog = Catalog(method)
        cases = [{key: field[edge] for key, field in catalog.fields.items()} for edge in ('min', 'max')]
        for key, field in catalog.fields.items():
            for edge in ('min', 'max'):
                values = {key: field[edge]}
                # Move the other side of a cross-value rule along, as the screen would have to.
                for rule in catalog.rules:
                    if rule['left'] == key:
                        values[rule['right']] = min(catalog.fields[rule['right']]['default'], field[edge])
                    if rule['right'] == key:
                        values[rule['left']] = max(catalog.fields[rule['left']]['default'], field[edge])
                cases.append(values)
        for values in cases:
            with self.subTest(values=values):
                self.assertTrue(catalog.allowed(**values))
                policy = build(pinned(method=method, **catalog.stored(**values)))
                self.assertEqual(policy, replace(kind(), version=policy.version, **catalog.stored(**values)))


if __name__ == '__main__':
    unittest.main()
