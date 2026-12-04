"""Model input preparation (backend worker): Alerts' core transactions -> targets.parquet
(alert_key) and alert_transactions.parquet (alert_key, tx_id).

The input of every Alert type model: the model reads the transactions themselves from the
materials or the inference server's ledger copy.
"""
import pyarrow as pa
import pyarrow.parquet as pq

from common.score_contract import target_ids
from common.worker_transport import ProtocolError

FILES = ("targets", "alert_transactions")
TARGETS = pa.schema([("alert_key", pa.int64())])
MEMBERS = pa.schema([("alert_key", pa.int64()), ("tx_id", pa.int64())])


def write_input(alerts, folder) -> int:
    """Write both files into folder; return the Alert count.

    alerts yields (alert_key, core tx_ids) in ascending alert_key order.
    """
    keys = []
    with pq.ParquetWriter(folder / "alert_transactions.parquet", MEMBERS) as writer:
        for key, ids in alerts:
            ids = sorted(set(ids))
            if not ids:
                raise ProtocolError("An Alert type input needs the Alert's core transactions")
            keys.append(key)
            writer.write_table(pa.table({"alert_key": pa.array([key] * len(ids), pa.int64()),
                                         "tx_id": pa.array(ids, pa.int64())}, schema=MEMBERS))
    if not keys:
        raise ProtocolError("No Alert to classify must complete without inference")
    pq.write_table(pa.table({"alert_key": pa.array(target_ids(keys), pa.int64())}, schema=TARGETS),
                   folder / "targets.parquet")
    return len(keys)
