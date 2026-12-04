"""Model-independent TARGET and score checks shared by every model package.

Two model kinds: "binary" scores transactions (key tx_id, one p_laundering), "alert_type"
classifies Alerts (key alert_key, one probability per type the model declares). Model packages
add their own input/output rules on top; transport, publication and score storage rely only on
these checks.
"""
import math
from collections.abc import Iterable

import pyarrow as pa

from common.worker_transport import ProtocolError, key_ids

# Type codes an Alert type model may declare, the same names as the rule-engine templates.
ALERT_TYPES = ("FAN_OUT", "FAN_IN", "CYCLE", "SCATTER_GATHER", "GATHER_SCATTER", "RANDOM")
KEY_COLUMNS = {"binary": "tx_id", "alert_type": "alert_key"}


def key_column(model_kind):
    try:
        return KEY_COLUMNS[model_kind]
    except (KeyError, TypeError):
        raise ProtocolError("Unsupported model kind") from None


def target_ids(values: Iterable[int]) -> list[int]:
    """Validate frozen TARGET (or Alert) keys and return them sorted."""
    ids = list(values)
    if not ids:
        raise ProtocolError("Empty TARGET must complete as EMPTY_INPUT without inference")
    if any(type(value) is not int or not 0 < value <= 2**63 - 1 for value in ids):
        raise ProtocolError("TARGET IDs must be positive int64")
    if len(set(ids)) != len(ids):
        raise ProtocolError("Duplicate TARGET ID")
    ids.sort()
    return ids


def score_columns(model_kind, classes=None):
    """Probability columns: p_laundering, or the type codes a model declares in its order."""
    if model_kind == "binary":
        return ["p_laundering"]
    if model_kind == "alert_type":
        columns = list(classes or ())
        if len(columns) < 2 or len(set(columns)) != len(columns) or not set(columns) <= set(ALERT_TYPES):
            raise ProtocolError("Alert type classes must be distinct known type codes")
        return columns
    raise ProtocolError("Unsupported model kind")


def check_scores(scores: pa.Table, expected_ids: Iterable[int], model_kind: str) -> None:
    """Exact key set, float64 probabilities in [0, 1], Alert type rows summing to one."""
    key = key_column(model_kind)
    if not scores.column_names or scores.column_names[0] != key:
        raise ProtocolError("Unexpected result columns")
    columns = score_columns(model_kind, scores.column_names[1:])
    if model_kind == "binary" and scores.column_names[1:] != columns:
        raise ProtocolError("Unexpected result columns")
    if key_ids(scores, key) != set(target_ids(expected_ids)):
        raise ProtocolError("Result TARGET set mismatch")
    probabilities = []
    for column in columns:
        if scores.schema.field(column).type != pa.float64():
            raise ProtocolError("Probability must be float64")
        values = scores.column(column).to_pylist()
        if any(value is None or not math.isfinite(value) or not 0 <= value <= 1
               for value in values):
            raise ProtocolError("Invalid probability")
        probabilities.append(values)
    if model_kind == "alert_type" and any(
            abs(math.fsum(row) - 1) > 1e-9 for row in zip(*probabilities)):
        raise ProtocolError("Type probabilities must sum to one")
