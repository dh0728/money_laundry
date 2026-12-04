"""Versions, classes and fixed settings of the team's Alert type model ExtraTrees S14-train.

The delivered files under baseline326/ are unchanged; their checksums (the team package's
SHA256SUMS.txt) are checked before every use, so a different file is a different model.
"""
import hashlib
from pathlib import Path

from common.worker_transport import ProtocolError

MODEL_VERSION = "et-s14-train-v1"
# Each Alert's core transactions and the ledger copy (60 days of its accounts' owners).
FEATURE_VERSION = "alert-ledger-v1"
# Result columns, in the model's class order. The codes are the backend's type codes.
CLASSES = ("FAN_OUT", "FAN_IN", "CYCLE", "SCATTER_GATHER", "GATHER_SCATTER", "RANDOM")
# Model input window (package bundle.json): the last 64 core transactions of the 14 calendar
# days ending on the decision day, and the ledger from 60 days before it.
WINDOW_DAYS = 14
MAX_CORE = 64
LOOKBACK_DAYS = 60
# The service ledgers are the source data moved 364 days later (weekdays kept); the model's
# minute index starts at 2022-08-01, so its dates are moved back before scoring.
DATE_SHIFT_DAYS = 364

PACKAGE = Path(__file__).resolve().parent / "baseline326"
ASSET_SHA256 = {
    "__init__.py": "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
    "et_inference.py": "f76b34c056676256892b2701b0759b227270d2c8c9959bae0f1c80c4f03d8ad0",
    "run_pipeline.py": "8a99a2b286512027db12dfa71ead8245543d8de4b98c2dbc8c2bff3d7ed15464",
    "schema.json": "5579f7f74f6e21bf698998a6b6322963427ef093de1e9de08f87086952b081d4",
    "models/S14-train.joblib": "da17e9ae8a53114880026af1f3b66bb164ab4d678db0de7f3bec824edc5912df",
    "models/currency_calibration.csv": "3472ed179860bbc112327be4a9a292c8bc8e9cc77cc6508024751020d31273a7",
    "models/membership.txt": "92d4940d70d5ef77c2ea346ca75fd47d26063d44f0dfff7b55f3de5fd164a5a7",
    "pipeline/__init__.py": "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
    "pipeline/account_index.py": "dd1d22362885592fa1209d25e319270397bf4ba6b4ad6fe35617fe128e06fd73",
    "pipeline/config.py": "fd4aac63eccd3f43ad33e1ed3b2988e803ca3ef08463cb8e8611ba9cc6d63c6f",
    "pipeline/context_features.py": "60c190003c62a29c7042b5f57c38065fa644cb754b5a7c3060e70415c41b8902",
    "pipeline/edges.py": "bf786032a0bef8a125bf294a4f0e4118c73b54be42a8dc3709b64c350652908d",
    "pipeline/flows.py": "94b251c2a152a5c589e5cc67ac6ea4bb3f0a0a1227c144573974747375c521ab",
    "pipeline/structure.py": "6fd441e7b462de2dfda42df25fb380c9a74b0f6d9d3c1a4d2b21c38efb9a1e97",
    "pipeline/transaction_features.py": "a1b3bc756f330a9781c012de21f4fec727a844c36e2ad7964b49650dd05142ee",
}


def supported_versions(model_version, feature_version):
    return model_version == MODEL_VERSION and feature_version == FEATURE_VERSION


def require_versions(model_version, feature_version):
    if not supported_versions(model_version, feature_version):
        raise ProtocolError("Unsupported s14_alert_type versions")


def verify_assets():
    """Fail unless every delivered file is byte-identical to the package."""
    for name, expected in ASSET_SHA256.items():
        path = PACKAGE / name
        if not path.is_file():
            raise ProtocolError("Missing s14_alert_type file")
        with path.open("rb") as stream:
            if hashlib.file_digest(stream, "sha256").hexdigest() != expected:
                raise ProtocolError("s14_alert_type file checksum mismatch")
