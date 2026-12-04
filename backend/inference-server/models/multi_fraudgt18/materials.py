"""Materials sent by the backend -> the transactions/KYC files the delivered code reads.

Rules follow the delivered input table contract (README of the 2026-11-28 delivery):
- ts is the source report wall clock. The backend stores report time read as Asia/Seoul,
  so converting the UTC instant back to Asia/Seoul restores it. Times must fall on a whole minute.
- edge_id must be below 2^31. Transactions are numbered 0.. in tx_id order; the model only uses
  their order (duplicate merge keeps the smallest, ties sort by it), so scores do not change.
- accounts are numbered densely in sorted account-ID order; neighbour sampling follows these
  numbers, and they stay the same for the same frozen input. entity_id is the pseudonymous owner.
- currencies use the source names the calibration file is keyed by.
"""
import numpy as np
import pyarrow as pa
import pyarrow.compute as pc
import pyarrow.parquet as pq

from common.worker_transport import ProtocolError

# ISO code (ledger) -> source currency name (calibration key).
CURRENCY_NAMES = {
    "AUD": "Australian Dollar", "BTC": "Bitcoin", "BRL": "Brazil Real", "CAD": "Canadian Dollar",
    "EUR": "Euro", "MXN": "Mexican Peso", "RUB": "Ruble", "INR": "Rupee", "SAR": "Saudi Riyal",
    "ILS": "Shekel", "CHF": "Swiss Franc", "GBP": "UK Pound", "USD": "US Dollar", "JPY": "Yen",
    "CNY": "Yuan",
}
REQUIRED = {
    "transactions": ("tx_id", "occurred_at", "from_account_id", "to_account_id", "amount_paid",
                     "amount_received", "payment_currency", "receiving_currency", "payment_format"),
    "accounts": ("account_id", "owner_id"),
}


def _currency(column):
    names = [CURRENCY_NAMES.get((code or "").strip()) for code in column.to_pylist()]
    if None in names:
        raise ProtocolError("Currency outside the model calibration")
    return pa.array(names, pa.string())


def normalize(inputs, directory):
    """Write transactions.parquet and kyc.parquet into directory.

    Returns their paths, the context end date and the tx_ids in edge_id order (edge_id i is
    tx_ids[i]).
    """
    for name, columns in REQUIRED.items():
        table = inputs.get(name)
        if table is None or any(column not in table.column_names for column in columns):
            raise ProtocolError("The model requires the transactions and accounts materials")
    transactions, accounts = inputs["transactions"], inputs["accounts"]
    if transactions.num_rows == 0:
        raise ProtocolError("No transactions in the materials")
    ids = np.asarray(transactions.column("tx_id").to_numpy(zero_copy_only=False), np.int64)
    tx_ids = np.sort(ids)
    if len(tx_ids) >= 2**31 or (tx_ids[1:] == tx_ids[:-1]).any():
        raise ProtocolError("Duplicate transaction in the materials")
    order = sorted(accounts.column("account_id").to_pylist())
    if len(set(order)) != len(order):
        raise ProtocolError("Duplicate account in the materials")
    node = {account: index for index, account in enumerate(order)}
    try:
        src = [node[account] for account in transactions.column("from_account_id").to_pylist()]
        dst = [node[account] for account in transactions.column("to_account_id").to_pylist()]
    except KeyError:
        raise ProtocolError("Transaction account missing from the materials") from None
    occurred = transactions.column("occurred_at")
    if not pa.types.is_timestamp(occurred.type) or occurred.type.tz is None:
        raise ProtocolError("occurred_at must be a timezone-aware instant")
    # Same instant shown in Asia/Seoul, then its wall clock without a zone.
    local = pc.local_timestamp(pc.cast(occurred, pa.timestamp("us", tz="Asia/Seoul")))
    if not pc.all(pc.equal(local, pc.floor_temporal(local, unit="minute"))).as_py():
        raise ProtocolError("occurred_at must fall on a whole minute")
    normalized = pa.table({
        "edge_id": pa.array(np.searchsorted(tx_ids, ids), pa.int64()),
        "ts": pc.cast(local, pa.timestamp("us")),
        "src": pa.array(src, pa.int64()), "dst": pa.array(dst, pa.int64()),
        "paid": pc.cast(transactions.column("amount_paid"), pa.float64()),
        "received": pc.cast(transactions.column("amount_received"), pa.float64()),
        "payment_currency": _currency(transactions.column("payment_currency")),
        "receiving_currency": _currency(transactions.column("receiving_currency")),
        "payment_format": pc.cast(transactions.column("payment_format"), pa.string()),
    })
    owner = dict(zip(accounts.column("account_id").to_pylist(), accounts.column("owner_id").to_pylist()))
    kyc = pa.table({
        "node_id": pa.array(range(len(order)), pa.int64()),
        "entity_id": pa.array([None if owner[a] is None else str(owner[a]) for a in order], pa.string()),
    })
    paths = directory / "transactions.parquet", directory / "kyc.parquet"
    pq.write_table(normalized, paths[0])
    pq.write_table(kyc, paths[1])
    context_end = pc.max(pc.cast(normalized.column("ts"), pa.date32())).as_py()
    return paths, context_end, tx_ids
