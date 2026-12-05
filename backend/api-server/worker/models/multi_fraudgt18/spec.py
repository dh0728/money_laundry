"""Versions the backend binds for the team's binary model Multi-FraudGT 18 features (backend/inference-server models/multi_fraudgt18)."""
from common.worker_transport import ProtocolError

MODEL_VERSION = "fraudgt18_e276_v1"
FEATURE_VERSION = "materials-v1"
# The one place the suspicious threshold is set: a run binding this model records it as its
# threshold (risk >= threshold). The delivery's validation threshold tuned to 90% precision
# (weights/model_config.json thresholds.validation_precision_90); tune it here only
# (user decision, 2026-12-04).
RECOMMENDED_THRESHOLD = 0.26505756880786063
# Alert seed promotion (alerts/seed_promotion.py) on this model's score scale: dual-threshold
# low value and amount-ratio chaining floor. Provisional: the values picked for the previous
# binary models; pick again from this model's HI-Medium run (user decision, 2026-12-04).
ALERT_SEED_LOW = 0.1
ALERT_CHAIN_FLOOR = 0.01


def supported_versions(model_version, feature_version):
    return model_version == MODEL_VERSION and feature_version == FEATURE_VERSION


def require_versions(model_version, feature_version):
    if not supported_versions(model_version, feature_version):
        raise ProtocolError("Unsupported multi_fraudgt18 versions")