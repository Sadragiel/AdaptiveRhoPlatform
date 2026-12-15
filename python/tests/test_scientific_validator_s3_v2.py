import io
import pytest
from adaptive_rho.scientific_validator_s3_v2 import versioned_reader


class Client:
    def __init__(self, payload=b'abc', **metadata):
        self.body = io.BytesIO(payload)
        self.calls = []
        self.response = {'Body': self.body, 'VersionId': 'v1', 'ContentLength': 3,
                         'ResponseMetadata': {'HTTPStatusCode': 200}, **metadata}

    def get_object(self, **kwargs):
        self.calls.append(kwargs)
        return self.response


def reader(client, deadline=lambda: None):
    return versioned_reader(client, bucket='test-artifacts', expected_owner='000000000000',
                            check_deadline=deadline)


def test_exact_version_owner_and_close():
    client = Client()
    assert reader(client)('jobs/v2/key', 'v1', 3) == b'abc'
    assert client.calls == [{'Bucket': 'test-artifacts', 'Key': 'jobs/v2/key',
                             'VersionId': 'v1', 'ExpectedBucketOwner': '000000000000'}]
    assert client.body.closed


@pytest.mark.parametrize('metadata', [dict(VersionId='v2'), dict(ContentLength=True),
    dict(ContentLength=4), dict(DeleteMarker=True), dict(ResponseMetadata={'HTTPStatusCode': 206})])
def test_metadata_rejected_and_closed(metadata):
    client = Client(**metadata)
    with pytest.raises(ValueError):
        reader(client)('jobs/v2/key', 'v1', 3)
    assert client.body.closed
    assert len(client.calls) == 1


@pytest.mark.parametrize('payload', [b'ab', b'abcd'])
def test_stream_length_checked(payload):
    client = Client(payload)
    with pytest.raises(ValueError):
        reader(client)('jobs/v2/key', 'v1', 3)
    assert client.body.closed


@pytest.mark.parametrize('key,version,size', [('other/key', 'v1', 3), ('jobs/v2/key', 'null', 3),
    ('jobs/v2/key', 'v1', True), ('jobs/v2/key', 'v1', 1000001)])
def test_invalid_inputs_no_read(key, version, size):
    client = Client()
    with pytest.raises(ValueError):
        reader(client)(key, version, size)
    assert client.calls == []


@pytest.mark.parametrize('fail_at', [1, 2, 3, 4])
def test_deadline_fails_closed(fail_at):
    client = Client()
    count = 0
    def deadline():
        nonlocal count
        count += 1
        if count == fail_at:
            raise TimeoutError('deadline')
    with pytest.raises(TimeoutError):
        reader(client, deadline)('jobs/v2/key', 'v1', 3)
    assert len(client.calls) == (0 if fail_at == 1 else 1)
    if fail_at > 1:
        assert client.body.closed


def test_service_failure_not_retried():
    class Denied:
        calls = 0
        def get_object(self, **kwargs):
            self.calls += 1
            raise PermissionError('denied')
    client = Denied()
    with pytest.raises(PermissionError):
        reader(client)('jobs/v2/key', 'v1', 3)
    assert client.calls == 1
