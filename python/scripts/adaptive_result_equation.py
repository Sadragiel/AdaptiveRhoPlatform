"""Bounded stdin/stdout adapter. No files, AWS credentials or network required."""
import base64
import json
import sys
from pathlib import Path

# With python -I, use only the explicitly pinned project package root.
sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from adaptive_rho.adaptive_result_equation import _load, verify_adaptive_equation


def main():
    raw = sys.stdin.buffer.read(24 * 1024 * 1024 + 1)
    if len(raw) > 24 * 1024 * 1024:
        raise ValueError('oversized equation request')
    request = _load(raw)
    if not isinstance(request, dict) or set(request) != {'input', 'result'}:
        raise ValueError('unexpected equation fields')
    parts = []
    for key in ('input', 'result'):
        value = request[key]
        if not isinstance(value, str):
            raise ValueError('base64 required')
        data = base64.b64decode(value, validate=True)
        if base64.b64encode(data).decode() != value:
            raise ValueError('noncanonical base64')
        parts.append(data)
    print(json.dumps(verify_adaptive_equation(*parts), separators=(',', ':')))


if __name__ == '__main__':
    try:
        main()
    except Exception:
        # Do not leak payloads, filesystem paths or untrusted error text.
        print('adaptive equation rejected', file=sys.stderr)
        sys.exit(1)
