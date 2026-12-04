"""multi_fraudgt18 gives the delivered notebook's scores for every TARGET from our materials.

Fixtures are the delivery's synthetic example and the notebook's own output for it (every
transaction of 2023-01-20..21, one of them merged as a duplicate). Scoring tests run where torch,
torch-geometric, pyg_lib and duckdb import (the inference server or its test image); the
materials conversion runs everywhere.
"""
from datetime import timedelta, timezone
import importlib.util
import json
from pathlib import Path
import tempfile
import unittest

import pyarrow as pa
import pyarrow.compute as pc
import pyarrow.parquet as pq

from common.model_contract import ModelExecutionError
from common.worker_transport import ProtocolError
from inference_worker.model_adapter import run_model
from models.multi_fraudgt18 import materials
from models.multi_fraudgt18.spec import FEATURE_VERSION, MODEL_VERSION

FIXTURES = Path(__file__).resolve().parent / "fixtures/multi_fraudgt18"
VERSIONS = dict(model_version=MODEL_VERSION, feature_version=FEATURE_VERSION)
TOLERANCE = 1e-6  # absolute, on the probability
# Backend tx_ids are positive and sparse: example edge e becomes tx_id 1000 + 3e (order kept).
tx_id = lambda edge: 1000 + 3 * edge


def model_stack():
    try:
        return all(importlib.util.find_spec(name) for name in
                   ("torch", "torch_geometric", "pyg_lib", "duckdb")) and __import__("torch") is not None
    except OSError:  # torch present but its native libraries cannot load here
        return False


def example_materials():
    """The delivery's example transactions/KYC expressed as the backend's materials files."""
    tx = pq.read_table(FIXTURES / "transactions.parquet")
    kyc = pq.read_table(FIXTURES / "kyc.parquet").to_pylist()
    iso = {name: code for code, name in materials.CURRENCY_NAMES.items()}
    account = lambda node: f"acct-{node:06d}"  # sorted IDs keep the example's node order
    kst = timezone(timedelta(hours=9))
    occurred = [ts.replace(tzinfo=kst).astimezone(timezone.utc) for ts in tx.column("ts").to_pylist()]
    transactions = pa.table({
        "tx_id": pa.array([tx_id(e) for e in tx.column("edge_id").to_pylist()], pa.int64()),
        "input_role": pa.array(["CONTEXT"] * tx.num_rows),
        "occurred_at": pa.array(occurred, pa.timestamp("us", tz="UTC")),
        "from_account_id": pa.array([account(v) for v in tx.column("src").to_pylist()]),
        "to_account_id": pa.array([account(v) for v in tx.column("dst").to_pylist()]),
        "amount_paid": pc.cast(tx.column("paid"), pa.decimal128(24, 6)),
        "amount_received": pc.cast(tx.column("received"), pa.decimal128(24, 6)),
        "payment_currency": pa.array([iso[v] for v in tx.column("payment_currency").to_pylist()]),
        "receiving_currency": pa.array([iso[v] for v in tx.column("receiving_currency").to_pylist()]),
        "payment_format": tx.column("payment_format"),
    })
    accounts = pa.table({
        "account_id": pa.array([account(row["node_id"]) for row in kyc]),
        "owner_id": pa.array([row["entity_id"] for row in kyc]),
        "entity_type": pa.array([None] * len(kyc), pa.string()),
        "country": pa.array([None] * len(kyc), pa.string()),
    })
    return transactions, accounts


def expected_scores():
    """The notebook's output for the example, keyed by our tx_id."""
    rows = [json.loads(line) for line in (FIXTURES / "expected_scores.jsonl").read_text(encoding="utf-8").splitlines()]
    return {tx_id(row["edge_id"]): row["risk_score"] for row in rows}


def targets(ids):
    return pa.table({"tx_id": pa.array(sorted(ids), pa.int64())})


class _Ledger:
    """Stands in for inference_worker.replica.Ledger: the whole frozen input and a model folder."""

    def __init__(self, transactions, accounts, folder):
        self.materials, self.folder, self.seq = (transactions, accounts), Path(folder), 3

    def inputs(self, targets):
        return {"targets": targets, "transactions": self.materials[0], "accounts": self.materials[1]}

    def model_dir(self, name):
        folder = self.folder / "models" / name
        folder.mkdir(parents=True, exist_ok=True)
        return folder


class MaterialsTests(unittest.TestCase):
    def test_materials_become_the_delivered_input_tables(self):
        transactions, accounts = example_materials()
        with tempfile.TemporaryDirectory() as folder:
            (tx_path, kyc_path), context_end, tx_ids = materials.normalize(
                {"transactions": transactions, "accounts": accounts}, Path(folder))
            got = pq.read_table(tx_path).to_pylist()
            kyc = pq.read_table(kyc_path).to_pylist()
        original = pq.read_table(FIXTURES / "transactions.parquet").to_pylist()
        nodes = sorted(row["node_id"] for row in pq.read_table(FIXTURES / "kyc.parquet").to_pylist())
        owners = {row["node_id"]: row["entity_id"] for row in pq.read_table(FIXTURES / "kyc.parquet").to_pylist()}
        self.assertEqual([tx_ids[row["edge_id"]] for row in got], [tx_id(row["edge_id"]) for row in original])
        # The example's edge IDs are 0..n-1 in order, so renumbering gives them back.
        self.assertEqual([row["edge_id"] for row in got], [row["edge_id"] for row in original])
        for row, source in zip(got, original):
            for column in ("ts", "payment_currency", "receiving_currency", "payment_format"):
                self.assertEqual(row[column], source[column], column)
            self.assertEqual((nodes[row["src"]], nodes[row["dst"]]), (source["src"], source["dst"]))
            self.assertAlmostEqual(row["paid"], source["paid"], places=6)
        self.assertEqual([row["entity_id"] for row in kyc], [owners[node] for node in nodes])
        self.assertEqual(str(context_end), "2023-01-21")

    def test_unknown_currency_missing_account_or_partial_minute_is_an_input_error(self):
        transactions, accounts = example_materials()
        seconds = pc.add(transactions.column("occurred_at"), pa.scalar(timedelta(seconds=30)))
        for broken in ({"transactions": transactions.set_column(
                            transactions.column_names.index("payment_currency"), "payment_currency",
                            pa.array(["KRW"] * transactions.num_rows)), "accounts": accounts},
                       {"transactions": transactions, "accounts": accounts.slice(1)},
                       {"transactions": transactions.set_column(
                            transactions.column_names.index("occurred_at"), "occurred_at", seconds),
                        "accounts": accounts},
                       {"transactions": transactions}):
            with self.subTest(), tempfile.TemporaryDirectory() as folder, self.assertRaises(ProtocolError):
                materials.normalize(broken, Path(folder))

    def test_wrong_kind_or_missing_target_is_input_invalid(self):
        transactions, accounts = example_materials()
        inputs = {"transactions": transactions, "accounts": accounts}
        for ids, kind in (([tx_id(6078)], "alert_type"), ([tx_id(6078), 5], "binary")):
            with self.subTest(kind=kind), self.assertRaises(ModelExecutionError) as caught:
                run_model(dict(inputs, targets=targets(ids)), kind, **VERSIONS)
            self.assertEqual(caught.exception.code, "INPUT_INVALID")


@unittest.skipUnless(model_stack(), "torch, torch-geometric, pyg_lib and duckdb are required")
class DeliveredScoreTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.expected = expected_scores()
        cls.transactions, cls.accounts = example_materials()

    def assert_delivered_scores(self, scores):
        from models.multi_fraudgt18.model import validate_scores
        validate_scores(scores, self.expected, "binary", **VERSIONS)
        got = dict(zip(scores.column("tx_id").to_pylist(), scores.column("p_laundering").to_pylist()))
        for key, risk in self.expected.items():
            self.assertAlmostEqual(got[key], risk, delta=TOLERANCE, msg=key)

    def test_backend_materials_give_the_notebook_scores(self):
        scores = run_model({"targets": targets(self.expected), "transactions": self.transactions,
                            "accounts": self.accounts}, "binary", **VERSIONS)
        self.assert_delivered_scores(scores)

    def test_ledger_copy_gives_the_same_scores_and_records_step_times(self):
        with tempfile.TemporaryDirectory() as folder:
            ledger = _Ledger(self.transactions, self.accounts, folder)
            scores = run_model({"targets": targets(self.expected), "ledger": ledger}, "binary", **VERSIONS)
            line, = (Path(folder) / "models/multi_fraudgt18/timings.jsonl").read_text(encoding="utf-8").splitlines()
        self.assert_delivered_scores(scores)
        record = json.loads(line)
        # One of the 692 TARGETs is merged into an identical transaction, so 691 are scored.
        self.assertEqual((record["seq"], record["targets"], record["scored"]), (3, len(self.expected), len(self.expected) - 1))
        self.assertTrue({"materials", "load_model", "preprocess", "inference", "total"} <= set(record))


if __name__ == "__main__":
    unittest.main()
