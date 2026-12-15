"""Bounded read-only stage-chain materialization for the trusted validator host.

The host supplies accepted predecessor references and approved image identities;
neither may be populated from worker claims. Last reference is the proposed stage.
This authenticates bytes/ancestry, not scientific meaning or durable acceptance.
"""
import copy
import re
from adaptive_rho.scientific_validator_request_v2 import _json, _sha

STAGES = ('generation', 'evaluation', 'training', 'selection', 'execution', 'reduction')
REF_FIELDS = {'stage', 'experiment_id', 'configuration_hash', 'key', 'version_id', 'sha256'}


def _hash(value):
    return type(value) is str and re.fullmatch(r'sha256:[a-f0-9]{64}', value)


def _version(value):
    return type(value) is str and value != 'null' and re.fullmatch(r'[!-~]{1,1024}', value)


def load_stage_chain(refs, read, *, campaign, configuration_hash, images,
                     check_accepted, check_deadline, max_files=64,
                     max_file_bytes=1_000_000, max_total_bytes=16_000_000,
                     required_files=None):
    """read(key, version, byte_cap) must stream with an upper bound, not extract.

check_accepted(tuple_of_predecessor_refs) must verify the exact accepted scope
before and after reads. A controller host verifies live records/revision; the
approved read-only Lambda host verifies authenticated immutable controller scope
(scientific_validator_scope_v2). It does NOT claim live database verification.
Controller must still recheck and fence the eventual commit against its revision.
"""
    check_deadline()
    if (type(campaign) is not str or not re.fullmatch(r'v2-[A-Za-z0-9][A-Za-z0-9._-]{0,123}', campaign)
            or not _hash(configuration_hash) or type(refs) not in (list, tuple) or not 1 <= len(refs) <= 6):
        raise ValueError('invalid trusted chain scope')
    pinned = copy.deepcopy(list(refs))
    image_pins = copy.deepcopy(images)
    stages = STAGES[:len(pinned)]
    if type(image_pins) is not dict or set(image_pins) != set(stages) or any(not _hash(v) for v in image_pins.values()):
        raise ValueError('invalid image scope')
    for stage, ref in zip(stages, pinned):
        prefix = f'jobs/v2/{stage}/{campaign}/{configuration_hash[7:]}'
        if (type(ref) is not dict or set(ref) != REF_FIELDS or ref['stage'] != stage
                or ref['experiment_id'] != campaign or ref['configuration_hash'] != configuration_hash
                or ref['key'] != prefix+'/manifest.json' or not _version(ref['version_id']) or not _hash(ref['sha256'])):
            raise ValueError('invalid stage reference')
    ancestors = pinned[:-1]
    check_accepted(copy.deepcopy(ancestors))
    manifests, total = [], 0
    # Validate all manifests and all declared budgets before reading file bodies.
    for i, ref in enumerate(pinned):
        check_deadline()
        raw = read(ref['key'], ref['version_id'], 262144)
        check_deadline()
        if type(raw) is not bytes or not 0 < len(raw) <= 262144 or _sha(raw) != ref['sha256']:
            raise ValueError('stage manifest integrity mismatch')
        manifest = _json(raw)
        if (type(manifest) is not dict or set(manifest) != {'schema_version', 'stage', 'experiment_id',
                'configuration_hash', 'image_digest', 'dependencies', 'files'} or manifest['schema_version'] != '2.0.0'
                or any(manifest[k] != ref[k] for k in ('stage', 'experiment_id', 'configuration_hash'))
                or manifest['image_digest'] != image_pins[ref['stage']] or manifest['dependencies'] != pinned[:i]
                or type(manifest['files']) is not list or not 1 <= len(manifest['files']) <= max_files):
            raise ValueError('stage manifest provenance mismatch')
        names = set()
        for f in manifest['files']:
            if type(f) is not dict or set(f) != {'path', 'key', 'version_id', 'sha256', 'bytes'}:
                raise ValueError('invalid file fields')
            name = f['path']
            if (type(name) is not str or len(name) > 512 or not re.fullmatch(r'[A-Za-z0-9_.-]+(?:/[A-Za-z0-9_.-]+)*', name)
                    or any(part in ('.', '..') or part.endswith('.') or re.match(r'^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)', part, re.I)
                           for part in name.split('/')) or name.lower() in names or not _hash(f['sha256'])
                    or f['key'] != ref['key'].removesuffix('/manifest.json')+'/objects/'+f['sha256'][7:]
                    or not _version(f['version_id']) or type(f['bytes']) is not int or not 0 <= f['bytes'] <= max_file_bytes):
                raise ValueError('invalid bounded file reference')
            names.add(name.lower()); total += f['bytes']
        if required_files is None:
            required = {'result.json'} if ref['stage'] == 'reduction' else {'manifest.json'}
            if ref['stage'] == 'training': required |= {'accepted-model.onnx', 'dataset-metadata.json', 'v2-training-lineage.json'}
        else:
            if (type(required_files) is not dict or ref['stage'] not in required_files or
                    type(required_files[ref['stage']]) not in (set, frozenset)):
                raise ValueError('invalid trusted required-file scope')
            required=set(required_files[ref['stage']])
        if not required <= {f['path'] for f in manifest['files']} or total > max_total_bytes:
            raise ValueError('stage chain required files/budget mismatch')
        manifests.append(manifest)
    bundles = {}
    for manifest in manifests:
        files = {}
        for f in manifest['files']:
            check_deadline()
            data = read(f['key'], f['version_id'], max(1, f['bytes']))
            check_deadline()
            if type(data) is not bytes or len(data) != f['bytes'] or _sha(data) != f['sha256']:
                raise ValueError('stage file integrity mismatch')
            files[f['path']] = data
        bundles[manifest['stage']] = {'manifest': manifest, 'files': files}
    check_accepted(copy.deepcopy(ancestors))
    check_deadline()
    return bundles
