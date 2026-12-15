"""Read-only versioned transport; client and deadline are trusted host inputs.

No SDK import or implicit client construction. Production must supply an S3
client with total_max_attempts=2 and bounded connect/read timeouts. The single
SDK retry is restricted to idempotent, exact version-pinned reads. Cooperative
deadline checks cannot interrupt an in-flight socket read.
By default max_bytes is the exact expected length. With exact_length=False it
is a cap; actual length must still equal the S3 ContentLength and fit that cap.
"""
import re


def versioned_reader(client, *, bucket, expected_owner, check_deadline, exact_length=True):
    if (not isinstance(bucket, str) or not re.fullmatch(r'[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]', bucket)
            or not isinstance(expected_owner, str) or not re.fullmatch(r'[0-9]{12}', expected_owner)
            or not callable(check_deadline) or type(exact_length) is not bool):
        raise ValueError('invalid trusted S3 configuration')

    def read(key, version, max_bytes):
        if (not isinstance(key, str) or not key.startswith('jobs/v2/') or len(key) > 1024
                or not isinstance(version, str) or not re.fullmatch(r'[!-~]{1,1024}', version)
                or version == 'null' or type(max_bytes) is not int or not 0 < max_bytes <= 1_000_000):
            raise ValueError('invalid bounded version read')
        check_deadline()
        response = client.get_object(Bucket=bucket, Key=key, VersionId=version,
                                     ExpectedBucketOwner=expected_owner)
        body = response.get('Body')
        if body is None:
            raise ValueError('missing S3 body')
        try:
            check_deadline()
            if (response.get('VersionId') != version or response.get('DeleteMarker', False) is not False
                    or type(response.get('ContentLength')) is not int
                    or not 0 <= response['ContentLength'] <= max_bytes
                    or (exact_length and response['ContentLength'] != max_bytes)
                    or response.get('ResponseMetadata', {}).get('HTTPStatusCode') != 200):
                raise ValueError('unexpected versioned S3 response')
            chunks = []
            count = 0
            while True:
                check_deadline()
                amount = min(65536, max_bytes - count + 1)
                chunk = body.read(amount)
                check_deadline()
                if type(chunk) is not bytes or len(chunk) > amount:
                    raise ValueError('invalid bounded stream response')
                if not chunk:
                    break
                count += len(chunk)
                if count > max_bytes:
                    raise ValueError('object exceeds byte budget')
                chunks.append(chunk)
            if count != response['ContentLength']:
                raise ValueError('truncated object')
            return b''.join(chunks)
        finally:
            body.close()
    return read
