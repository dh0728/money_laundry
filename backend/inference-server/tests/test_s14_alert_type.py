"""s14_alert_type gives the delivered package's probabilities for each Alert from our files.

The fixture is the package's ledger example (example/ of the delivered folder) written as the
backend sends it: UTC instants 364 days later, ISO currencies, account and owner IDs, and each
Alert's core transactions up to the decision day 2022-10-10. expected.json holds the
package's own example/expected.csv. Scoring tests run where scikit-learn, LightGBM, joblib and
duckdb import (the inference server or its test image).
"""
import importlib.util
import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

import pyarrow as pa
import pyarrow.compute as pc
import pyarrow.parquet as pq

from common.model_contract import ModelExecutionError
from common.worker_transport import ProtocolError
from inference_worker.model_adapter import run_model
from inference_worker.replica import Replica
from models.s14_alert_type import spec
from models.s14_alert_type.model import validate_scores

FIXTURES = Path(__file__).resolve().parent / "fixtures/s14_alert_type"
VERSIONS = dict(model_version=spec.MODEL_VERSION, feature_version=spec.FEATURE_VERSION)
TOLERANCE = 1e-12


def model_stack():
    return all(importlib.util.find_spec(name) for name in ("sklearn", "lightgbm", "joblib", "duckdb", "pandas"))


def fixture():
    return {name: pq.read_table(FIXTURES / f"{name}.parquet")
            for name in ("transactions", "accounts", "alert_transactions")}


def targets(keys):
    return pa.table({"alert_key": pa.array(keys, pa.int64())})


class ContractTests(unittest.TestCase):
    def test_wrong_kind_or_incomplete_alert_input_is_input_invalid(self):
        files = fixture()
        cases = {
            "binary kind": ("binary", dict(files, targets=targets([1]))),
            "no core transactions file": ("alert_type", dict(transactions=files["transactions"],
                                                             accounts=files["accounts"], targets=targets([1]))),
            "Alert without core transactions": ("alert_type", dict(files, targets=targets([1, 2, 3, 4, 5, 6, 7]))),
            "duplicate Alert key": ("alert_type", dict(files, targets=targets([1, 1]))),
        }
        for name, (kind, inputs) in cases.items():
            with self.subTest(name), self.assertRaises(ModelExecutionError) as caught:
                run_model(inputs, kind, **VERSIONS)
            self.assertEqual(caught.exception.code, "INPUT_INVALID")

    def test_result_must_carry_the_model_classes_in_order(self):
        scores = pa.table({"alert_key": pa.array([1], pa.int64()),
                           **{name: pa.array([1 / 6], pa.float64()) for name in spec.CLASSES}})
        validate_scores(scores, [1], "alert_type", **VERSIONS)
        swapped = scores.select(["alert_key", *reversed(spec.CLASSES)])
        for bad in (swapped, scores.drop_columns(["RANDOM"]), scores.rename_columns(["tx_id", *spec.CLASSES])):
            with self.subTest(columns=bad.column_names), self.assertRaises(ProtocolError):
                validate_scores(bad, [1], "alert_type", **VERSIONS)

    def test_changed_delivered_file_is_refused(self):
        with patch.dict(spec.ASSET_SHA256, {"models/membership.txt": "0" * 64}), self.assertRaises(ProtocolError):
            spec.verify_assets()
        spec.verify_assets()


@unittest.skipUnless(model_stack(), "scikit-learn, lightgbm, joblib, duckdb and pandas are required")
class PackageScoreTests(unittest.TestCase):
    def setUp(self):
        self.expected = json.loads((FIXTURES / "expected.json").read_text(encoding="utf-8"))
        self.keys = sorted(int(key) for key in self.expected)

    def assert_expected(self, scores):
        self.assertEqual(scores.column_names, ["alert_key", *spec.CLASSES])
        self.assertEqual(scores.column("alert_key").to_pylist(), self.keys)
        for row in scores.to_pylist():
            want = self.expected[str(row["alert_key"])]
            for name in spec.CLASSES:
                self.assertAlmostEqual(row[name], want[name], delta=TOLERANCE, msg=(row["alert_key"], name))

    def test_materials_give_the_package_example_probabilities(self):
        scores = run_model(dict(fixture(), targets=targets(self.keys)), "alert_type", **VERSIONS)
        self.assert_expected(scores)
        validate_scores(scores, self.keys, "alert_type", **VERSIONS)

    def test_ledger_copy_gives_the_same_probabilities_and_records_timings(self):
        files = fixture()
        transactions = files["transactions"].add_column(1, "input_role", pa.array(["CONTEXT"] * files["transactions"].num_rows))
        with tempfile.TemporaryDirectory() as folder:
            replica = Replica(Path(folder) / "replica")
            # Two parts and a later accounts part that wins, as deltas leave the copy.
            first, second = transactions.slice(0, 20), transactions.slice(20)
            ledger = replica.apply(dict(mode="full", base_seq=0, seq=3, rows=20),
                                   dict(transactions=first, accounts=files["accounts"].slice(0, 7),
                                        removed=pa.table({"tx_id": pa.array([], pa.int64())})))
            ledger = replica.apply(dict(mode="delta", base_seq=3, seq=4, rows=transactions.num_rows),
                                   dict(transactions=second, accounts=files["accounts"],
                                        removed=pa.table({"tx_id": pa.array([], pa.int64())})))
            self.assertEqual(len(ledger.files()[0]), 2)
            scores = run_model(dict(targets=targets(self.keys), alert_transactions=files["alert_transactions"],
                                    ledger=ledger), "alert_type", **VERSIONS)
            timings = (Path(folder) / "replica/models/s14_alert_type/timings.jsonl").read_text(encoding="utf-8")
        self.assert_expected(scores)
        self.assertEqual(json.loads(timings)["alerts"], len(self.keys))

    def test_decision_day_is_the_latest_core_transaction_day(self):
        # Alert 1 with tx 1027 of the next day is judged on that day: its result changes.
        files = fixture()
        members = pa.concat_tables([files["alert_transactions"],
                                    pa.table({"alert_key": pa.array([1], pa.int64()), "tx_id": pa.array([1027], pa.int64())})])
        scores = run_model(dict(files, alert_transactions=members, targets=targets(self.keys)), "alert_type", **VERSIONS)
        first = scores.filter(pc.equal(scores.column("alert_key"), 1)).to_pylist()[0]
        self.assertNotEqual([first[name] for name in spec.CLASSES], [self.expected["1"][name] for name in spec.CLASSES])

    def test_missing_ledger_transaction_or_unknown_currency_is_input_invalid(self):
        files = fixture()
        absent = pa.table({"alert_key": pa.array([1], pa.int64()), "tx_id": pa.array([999999], pa.int64())})
        currency = files["transactions"].set_column(
            files["transactions"].column_names.index("payment_currency"), "payment_currency",
            pa.array(["XXX"] * files["transactions"].num_rows))
        for name, inputs in (("absent", dict(files, alert_transactions=absent, targets=targets([1]))),
                             ("currency", dict(files, transactions=currency, targets=targets(self.keys)))):
            with self.subTest(name), self.assertRaises(ModelExecutionError) as caught:
                run_model(inputs, "alert_type", **VERSIONS)
            self.assertEqual(caught.exception.code, "INPUT_INVALID")


if __name__ == "__main__":
    unittest.main()
