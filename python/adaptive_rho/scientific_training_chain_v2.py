"""Training semantic acceptance from authenticated versioned stage-chain inputs."""
from adaptive_rho.scientific_manifest_validator_v2 import load_stage_chain
from adaptive_rho.scientific_training_validator_v2 import verify_training
from adaptive_rho.scientific_validator_request_v2 import _json, _sha


def verify_training_chain(refs, read, settings_bytes, *, campaign, configuration_hash,
                          images, settings_hash, source_hash, check_accepted, check_deadline):
    if type(refs) not in (list, tuple) or len(refs) != 3:
        raise ValueError('training requires generation/evaluation/proposed training chain')
    bundles = load_stage_chain(refs, read, campaign=campaign, configuration_hash=configuration_hash,
        images=images, check_accepted=check_accepted, check_deadline=check_deadline)
    generation = bundles['generation']['files']
    evaluation = bundles['evaluation']['files']
    gm, em = _json(generation['manifest.json']), _json(evaluation['manifest.json'])
    if (gm.get('complete') is not True or em.get('complete') is not True
            or gm.get('experiment_id') != campaign
            or em.get('input_manifest_hash') != _sha(generation['manifest.json'])
            or type(gm.get('entries')) is not list or len(gm['entries']) != 10
            or type(em.get('entries')) is not list or len(em['entries']) != 10):
        raise ValueError('accepted input manifest join mismatch')
    contexts, candidates, labels = [], [], []
    for index, (g, e) in enumerate(zip(gm['entries'], em['entries'])):
        check_deadline()
        if (type(g.get('context_index')) is not int or g['context_index'] != index
                or type(e.get('context_index')) is not int or e['context_index'] != index):
            raise ValueError('accepted input order mismatch')
        for name, files, entry, hash_name in [('context_path', generation, g, 'context_sha256'),
            ('candidate_path', generation, g, 'candidate_sha256'), ('label_path', evaluation, e, 'label_sha256')]:
            if entry.get(name) not in files or _sha(files[entry[name]]) != entry.get(hash_name):
                raise ValueError('inner input manifest hash mismatch')
        context = _json(generation[g['context_path']])
        cs = [_json(line) for line in generation[g['candidate_path']].splitlines() if line.strip()]
        ls = [_json(line) for line in evaluation[e['label_path']].splitlines() if line.strip()]
        if len(cs) != 4 or len(ls) != 4 or any(c.get('context_id') != context.get('context_id') for c in cs+ls):
            raise ValueError('accepted context membership mismatch')
        contexts.append(context); candidates.extend(cs); labels.extend(ls)
    result = verify_training(bundles['training']['files'], settings_bytes, contexts, candidates, labels,
        campaign=campaign, settings_hash=settings_hash, source_hash=source_hash,
        generation_hash=_sha(generation['manifest.json']), evaluation_hash=_sha(evaluation['manifest.json']),
        check_deadline=check_deadline)
    # Computation can outlive the initial read proof. Do not return a verdict if
    # the host's accepted records/campaign revision changed during mathematics.
    check_accepted(refs[:2])
    check_deadline()
    return result
