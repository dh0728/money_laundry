"""Versions and fixed settings of the team's binary model Multi-FraudGT 18 features (epoch 276).

The delivered weights are checked against the sha256 in weights/model_config.json on every load.
"""
from common.worker_transport import ProtocolError

MODEL_VERSION = "fraudgt18_e276_v1"
FEATURE_VERSION = "materials-v1"
# A transaction's score depends on the other targets scored in its batch and on the sampling
# seed, so both stay the delivered defaults for this model version.
BATCH_SIZE = 2048
SAMPLING_SEED = 42


def supported_versions(model_version, feature_version):
    return model_version == MODEL_VERSION and feature_version == FEATURE_VERSION


def require_versions(model_version, feature_version):
    if not supported_versions(model_version, feature_version):
        raise ProtocolError("Unsupported multi_fraudgt18 versions")
