"""Versions the backend binds for the team's Alert type model ExtraTrees S14-train (backend/inference-server models/s14_alert_type)."""
from common.worker_transport import ProtocolError

MODEL_VERSION = "et-s14-train-v1"
FEATURE_VERSION = "alert-ledger-v1"


def supported_versions(model_version, feature_version):
    return model_version == MODEL_VERSION and feature_version == FEATURE_VERSION


def require_versions(model_version, feature_version):
    if not supported_versions(model_version, feature_version):
        raise ProtocolError("Unsupported s14_alert_type versions")
