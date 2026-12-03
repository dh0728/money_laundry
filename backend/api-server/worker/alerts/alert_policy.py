"""The Alert generation setting pinned to a run -> the generator policy.

Spring pins the setting that is ACTIVE when the run enters ALERTS (AlertInputStep writes
analysis.runs.alert_policy = {method, policyVersion, params}); the worker cannot read the
rules schema. ``params`` use the policy's own field names and units (times in microseconds)
and hold only the values the settings screen may change; every other field keeps its default.

- method ALGORITHM is the block generator (BlockPolicy), SIMPLE_LINK simple account linking
  (SimplePolicy). The pipeline picks the generator by the policy's type.
- A run without a pinned setting (runs from before the column, fixtures) has no policy here
  and the caller keeps its default.
- ALGORITHM values equal to the defaults give the default policy itself, under the version the
  code defines: Alerts published before settings existed keep growing.
- Any other setting gives its policy under ``policyVersion``. Alerts published under another
  version are frozen (alert_lifecycle FROZEN_LEGACY).
- A setting this code cannot run is an error for the stage, never a silent fallback.
"""
from dataclasses import fields, replace

from alerts.block_graph import BlockPolicy
from alerts.simple_link import SimplePolicy

POLICIES = {'ALGORITHM': BlockPolicy, 'SIMPLE_LINK': SimplePolicy}
# Fields a setting may never carry: the name comes from policyVersion.
_RESERVED = frozenset({'version'})


def load(connection, run_id):
    """The policy of the setting pinned to the run, or None when none is pinned."""
    row = connection.execute('SELECT alert_policy FROM analysis.runs WHERE run_id=%s', (run_id,)).fetchone()
    return None if row is None or row[0] is None else build(row[0])


def build(pinned):
    """The policy a pinned setting document describes. Raises ValueError for one this code cannot run."""
    if not isinstance(pinned, dict) or not isinstance(pinned.get('params'), dict):
        raise ValueError('Invalid Alert generation setting')
    kind = POLICIES.get(pinned.get('method'))
    if kind is None:
        raise ValueError('Unsupported Alert generation method')
    default = kind()
    known = {field.name for field in fields(kind)} - _RESERVED
    values = {}
    for name, value in pinned['params'].items():
        if name not in known:
            raise ValueError('Unknown Alert generation value')
        expected = type(getattr(default, name))
        if type(value) is bool or expected is bool or expected is str:
            # No flag or mode is adjustable; a JSON true must not pass as the integer 1.
            raise ValueError('Invalid Alert generation value')
        if expected is float and type(value) in (int, float):
            values[name] = float(value)
        elif expected is int and type(value) is int:
            values[name] = value
        else:
            raise ValueError('Invalid Alert generation value')
    policy = replace(default, **values)
    if kind is BlockPolicy and policy == default:
        return default
    version = pinned.get('policyVersion')
    if not isinstance(version, str) or not version or version == BlockPolicy().version:
        raise ValueError('Alert generation setting needs its own policy version')
    policy = replace(policy, version=version)
    policy.validate()
    return policy
