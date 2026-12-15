# 0105: locked dependency additions and real RIC Runtime API roundtrip

2026-09-14. Local-only; no AWS operations or publishing.

Pinned eight added runtime wheels by version/SHA256 (PyPI version metadata),
including Linux CPython3.12 native RIC/simplejson wheels. Base digest pins the
existing scientific stack plus inherited dateutil/six. Docker installs additions
with --no-deps --require-hashes --only-binary and pip check (PASS). This is not a
new hash lock for every historical base wheel; base content is pinned by digest.

Image adaptive-rho-validator:locked-runtime-20260914:
manifest sha256:0dbb75193281f727f871f90285e662b925fe424f15956fbf3834dbc4477ac039
config sha256:1fef9707f006b9b57d725184b8c944d173caa67bdad86fab77600279b1647148

Container test uses actual awslambdaric subprocess and localhost Runtime API.
It GETs a real wire event and POSTs the exact compact verdict bytes after real
generation semantics. S3 is an explicit saved-data test double; test-only handler
does not load production credentials/config. Remaining nine tests cover all six
application stages and errors. 10PASS in18.52s, exit0. Network none, read-only,
non-root, dropped caps, no-new-privileges,1CPU/2GiB/256MiB tmpfs. Test terminates
only its own RIC subprocess after response and closes localhost server.

Remaining: frozen approved campaign-scope packaging, production SDK/config
entrypoint test, durable invocation reservation/accounting and uncertainty
reconciliation, then separate cloud publication/deploy/live-validation gates.
No scope file in image; not yet approved for deployment. Step14B IN_PROGRESS.
