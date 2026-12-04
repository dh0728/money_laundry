"""Team binary model Multi-FraudGT 18 features: materials -> features and graph -> laundering risk.

fgt18.py, assets/ and weights/ are the delivered files, unchanged. This module connects them to
the server contract: materials -> the delivered transactions and KYC tables, preprocessing from
the whole frozen input with the graph closed at its last day, one p_laundering per TARGET. Runs
in the model child process; no DB access.

The delivered code keeps one of the transactions whose every field is the same (the smallest
ID); the others get that transaction's score, so every TARGET is answered.
"""
from collections.abc import Iterable
import json
import os
from pathlib import Path
import tempfile
import time

import numpy as np
import pyarrow as pa

from common.model_contract import ModelExecutionError
from common.score_contract import check_scores, target_ids
from common.worker_transport import ProtocolError
from models.multi_fraudgt18.spec import BATCH_SIZE, SAMPLING_SEED, require_versions

PACKAGE = Path(__file__).resolve().parent
DEVICE = os.environ.get("MULTI_FRAUDGT18_DEVICE", "cpu")
THREADS = int(os.environ.get("MULTI_FRAUDGT18_THREADS", "2"))
MEMORY_LIMIT = os.environ.get("MULTI_FRAUDGT18_MEMORY_LIMIT", "2GB")
# With a ledger copy the model reads the whole frozen input from it and appends its step
# times to timings.jsonl next to the copy (replica/models/multi_fraudgt18/).
USES_LEDGER = True


def _quiet(*_):
    pass


def calculate_inputs(inputs, model_kind, *, model_version, feature_version):
    require_versions(model_version, feature_version)
    if model_kind != "binary":
        raise ProtocolError("multi_fraudgt18 scores only the binary model kind")
    if "targets" not in inputs or "tx_id" not in inputs["targets"].column_names:
        raise ProtocolError("multi_fraudgt18 requires the targets file")
    ids = target_ids(inputs["targets"].column("tx_id").to_pylist())
    ledger = inputs.get("ledger")
    timings, started = {}, time.perf_counter()
    if ledger is not None:
        inputs = ledger.inputs(inputs["targets"])
    from models.multi_fraudgt18.materials import normalize
    with tempfile.TemporaryDirectory(prefix="multi-fraudgt18-") as folder:
        (transactions, kyc), context_end, tx_ids = normalize(inputs, Path(folder))
        edges = np.searchsorted(tx_ids, np.asarray(ids, np.int64))
        if (edges >= len(tx_ids)).any() or (tx_ids[np.minimum(edges, len(tx_ids) - 1)] != ids).any():
            raise ProtocolError("TARGET missing from the transactions material")
        timings["materials"] = round(time.perf_counter() - started, 3)
        risk, scored = _risk(transactions, kyc, str(context_end), edges, Path(folder), timings)
    timings["total"] = round(time.perf_counter() - started, 3)
    if ledger is not None:
        with (ledger.model_dir("multi_fraudgt18") / "timings.jsonl").open("a", encoding="utf-8") as stream:
            stream.write(json.dumps(dict(seq=ledger.seq, targets=len(ids), scored=scored, **timings)) + "\n")
    return pa.table({"tx_id": pa.array(ids, pa.int64()), "p_laundering": pa.array(risk, pa.float64())})


def _risk(transactions, kyc, context_end, edges, folder, timings):
    """Score of each TARGET edge (in the given order) and the number of transactions scored."""
    import pandas as pd
    import torch
    from models.multi_fraudgt18 import fgt18
    mark = time.perf_counter()
    try:
        predictor = fgt18.FgtPredictor(PACKAGE / "weights", device=DEVICE, threads=THREADS)
    except torch.cuda.OutOfMemoryError:
        raise ModelExecutionError("GPU_OUT_OF_MEMORY", "LOAD_MODEL") from None
    except Exception:
        raise ModelExecutionError("MODEL_LOAD_FAILED", "LOAD_MODEL") from None
    timings["load_model"] = round(time.perf_counter() - mark, 3)
    mark = time.perf_counter()
    prepared = fgt18.prepare(str(transactions), str(kyc), str(PACKAGE / "assets/currency_scale.parquet"),
                             end_date=context_end, threads=THREADS, memory_limit=MEMORY_LIMIT,
                             temp_dir=folder / "duckdb", log=_quiet)
    try:
        # DuckDB 2 refuses register() (used by targets) while the last query's result is
        # unfinished; prepare ends on fetchone(), so finish the connection first.
        prepared.con.execute("SELECT 1").fetchall()
        rows = prepared.targets(None, None, edge_ids=edges)
        timings["preprocess"] = round(time.perf_counter() - mark, 3)
        mark = time.perf_counter()
        try:
            scores = predictor.predict(prepared, rows, context_end, batch_size=BATCH_SIZE,
                                       seed=SAMPLING_SEED, log=_quiet)
        except torch.cuda.OutOfMemoryError:
            raise ModelExecutionError("GPU_OUT_OF_MEMORY", "INFERENCE") from None
        timings["inference"] = round(time.perf_counter() - mark, 3)
        prepared.con.execute("SELECT 1").fetchall()
        prepared.con.register("target_edges", pd.DataFrame({"edge_id": edges}))
        kept = prepared.con.execute("""SELECT t.edge_id, m.kept_edge_id FROM target_edges t
            JOIN dup_map m USING (edge_id)""").df()
    finally:
        prepared.con.close()
    risk = dict(zip(scores["edge_id"].astype("int64").tolist(), scores["risk_score"].astype(float).tolist()))
    kept = dict(zip(kept["edge_id"].astype("int64").tolist(), kept["kept_edge_id"].astype("int64").tolist()))
    try:
        return [risk[kept[edge]] for edge in edges.tolist()], len(risk)
    except KeyError:
        raise ModelExecutionError("MODEL_OUTPUT_INVALID", "POSTPROCESS") from None


def validate_scores(scores: pa.Table, expected_ids: Iterable[int], model_kind: str,
                    *, model_version: str, feature_version: str) -> None:
    require_versions(model_version, feature_version)
    check_scores(scores, expected_ids, model_kind)
