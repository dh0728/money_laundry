import io
import unittest

import pyarrow as pa
import pyarrow.parquet as pq

from models.demo_random.spec import FEATURE_VERSION, MODEL_VERSION, LEGACY_MODEL_VERSION
from tests.demo_inputs import build_targets
from models.demo_random.model import calculate, validate_scores
from common.score_contract import ALERT_TYPES
from common.worker_transport import ProtocolError

VERSIONS = dict(model_version=MODEL_VERSION, feature_version=FEATURE_VERSION)


def alert_targets(keys):
    return pa.table({"alert_key": pa.array(sorted(keys), pa.int64())})


class DemoCalculatorTests(unittest.TestCase):
    def test_approved_formula_boundaries_and_parquet_roundtrip(self):
        VERSIONS = dict(model_version=LEGACY_MODEL_VERSION, feature_version=FEATURE_VERSION)
        targets = build_targets([100, 99, 1, 2**63 - 1])
        binary = calculate(targets, "binary", **VERSIONS)
        self.assertEqual(binary.column("p_laundering").to_pylist(),
                         [0.015, 0.995, 0.005, 0.075])
        stream = io.BytesIO()
        pq.write_table(binary, stream)
        restored = pq.read_table(io.BytesIO(stream.getvalue()))
        validate_scores(restored, [100, 99, 1, 2**63 - 1], "binary", **VERSIONS)

    def test_order_and_repeated_calculation_do_not_change_results(self):
        for kind, targets in (("binary", build_targets(range(1, 101))), ("alert_type", alert_targets(range(1, 101)))):
            reversed_targets = targets.take(pa.array(list(reversed(range(100)))))
            first = calculate(targets, kind, **VERSIONS)
            self.assertTrue(first.equals(calculate(reversed_targets, kind, **VERSIONS)))
            self.assertTrue(first.equals(calculate(targets, kind, **VERSIONS)))
            validate_scores(first, range(1, 101), kind, **VERSIONS)

    def test_random_scores_are_batch_independent_and_not_modulo_100(self):
        for kind, build in (('binary', build_targets), ('alert_type', alert_targets)):
            together = calculate(build([1, 101, 201]), kind, **VERSIONS)
            separate = pa.concat_tables([calculate(build([i]), kind, **VERSIONS)
                                         for i in [1, 101, 201]])
            self.assertTrue(together.equals(separate))
            self.assertEqual(len(set(together.column(1).to_pylist())), 3)
            stream = io.BytesIO()
            pq.write_table(together, stream)
            validate_scores(pq.read_table(io.BytesIO(stream.getvalue())),
                            [1, 101, 201], kind, **VERSIONS)

    def test_alert_types_are_the_six_type_codes(self):
        scores = calculate(alert_targets([5]), "alert_type", **VERSIONS)
        self.assertEqual(scores.column_names, ["alert_key", *ALERT_TYPES])
        with self.assertRaises(ProtocolError):
            calculate(build_targets([5]), "alert_type", **VERSIONS)

    def test_raw_columns_wrong_values_and_input_types_rejected(self):
        targets = build_targets([1, 2])
        for bad in (
            targets.append_column("Is Laundering", pa.array([0, 1])),
            targets.set_column(1, "demo_value", pa.array([1, 3], type=pa.int64())),
            targets.set_column(1, "demo_value", pa.array([1, None], type=pa.int64())),
            targets.set_column(1, "demo_value", pa.array([1., 2.])),
            targets.set_column(0, "tx_id", pa.array([1., 2.])),
        ):
            with self.subTest(schema=bad.schema), self.assertRaises(ProtocolError):
                calculate(bad, "binary", **VERSIONS)
        self.assertEqual(targets.column_names, ["tx_id", "demo_value"])

    def test_missing_extra_duplicate_and_null_result_ids_rejected(self):
        for ids in ([1], [1, 2, 3], [1, 1], [1, None]):
            scores = pa.table({"tx_id": pa.array(ids, type=pa.int64()),
                               "p_laundering": pa.array([0.5] * len(ids))})
            with self.subTest(ids=ids), self.assertRaises(ProtocolError):
                validate_scores(scores, [1, 2], "binary", **VERSIONS)

    def test_nonfinite_out_of_range_null_and_wrong_dtype_rejected(self):
        scores = calculate(build_targets([1]), "binary", **VERSIONS)
        for values in (pa.array([float("nan")]), pa.array([float("inf")]),
                       pa.array([-0.01]), pa.array([1.01]),
                       pa.array([None], type=pa.float64()),
                       pa.array([0.5], type=pa.float32())):
            with self.subTest(values=values), self.assertRaises(ProtocolError):
                validate_scores(scores.set_column(1, "p_laundering", values),
                                [1], "binary", **VERSIONS)

    def test_type_sum_tolerance(self):
        scores = calculate(alert_targets([1]), "alert_type", **VERSIONS)
        for delta, accepted in [(5e-10, True), (2e-9, False), (0.1, False)]:
            altered = scores.set_column(1, "FAN_OUT", pa.array([scores["FAN_OUT"][0].as_py() + delta]))
            if accepted:
                validate_scores(altered, [1], "alert_type", **VERSIONS)
            else:
                with self.assertRaises(ProtocolError):
                    validate_scores(altered, [1], "alert_type", **VERSIONS)

    def test_version_and_model_mixing_rejected(self):
        targets = build_targets([1])
        scores = calculate(targets, "binary", **VERSIONS)
        for versions in (dict(VERSIONS, model_version="dummy-v1"),
                         dict(VERSIONS, feature_version="dummy-input-v1")):
            with self.assertRaises(ProtocolError):
                calculate(targets, "binary", **versions)
            with self.assertRaises(ProtocolError):
                validate_scores(scores, [1], "binary", **versions)
        with self.assertRaises(ProtocolError):
            calculate(targets, "unknown", **VERSIONS)
        with self.assertRaises(ProtocolError):
            validate_scores(scores, [1], "alert_type", **VERSIONS)


if __name__ == "__main__":
    unittest.main()
