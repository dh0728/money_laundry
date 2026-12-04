"""analysis_entry with the inference server played by the demo model, for Spring pipeline tests.

Both model kinds use demo-random-v1 and every request completes on its first status check. The
worker publishes in one call and checks in the next, so the object store and the received requests
are kept as files under WORKER_STORAGE_DIR/demo_peer.
"""
import io
import json
import os
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

import httpx  # noqa: E402
import pyarrow.parquet as pq  # noqa: E402

from common.worker_transport import Request, descriptor  # noqa: E402
from inference import inference_dispatch, model_publication  # noqa: E402
from models import registry  # noqa: E402
from tests.inference_peer import calculate  # noqa: E402
from tests.test_frozen_input_postgres import MemoryS3  # noqa: E402

PREFIX = 'dev/test/'
registry.DEFAULTS.update(BINARY=registry.DEMO_RANDOM, ALERT_TYPE=registry.DEMO_RANDOM)
settings = model_publication.Settings('https://inference.example', 'x' * 32, 'test', PREFIX, 'ap-northeast-2')
os.environ.update(INFERENCE_API_URL=settings.api_url, INFERENCE_API_TOKEN=settings.token, S3_BUCKET=settings.bucket)
STORE = Path(os.environ['WORKER_STORAGE_DIR']) / 'demo_peer'
STORE.mkdir(parents=True, exist_ok=True)


class DiskS3(MemoryS3):
    """MemoryS3 whose objects outlive the worker process."""
    def put_object(self, **args):
        super().put_object(**args)
        self._file(args['Key']).write_bytes(args['Body'] if isinstance(args['Body'], bytes) else args['Body'].read())

    def get_object(self, **args):
        return {'Body': io.BytesIO(self._file(args['Key']).read_bytes())}

    def read(self, key):
        return self._file(key).read_bytes()

    @staticmethod
    def _file(key):
        path = STORE / 'objects' / key
        path.parent.mkdir(parents=True, exist_ok=True)
        return path


s3 = DiskS3()
model_publication.configured = lambda: (settings, s3)


def remote(request):
    key = request.url.path.split('/')[-3]
    received = STORE / 'requests' / (key + '.json')
    if request.method == 'PUT':
        received.parent.mkdir(parents=True, exist_ok=True)
        received.write_bytes(request.content)
        return httpx.Response(202, json={**json.loads(request.content), 'status': 'QUEUED', 'revision': 1})
    body = json.loads(received.read_bytes())
    logical = Request(body['job_id'], body['model_kind'].lower(), body['request_id'], body['execution_round'],
                      body['model_version'], body['feature_version'], body['run_id'])
    targets = pq.read_table(io.BytesIO(s3.read(PREFIX + logical.inputs + 'targets.parquet')))
    stream = io.BytesIO()
    pq.write_table(calculate(targets, logical.model_kind, model_version=logical.model_version,
                             feature_version=logical.feature_version), stream)
    output = PREFIX + logical.output + 'scores.parquet'
    s3.put_object(Key=output, Body=stream.getvalue())
    result = dict(logical.identity(), **logical.versions(), status='COMPLETED', row_count=targets.num_rows,
                  files=[descriptor('scores', output, stream.getvalue())])
    return httpx.Response(200, json={**logical.identity(), 'status': 'COMPLETED', 'revision': 2, 'result': result})


advance = inference_dispatch.advance
inference_dispatch.advance = lambda *args, **kwargs: advance(
    *args, **{**kwargs, 'transport': httpx.MockTransport(remote)})

from analysis_entry import main  # noqa: E402

raise SystemExit(main())
