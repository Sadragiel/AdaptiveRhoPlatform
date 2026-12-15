export interface MonitorView {
  status: string; starts: number; active: number; unattached: number;
  tasks: { arn: string; partition: number; status: string; exitCode?: number }[];
  injectedTask?: string;
}
/** Lifecycle classification only. 'recovered-candidate' still needs artifact proof. */
export function interruptionOutcome(v: MonitorView) {
  if (v.starts > 3 || v.active > 2) throw new Error('Envelope exceeded');
  if (v.status === 'RUNNING' || v.active !== 0 || v.unattached !== 0
    || v.tasks.length !== v.starts || v.tasks.some(t => t.status !== 'STOPPED')) return 'pending';
  if (v.status !== 'SUCCEEDED') return 'failed';
  const interrupted = v.tasks.find(t => t.arn === v.injectedTask);
  const completed = v.tasks.filter(t => t.exitCode === 0);
  if (v.starts === 3 && interrupted && interrupted.exitCode !== undefined && interrupted.exitCode !== 0
    && completed.some(t => t.partition === 0) && completed.some(t => t.partition === 1)) return 'recovered-candidate';
  return 'inconclusive';
}
