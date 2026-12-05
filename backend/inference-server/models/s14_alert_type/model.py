"""Team Alert type model ExtraTrees S14-train: each Alert's core transactions and the ledger
copy -> probabilities of the 6 types.

baseline326/ holds the delivered feature pipeline and model files, unchanged. This module
connects them to the server contract, as the package's own ledger mode does (asof_frame.py,
ledger_predict.py):
- targets lists the Alerts (alert_key); alert_transactions lists each Alert's core transactions
  (alert_key, tx_id).
- An Alert's decision day is the day of its latest core transaction. Its input is its core
  transactions of the 14 calendar days ending that day, the last 64 in time order, and the
  ledger of the 60 days before: every transaction of the owners of the core transactions'
  accounts, up to the end of the decision day.
- Times are the report wall clock (the backend stores it read as Asia/Seoul, UTC+9 without
  daylight saving) moved back DATE_SHIFT_DAYS; currencies use the source names; accounts and
  transactions are numbered densely, transactions in time order.
Runs in the model child process; no DB access.
"""
from collections import defaultdict
from collections.abc import Iterable
from datetime import date, datetime, timedelta, timezone
import json
import os
from pathlib import Path
import tempfile
import time

import numpy as np
import pyarrow as pa
import pyarrow.compute as pc
import pyarrow.parquet as pq

from common.score_contract import check_scores, score_columns, target_ids
from common.worker_transport import ProtocolError, key_ids
from models.s14_alert_type.spec import (CLASSES, DATE_SHIFT_DAYS, LOOKBACK_DAYS, MAX_CORE, PACKAGE,
                                        WINDOW_DAYS, require_versions, verify_assets)

# Reads only the rows it needs from the ledger copy (inputs["ledger"]).
USES_LEDGER = True
THREADS = int(os.environ.get("S14_ALERT_TYPE_THREADS", "2"))
MEMORY_LIMIT = os.environ.get("S14_ALERT_TYPE_MEMORY_LIMIT", "2GB")
# ISO code (ledger) -> source currency name (the package's currency list).
CURRENCY_NAMES = {
    "AUD": "Australian Dollar", "BTC": "Bitcoin", "BRL": "Brazil Real", "CAD": "Canadian Dollar",
    "EUR": "Euro", "MXN": "Mexican Peso", "RUB": "Ruble", "INR": "Rupee", "SAR": "Saudi Riyal",
    "ILS": "Shekel", "CHF": "Swiss Franc", "GBP": "UK Pound", "USD": "US Dollar", "JPY": "Yen",
    "CNY": "Yuan",
}
ENTITY_TYPES = ("Corporation", "Partnership", "Sole Proprietorship", "Individual", "Country", "Direct")
MEMBERS = pa.schema([("alert_key", pa.int64()), ("tx_id", pa.int64())])
SEOUL = timedelta(hours=9)
DAY_US = 86_400_000_000
_LOADED = {}


def _package():
    """(pipeline module, inference module, model, schema columns), checked once per process."""
    if not _LOADED:
        verify_assets()
        # scikit-learn first: on Windows it loads the OpenMP runtime LightGBM needs.
        import joblib
        import sklearn  # noqa: F401
        from models.s14_alert_type.baseline326 import et_inference, run_pipeline
        schema = json.loads((PACKAGE / "schema.json").read_text(encoding="utf-8"))
        model = joblib.load(PACKAGE / "models" / "S14-train.joblib")
        if model["columns"] != schema["columns"] or list(model["labels"]) != schema["labels"]:
            raise ProtocolError("s14_alert_type features or classes differ from the package")
        if len(schema["labels"]) != len(CLASSES):
            raise ProtocolError("s14_alert_type class count differs from the package")
        _LOADED.update(pipeline=run_pipeline, inference=et_inference, model=model, columns=schema["columns"])
    return _LOADED


def _members(table, keys):
    """alert_key -> core tx_ids, every listed Alert having at least one."""
    if not table.schema.equals(MEMBERS, check_metadata=False):
        raise ProtocolError("Unexpected alert_transactions columns")
    if table.column("alert_key").null_count or table.column("tx_id").null_count:
        raise ProtocolError("Null in alert_transactions")
    members = defaultdict(set)
    for key, tx in zip(table.column("alert_key").to_pylist(), table.column("tx_id").to_pylist()):
        if tx in members[key]:
            raise ProtocolError("Duplicate Alert transaction")
        members[key].add(tx)
    if set(members) != set(keys):
        raise ProtocolError("Every Alert needs its core transactions, and only listed Alerts")
    return members


def _connect(inputs):
    import duckdb
    connection = duckdb.connect(config={"threads": THREADS, "memory_limit": MEMORY_LIMIT})
    ledger = inputs.get("ledger")
    if ledger is not None:
        transactions, accounts = ledger.files()
        if not transactions:
            raise ProtocolError("The ledger copy holds no transactions")
        # Views cannot take parameters: name the files through relations instead.
        connection.read_parquet([path.as_posix() for path in transactions], union_by_name=True).create_view("tx")
        connection.read_parquet([path.as_posix() for path in accounts], filename=True,
                                union_by_name=True).create_view("account_rows")
        parts = pa.table({"filename": [path.as_posix() for path in accounts],
                          "part": pa.array(range(len(accounts)), pa.int64())})
        connection.register("account_parts", parts)
        connection.execute("""CREATE VIEW accounts AS SELECT * EXCLUDE(filename,part) FROM (
            SELECT a.*,p.part FROM account_rows a JOIN account_parts p USING(filename)
            QUALIFY row_number() OVER(PARTITION BY a.account_id ORDER BY p.part DESC)=1)""")
    elif "transactions" in inputs and "accounts" in inputs:
        connection.register("tx", inputs["transactions"])
        connection.register("accounts", inputs["accounts"])
    else:
        raise ProtocolError("s14_alert_type needs the ledger copy or the transactions and accounts materials")
    return connection


def _model_time(us):
    """UTC microseconds -> the model's wall-clock datetime64[us]."""
    shift = (SEOUL - timedelta(days=DATE_SHIFT_DAYS)) // timedelta(microseconds=1)
    return (np.asarray(us, np.int64) + shift).astype("datetime64[us]")


def _utc_us(day):
    """Model-calendar midnight -> UTC microseconds of the same ledger instant."""
    moment = datetime.combine(day, datetime.min.time()) + timedelta(days=DATE_SHIFT_DAYS) - SEOUL
    return (moment.replace(tzinfo=timezone.utc) - datetime(1970, 1, 1, tzinfo=timezone.utc)) // timedelta(microseconds=1)


def _cores(connection, members):
    """alert_key -> (decision day, core tx_ids in time order) as the package's ledger mode picks them."""
    pairs = pa.table({"alert_key": pa.array([k for k, ids in members.items() for _ in ids], pa.int64()),
                      "tx_id": pa.array([t for ids in members.values() for t in ids], pa.int64())})
    connection.register("members", pairs)
    rows = connection.execute("""SELECT m.alert_key,m.tx_id,epoch_us(t.occurred_at) FROM members m
        JOIN tx t USING(tx_id)""").fetchall()
    connection.unregister("members")
    if len(rows) != pairs.num_rows:
        raise ProtocolError("An Alert transaction is absent from the ledger")
    by_alert = defaultdict(list)
    for key, tx, us in rows:
        by_alert[key].append((int(_model_time([us])[0].astype(np.int64)), tx))
    cores = {}
    for key, items in by_alert.items():
        items.sort()
        last = items[-1][0] // DAY_US
        day = date(1970, 1, 1) + timedelta(days=last)
        opening = (last - (WINDOW_DAYS - 1)) * DAY_US
        cores[key] = (day, [tx for when, tx in items if when >= opening][-MAX_CORE:])
    return cores


def _history(connection, cores, day, origin):
    """(raw ledger arrays, payment formats, kyc table, tx_id -> edge_id) for one decision day."""
    first = max(day - timedelta(days=LOOKBACK_DAYS), origin)
    start, end = _utc_us(first), _utc_us(day + timedelta(days=1))
    ids = pa.table({"tx_id": pa.array(sorted({tx for core in cores for tx in core}), pa.int64())})
    connection.register("core_ids", ids)
    # The package's owner-context features need every account of the core accounts' owners.
    history = connection.execute("""WITH owners AS (
            SELECT DISTINCT unnest([t.from_owner_id,t.to_owner_id]) AS owner FROM tx t JOIN core_ids USING(tx_id))
        SELECT tx_id,epoch_us(occurred_at) AS us,from_account_id,to_account_id,from_owner_id,to_owner_id,
          CAST(amount_paid AS DOUBLE) AS paid,CAST(amount_received AS DOUBLE) AS received,
          payment_currency,receiving_currency,payment_format
        FROM tx WHERE epoch_us(occurred_at)>=? AND epoch_us(occurred_at)<?
          AND (from_owner_id IN (SELECT owner FROM owners) OR to_owner_id IN (SELECT owner FROM owners))
        ORDER BY us,tx_id""", [start, end]).to_arrow_table()
    connection.unregister("core_ids")
    if history.num_rows == 0 or history.num_rows > np.iinfo(np.int32).max:
        raise ProtocolError("Unsupported ledger history size")
    if any(history.column(name).null_count for name in history.column_names):
        raise ProtocolError("Null in the ledger history")
    names = sorted(set(history.column("from_account_id").to_pylist()) | set(history.column("to_account_id").to_pylist()))
    node = {account: index for index, account in enumerate(names)}
    owner = {}
    for side in ("from", "to"):
        for account, holder in zip(history.column(f"{side}_account_id").to_pylist(),
                                   history.column(f"{side}_owner_id").to_pylist()):
            if owner.setdefault(account, holder) != holder:
                raise ProtocolError("An account has two owners in the ledger")
    connection.register("wanted", pa.table({"account_id": pa.array(names, pa.string())}))
    attributes = {row[0]: row[1:] for row in connection.execute("""SELECT a.account_id,a.entity_type,a.country
        FROM accounts a JOIN wanted USING(account_id)""").fetchall()}
    connection.unregister("wanted")
    kyc = pa.table({
        "node_id": pa.array(range(len(names)), pa.int32()),
        "entity_id": pa.array([str(owner[a]) for a in names], pa.string()),
        "entity_type": pa.array([attributes.get(a, (None, None))[0] if attributes.get(a, (None, None))[0] in ENTITY_TYPES
                                 else None for a in names], pa.string()),
        "country": pa.array([attributes.get(a, (None, None))[1] or None for a in names], pa.string()),
    })
    package = _package()["pipeline"]
    times = _model_time(history.column("us").to_numpy())
    raw = {
        "edge_id": np.arange(history.num_rows, dtype=np.int32),
        "src": np.array([node[a] for a in history.column("from_account_id").to_pylist()], np.int32),
        "dst": np.array([node[a] for a in history.column("to_account_id").to_pylist()], np.int32),
        "minute": ((times - package.ORIGIN.to_datetime64()) // np.timedelta64(1, "m")).astype(np.int32),
        "paid": history.column("paid").to_numpy().astype(np.float64),
        "received": history.column("received").to_numpy().astype(np.float64),
    }
    if not (np.isfinite(raw["paid"]).all() and np.isfinite(raw["received"]).all()
            and (raw["paid"] >= 0).all() and (raw["received"] >= 0).all()):
        raise ProtocolError("Invalid transaction amounts in the ledger")
    for key, column in (("pc", "payment_currency"), ("rc", "receiving_currency")):
        currencies = [CURRENCY_NAMES.get((code or "").strip()) for code in history.column(column).to_pylist()]
        if None in currencies:
            raise ProtocolError("Currency outside the model calibration")
        raw[key] = package.ordinal(pa.array(currencies, pa.string()), package.CURRENCIES)
    if not pc.all(pc.is_in(history.column("payment_format"), value_set=pa.array(package.FORMATS))).as_py():
        raise ProtocolError("Payment format outside the model's list")
    formats = package.ordinal(history.column("payment_format"), package.FORMATS)
    edge = dict(zip(history.column("tx_id").to_pylist(), raw["edge_id"].tolist()))
    return (raw, formats), kyc, edge


def calculate_inputs(inputs, model_kind, *, model_version, feature_version):
    require_versions(model_version, feature_version)
    if model_kind != "alert_type":
        raise ProtocolError("s14_alert_type classifies only the alert_type model kind")
    if "targets" not in inputs or "alert_transactions" not in inputs:
        raise ProtocolError("s14_alert_type requires targets and alert_transactions")
    if inputs["targets"].column_names != ["alert_key"]:
        raise ProtocolError("Unexpected targets columns")
    keys = target_ids(key_ids(inputs["targets"], "alert_key"))
    members = _members(inputs["alert_transactions"], keys)
    started, timings = time.perf_counter(), {}
    loaded = _package()
    pipeline, origin = loaded["pipeline"], loaded["pipeline"].ORIGIN.date()
    probabilities = {}
    with _connect(inputs) as connection:
        cores = _cores(connection, members)
        timings["cores"] = round(time.perf_counter() - started, 3)
        days = defaultdict(list)
        for key, (day, core) in cores.items():
            closing = (datetime.combine(day + timedelta(days=1), datetime.min.time())
                       - datetime.combine(origin, datetime.min.time())) // timedelta(minutes=1)
            if day < origin or not 0 < closing < (1 << 18):
                raise ProtocolError("Decision day outside the model's ledger index")
            days[day].append(key)
        for day, day_keys in sorted(days.items()):
            history, kyc, edge = _history(connection, [cores[key][1] for key in day_keys], day, origin)
            alerts = []
            for key in day_keys:
                core = [edge[tx] for tx in cores[key][1]]
                alerts.append({"alert": key, "core": core, "seed": core[-1]})
            batch = {"cutoff": str(datetime.combine(day + timedelta(days=1), datetime.min.time())), "alerts": alerts}
            with tempfile.TemporaryDirectory(prefix="s14-alert-type-") as folder:
                pq.write_table(kyc, Path(folder) / "kyc.parquet")
                frame = pipeline.alert_frame(Path(folder), batch, loaded["columns"], history=history)
            if frame["alert"].tolist() != day_keys:
                raise ProtocolError("s14_alert_type changed the Alert order")
            scores = loaded["inference"].probabilities(loaded["model"], frame)
            probabilities.update(zip(day_keys, scores.tolist()))
            timings[str(day)] = dict(alerts=len(day_keys), ledger_rows=len(edge),
                                     seconds=round(time.perf_counter() - started, 3))
    timings["total"] = round(time.perf_counter() - started, 3)
    ledger = inputs.get("ledger")
    if ledger is not None:
        with (ledger.model_dir("s14_alert_type") / "timings.jsonl").open("a", encoding="utf-8") as stream:
            stream.write(json.dumps(dict(seq=ledger.seq, alerts=len(keys), **timings)) + "\n")
    output = {"alert_key": pa.array(keys, pa.int64())}
    for index, column in enumerate(score_columns("alert_type", CLASSES)):
        output[column] = pa.array([probabilities[key][index] for key in keys], pa.float64())
    return pa.table(output)


def validate_scores(scores: pa.Table, expected_ids: Iterable[int], model_kind: str,
                    *, model_version: str, feature_version: str) -> None:
    require_versions(model_version, feature_version)
    check_scores(scores, expected_ids, model_kind)
    if tuple(scores.column_names[1:]) != CLASSES:
        raise ProtocolError("s14_alert_type result classes differ from the model")
