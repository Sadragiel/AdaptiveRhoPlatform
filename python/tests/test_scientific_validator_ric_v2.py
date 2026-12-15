"""Actual RIC subprocess against local Runtime API; no AWS or external network."""
import importlib.util
import os
from pathlib import Path
import subprocess
import sys
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import pytest
from test_scientific_validator_handler_v2 import fixture


@pytest.mark.skipif(importlib.util.find_spec('awslambdaric') is None, reason='container-only RIC dependency')
def test_actual_ric_request_response():
    wire, _, _ = fixture(0)
    responses = []; done = threading.Event(); stop = threading.Event(); gets = []
    class API(BaseHTTPRequestHandler):
        def log_message(self, *args): pass
        def do_GET(self):
            assert self.path == '/2018-06-01/runtime/invocation/next'
            gets.append(self.path)
            if len(gets) > 1:
                stop.wait(35)
                return
            self.send_response(200)
            self.send_header('Content-Type', 'application/json')
            self.send_header('Content-Length', str(len(wire)))
            self.send_header('Lambda-Runtime-Aws-Request-Id', 'local-test')
            self.send_header('Lambda-Runtime-Deadline-Ms', str(int(time.time()*1000)+60000))
            self.send_header('Lambda-Runtime-Invoked-Function-Arn', 'arn:aws:lambda:us-east-1:000000000000:function:test:1')
            self.end_headers(); self.wfile.write(wire)
        def do_POST(self):
            size = int(self.headers['Content-Length'])
            responses.append((self.path, self.rfile.read(size)))
            self.send_response(202); self.send_header('Content-Length', '0'); self.end_headers(); done.set()
    server = ThreadingHTTPServer(('127.0.0.1', 0), API)
    server.daemon_threads = True
    thread = threading.Thread(target=server.serve_forever, daemon=True); thread.start()
    env = {**os.environ, 'AWS_LAMBDA_RUNTIME_API': f'127.0.0.1:{server.server_port}',
           'PYTHONPATH': str(Path(__file__).parent) + os.pathsep + os.environ.get('PYTHONPATH', '')}
    process = subprocess.Popen([sys.executable, '-m', 'awslambdaric', 'validator_ric_fixture.handler'],
        env=env, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    try:
        assert done.wait(30), 'RIC did not return a response within the local test budget'
        assert len(responses) == 1
        path, raw = responses[0]
        assert path == '/2018-06-01/runtime/invocation/local-test/response', raw
        request = json.loads(wire)
        expected = dict(schema_version='2.0.0', request_hash=request['request_hash'],
                        code_hash=request['code_hash'], verdict='accepted')
        assert raw == json.dumps(expected, separators=(',', ':')).encode()
    finally:
        process.terminate()
        try: process.wait(timeout=5)
        except subprocess.TimeoutExpired: process.kill(); process.wait(timeout=5)
        stop.set(); server.shutdown(); server.server_close(); thread.join(timeout=5)
