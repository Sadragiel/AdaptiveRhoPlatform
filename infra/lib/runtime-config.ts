export interface RuntimeConfig {
  schema_version: '1.0.0'; environment: string; region: string; stack_name: string;
  api_url: string; artifact_bucket: string; control_table: string; distinguished_point_table: string;
  workflow_arn: string; smoke_workflow_arn: string; control_client_role_arn: string;
  queues: Record<string, string>; task_role_arns: Record<string, string>;
}

const taskClasses = ['generation', 'evaluation', 'selection', 'execution', 'reduction'] as const;

export function runtimeConfigFromOutputs(allOutputs: unknown): RuntimeConfig {
  if (!allOutputs || typeof allOutputs !== 'object' || Array.isArray(allOutputs)) throw new Error('outputs must be an object');
  const entries = Object.entries(allOutputs as Record<string, unknown>);
  if (entries.length !== 1) throw new Error('outputs must contain exactly one stack');
  const [stackName, raw] = entries[0];
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('stack outputs must be an object');
  const outputs = raw as Record<string, unknown>;
  const read = (name: string): string => {
    const value = outputs[name];
    if (typeof value !== 'string' || value.length === 0) throw new Error(`missing output ${name}`);
    return value;
  };
  const title = (value: string): string => value.charAt(0).toUpperCase() + value.slice(1);
  return {
    schema_version: '1.0.0', environment: read('EnvironmentName'), region: read('Region'), stack_name: stackName,
    api_url: read('ApiUrl'), artifact_bucket: read('ArtifactBucketName'), control_table: read('ControlTableName'),
    distinguished_point_table: read('DistinguishedPointTableName'), workflow_arn: read('WorkflowArn'),
    smoke_workflow_arn: read('SmokeWorkflowArn'), control_client_role_arn: read('ControlClientRoleArn'),
    queues: Object.fromEntries(taskClasses.map(item => [item, read(`${title(item)}QueueUrl`)])),
    task_role_arns: Object.fromEntries(taskClasses.map(item => [item, read(`${title(item)}TaskRoleArn`)]))
  };
}
