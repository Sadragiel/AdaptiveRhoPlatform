import { scientificRuntimeImagesV2 } from './scientific-runtime-resources-v2.js';

export const correctedScientificPythonImageV2 = 'sha256:bc18c6443d03f410e09de682934b1484be75e82f452747f33297363d255235a3';
/** Pure proposal only: exactly five image fields. No frozen campaign edits,
 * stack submission or execution. Caller must check fresh deployed template/hash
 * and inspect the actual CloudFormation change set before any later execution. */
export function scientificPythonImageUpdateV2(template: unknown, account: string) {
  if (!/^[0-9]{12}$/.test(account)) throw new Error('invalid account');
  const original = JSON.stringify(template), output = JSON.parse(original);
  if (!output || typeof output !== 'object' || Array.isArray(output) || !output.Resources
    || output.Transform) throw new Error('unsupported runtime template');
  const prefix = `${account}.dkr.ecr.us-east-1.amazonaws.com/adaptive-rho-dev-workers@`;
  const changes: string[] = [];
  for (const stage of ['Generation', 'Evaluation', 'Training', 'Selection', 'Reduction']) {
    const id = `ScientificV2${stage}Task`, resource = output.Resources[id];
    const containers = resource?.Properties?.ContainerDefinitions;
    if (resource?.Type !== 'AWS::ECS::TaskDefinition' || !Array.isArray(containers) || containers.length !== 1
      || resource.Properties.Family !== `adaptive-rho-dev-scientific-${stage.toLowerCase()}`
      || containers[0].Name !== 'worker' || containers[0].Image !== prefix + scientificRuntimeImagesV2.python)
      throw new Error('scientific Python definition differs from reviewed baseline');
    containers[0].Image = prefix + correctedScientificPythonImageV2;
    changes.push(id);
  }
  // Reverting ONLY these five fields must reproduce the entire original JSON.
  const reverted = JSON.parse(JSON.stringify(output));
  for (const id of changes) reverted.Resources[id].Properties.ContainerDefinitions[0].Image = prefix + scientificRuntimeImagesV2.python;
  if (JSON.stringify(reverted) !== original) throw new Error('unexpected template modification');
  return { template: output, changedLogicalIds: changes };
}
