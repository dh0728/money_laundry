"""Alert 유형 재판정: after a reviewer removes or moves transactions, the affected open Alerts
are judged again by the Alert type model, outside the nightly analysis.

Spring decides which Alerts and which transactions: each Alert's current core transactions (SEED
and CONNECTION it still holds) and the transactions the model reads around them (every
transaction of the core accounts' owners near the decision day). This module sends them to the
inference server the way ALERT_TYPES does (S3 input bundle, PUT, GET until the result), but with
the transactions themselves as materials rather than the server's ledger copy, and waits for the
result in the same call. It reads only the analysis schema and writes nothing to the database:
the result goes back to Spring, which keeps it only if the Alert did not change again meanwhile.

Request (JSON): {"jobId": int, "runId": uuid, "alerts": [{"alertId": int, "txIds": [int]}],
"contextTxIds": [int]}. jobId and runId name the request (the Alerts' latest analysis); the model
input does not depend on them.
Result (JSON): {"modelVersion": str, "requestId": uuid, "elapsedMs": int,
"types": [{"alertId": int, "probabilities": {code: p}}]}.
"""
import hashlib
import json
import math
import time
import uuid
from pathlib import Path

import pyarrow as pa
import pyarrow.parquet as pq

from common.score_contract import ALERT_TYPES, check_scores
from common.worker_transport import ProtocolError, Request, S3Store, encode, publish
from features.materials import ACCOUNTS, TRANSACTIONS
from models import alert_targets, registry

KIND = 'ALERT_TYPE'
# Current version of each transaction, with the service identifiers the models read.
_TRANSACTIONS = """
    SELECT tx_id,'CONTEXT',occurred_at,business_date,from_bank_id,to_bank_id,from_account_id,to_account_id,
           from_owner_id::text,to_owner_id::text,amount_received,receiving_currency,amount_paid,payment_currency,
           payment_format,amount_usd
    FROM analysis.input_ledger WHERE tx_id=ANY(%s) AND valid_to_seq IS NULL ORDER BY tx_id
"""
_ACCOUNTS = """
    WITH rows AS (SELECT from_account_id,to_account_id,from_bank_id,to_bank_id,from_owner_id,to_owner_id
                  FROM analysis.input_ledger WHERE tx_id=ANY(%s) AND valid_to_seq IS NULL),
    parties AS (SELECT from_account_id AS account_id,from_bank_id AS bank_id,from_owner_id AS owner_id FROM rows
                UNION SELECT to_account_id,to_bank_id,to_owner_id FROM rows)
    SELECT p.account_id,p.bank_id,p.owner_id::text,o.entity_type,b.country
    FROM parties p
    LEFT JOIN core.owners o ON o.service_owner_id=p.owner_id
    LEFT JOIN core.banks b ON b.bank_id=p.bank_id
    ORDER BY p.account_id
"""


def _request(document):
    """Validated (job_id, run_id, [(alert_id, core tx_ids)], every tx_id to send)."""
    try:
        job, run = document['jobId'], str(uuid.UUID(document['runId']))
        alerts = [(item['alertId'], sorted(set(item['txIds']))) for item in document['alerts']]
        context = set(document.get('contextTxIds', ()))
    except (KeyError, TypeError, ValueError, AttributeError) as error:
        raise ProtocolError('Invalid Alert type rejudge request') from error
    ids = [job, *(key for key, _ in alerts), *(tx for _, core in alerts for tx in core), *context]
    if (not alerts or any(type(value) is not int or value <= 0 for value in ids)
            or len({key for key, _ in alerts}) != len(alerts) or any(not core for _, core in alerts)):
        raise ProtocolError('Invalid Alert type rejudge request')
    return job, run, sorted(alerts), sorted(context.union(*(core for _, core in alerts)))


def _write(connection, query, ids, schema, path):
    rows = connection.execute(query, (ids,)).fetchall()
    pq.write_table(pa.Table.from_pylist([dict(zip(schema.names, row)) for row in rows], schema=schema), path)
    return rows


def prepare(connection, document, folder):
    """Write the request files into folder; returns (job, run, Alert count, file names)."""
    job, run, alerts, ids = _request(document)
    count = alert_targets.write_input(iter(alerts), folder)
    with connection.transaction():
        sent = {row[0] for row in _write(connection, _TRANSACTIONS, ids, TRANSACTIONS,
                                         folder / 'transactions.parquet')}
        _write(connection, _ACCOUNTS, ids, ACCOUNTS, folder / 'accounts.parquet')
    if not {tx for _, core in alerts for tx in core} <= sent:
        raise ProtocolError('An Alert transaction is not in the analysis ledger')
    return job, run, count, [*alert_targets.FILES, 'transactions', 'accounts']


def _submit(settings, s3, request, folder, names, count, *, transport=None):
    store = S3Store(s3, settings.bucket, settings.prefix)
    manifest = publish(store, request, folder, [{'name': name, 'relative_path': f'{name}.parquet'} for name in names],
                       count)

    def signed(method, key):
        return s3.generate_presigned_url(method, Params={'Bucket': settings.bucket, 'Key': store.object_key(key)},
                                         ExpiresIn=6 * 3600)
    body = dict(request.identity(), **request.versions(),
                manifest_sha256=hashlib.sha256(encode(manifest)).hexdigest(),
                manifest_url=signed('get_object', request.manifest),
                input_url=signed('get_object', request.inputs + 'targets.parquet'),
                input_urls={name: signed('get_object', request.inputs + f'{name}.parquet') for name in names},
                result_urls={name: signed('put_object', request.output + name)
                             for name in ('scores.parquet', 'result.json')})
    endpoint = settings.api_url.rstrip('/') + (f'/api/v1/inference-requests/{request.request_id}'
                                               f'/rounds/{request.execution_round}')
    with settings.client(transport=transport) as client:
        response = client.put(endpoint, headers={'Authorization': 'Bearer ' + settings.token}, json=body)
        response.raise_for_status()
        receipt = response.json()
        if not isinstance(receipt, dict):
            raise ProtocolError('Invalid inference receipt')
        request.check(receipt, versions=False)
    return endpoint, store


def _wait(settings, request, endpoint, store, count, *, deadline, interval, transport=None):
    from inference.inference_dispatch import normalize
    with settings.client(transport=transport) as client:
        while True:
            response = client.get(endpoint, headers={'Authorization': 'Bearer ' + settings.token})
            response.raise_for_status()
            view = normalize(request, response.json(), store.prefix, count)
            if view['status'] == 'COMPLETED':
                return view['result']['files'][0]
            if view['status'] in ('FAILED', 'STOPPED'):
                raise ProtocolError('Alert type rejudge failed on the inference server: ' + view['error_code'])
            if time.monotonic() >= deadline:
                raise TimeoutError('Alert type rejudge did not finish in time')
            time.sleep(interval)


def rejudge(connection, document, storage_root, settings, s3, *, transport=None, timeout=900, interval=2.0):
    """Judge the requested Alerts again; returns the result document."""
    started = time.monotonic()
    settings.validate()
    model_version, feature_version = registry.default(KIND).versions()
    folder = Path(storage_root).resolve() / 'rejudge' / str(uuid.uuid4())
    folder.mkdir(parents=True)
    job, run, count, names = prepare(connection, document, folder)
    request = Request(job, KIND.lower(), str(uuid.uuid4()), 1, model_version, feature_version, run)
    endpoint, store = _submit(settings, s3, request, folder, names, count, transport=transport)
    entry = _wait(settings, request, endpoint, store, count, deadline=started + timeout, interval=interval,
                  transport=transport)
    from scores.result_collection import _download
    path = folder / 'scores.parquet'
    _download(s3, settings.bucket, entry, path)
    scores = pq.read_table(path)
    keys = pq.read_table(folder / 'targets.parquet').column('alert_key').to_pylist()
    check_scores(scores, keys, 'alert_type')
    columns = scores.column_names[1:]
    types = []
    for row in scores.to_pylist():
        probabilities = {code: row[code] for code in ALERT_TYPES if code in columns}
        if abs(math.fsum(probabilities.values()) - 1) > 1e-9:
            raise ProtocolError('Type probabilities must sum to one')
        types.append(dict(alertId=row['alert_key'], probabilities=probabilities))
    return dict(modelVersion=model_version, requestId=request.request_id,
                elapsedMs=round((time.monotonic() - started) * 1000), types=types)


def main(argv=None):
    """Entry: --request FILE --result FILE. Exit 0 with the result file, 65 invalid input, 77 failed."""
    import argparse
    import os
    import psycopg
    from inference.model_publication import configured
    parser = argparse.ArgumentParser()
    parser.add_argument('--request', required=True)
    parser.add_argument('--result', required=True)
    args = parser.parse_args(argv)
    try:
        document = json.loads(Path(args.request).read_text(encoding='utf-8'))
        settings, s3 = configured()
        with psycopg.connect(os.environ['WORKER_DB_URL'], user=os.environ['WORKER_DB_USER'],
                             password=os.environ['WORKER_DB_PASSWORD'], autocommit=True) as connection:
            result = rejudge(connection, document, os.environ['WORKER_STORAGE_DIR'], settings, s3)
    except ProtocolError:
        return 65
    except Exception:
        return 77
    Path(args.result).write_text(json.dumps(result), encoding='utf-8')
    return 0
