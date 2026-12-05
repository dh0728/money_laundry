"""Model execution (inference server): targets.parquet -> score table. No DB access.

Binary: one p_laundering per tx_id. Alert type: one probability per type code per alert_key.

Pure table transformations only. Run ownership, cancellation, transport and DB
completion belong to the calling pipeline and are not simulated here.
"""
import math
import hashlib
import random
from collections.abc import Iterable

import pyarrow as pa

from common.score_contract import ALERT_TYPES, check_scores, score_columns, target_ids
from common.worker_transport import ProtocolError, key_ids, tx_ids
from models.demo_random.spec import LEGACY_MODEL_VERSION, require_versions


def calculate(targets: pa.Table, model_kind: str, *, model_version: str,
              feature_version: str) -> pa.Table:
    require_versions(model_version, feature_version)
    if model_kind == "alert_type":
        return _alert_types(targets, model_version)
    columns = score_columns(model_kind)
    if targets.column_names != ["tx_id", "demo_value"]:
        raise ProtocolError("Unexpected demo input columns")
    ids = tx_ids(targets)
    ordered = target_ids(ids)
    if targets.schema.field("demo_value").type != pa.int64():
        raise ProtocolError("demo_value must be int64")
    if any(value != identifier % 100 for identifier, value in zip(
            targets.column("tx_id").to_pylist(), targets.column("demo_value").to_pylist())):
        raise ProtocolError("Invalid demo_value")
    output = {"tx_id": pa.array(ordered, type=pa.int64())}
    if model_version == LEGACY_MODEL_VERSION:
        # Preserve already prepared requests without changing their version's output.
        output[columns[0]] = pa.array([(identifier % 100 + 0.5) / 100 for identifier in ordered], type=pa.float64())
    else:
        output[columns[0]] = pa.array([_weights(model_version, model_kind, identifier, 1)[0]
                                       for identifier in ordered], type=pa.float64())
    return pa.table(output)


def _weights(model_version, model_kind, identifier, count):
    seed = hashlib.sha256(f'{model_version}:{model_kind}:{identifier}'.encode()).digest()
    rng = random.Random(int.from_bytes(seed, 'big'))
    return [rng.random() for _ in range(count)]


def _alert_types(targets, model_version):
    """Random probabilities of every type code per Alert (targets: alert_key)."""
    if targets.column_names != ["alert_key"]:
        raise ProtocolError("Unexpected demo Alert input columns")
    ordered = target_ids(key_ids(targets, "alert_key"))
    columns = score_columns("alert_type", ALERT_TYPES)
    rows = []
    for key in ordered:
        weights = _weights(model_version, "alert_type", key, len(columns))
        total = math.fsum(weights)
        rows.append([value / total for value in weights] if total else [1 / len(columns)] * len(columns))
    output = {"alert_key": pa.array(ordered, type=pa.int64())}
    for index, column in enumerate(columns):
        output[column] = pa.array([row[index] for row in rows], type=pa.float64())
    return pa.table(output)


def validate_scores(scores: pa.Table, expected_ids: Iterable[int], model_kind: str,
                    *, model_version: str, feature_version: str) -> None:
    """Validate received demo output before a caller attempts DB publication."""
    require_versions(model_version, feature_version)
    check_scores(scores, expected_ids, model_kind)
