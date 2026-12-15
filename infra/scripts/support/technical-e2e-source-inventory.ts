import {adaptiveReleaseSourceInventoryPaths} from './adaptive-release-source-inventory.js';

export function technicalE2eSourceInventoryPaths(root:string){
  const paths=[...new Set([...adaptiveReleaseSourceInventoryPaths(root),
    'infra/lib/adaptive-watchdog-safety-repair.ts',
    'infra/lib/adaptive-watchdog-dispatch-diagnostic.ts',
    'infra/lib/adaptive-watchdog-dispatch-diagnostic-proposal.ts',
    'infra/lib/adaptive-watchdog-command-identity-proposal.ts',
    'infra/lib/scientific-upstream-binding-renewal-v2.ts',
    'infra/lib/scientific-run-cost-v2.ts',
    'infra/lib/technical-e2e-combined-v2.ts',
    'infra/lib/technical-e2e-new-campaign-iam.ts',
    'infra/lib/scientific-campaign-renewal-v2.ts',
    'infra/lib/scientific-active-campaign-rebind-v2.ts',
    'infra/lib/scientific-active-parent-rebind-v2.ts',
    'infra/lib/scientific-active-rebind-review-v2.ts',
    'infra/lib/research-fast-path-timing.ts',
    'infra/lib/research-fast-path-operator-bridge.ts',
    'artifacts/step14b/adaptive-upstream-validator-038c3b2af57a44cfba10b6fb83fd9d03/package/validator-scope.json',
    'scripts/verify-pilot-container.py',
    'containers/Dockerfile.pilot-python',
    'containers/Dockerfile.pilot-execution',
    ...['generation','evaluation','training','selection','execution-0','execution-1','reduction'].map(file=>
      `artifacts/step14b/adaptive-upstream-validator-038c3b2af57a44cfba10b6fb83fd9d03/settings/${file}.json`),
    'infra/scripts/support/technical-e2e-combined-journal.ts',
    'infra/scripts/support/research-fast-path-mutation-log.ts',
    'infra/scripts/support/technical-e2e-combined-authority.ts',
    'infra/scripts/support/technical-e2e-operator-register-adoption.ts',
    'infra/scripts/support/technical-e2e-source-inventory.ts',
    'infra/scripts/prepare-technical-e2e-combined-local.ts',
    'infra/scripts/materialize-technical-e2e-post-watchdog-preflight-local.ts',
    'infra/scripts/prepare-technical-e2e-post-freshness-recovery-local.ts',
    'infra/scripts/prepare-technical-e2e-operator-recovery-local.ts',
    'infra/scripts/reconcile-technical-e2e-post-register-readonly.ts',
    'infra/scripts/prepare-technical-e2e-post-register-recovery-local.ts',
    'infra/scripts/prepare-technical-e2e-pilot-command-repair-local.ts',
    'infra/scripts/prepare-technical-e2e-new-campaign-iam-local.ts',
    'infra/scripts/prepare-adaptive-watchdog-safety-proposal-local.ts',
    'infra/scripts/prepare-adaptive-watchdog-dispatch-diagnostic-local.ts',
    'infra/scripts/prepare-adaptive-watchdog-command-identity-recovery-local.ts',
    'infra/scripts/run-technical-e2e-combined.ts',
    'infra/test/technical-e2e-new-campaign-iam.test.ts',
    'infra/test/scientific-controller-pilot-bundle.test.ts',
    'infra/test/scientific-active-campaign-rebind-v2.test.ts',
    'infra/test/scientific-active-parent-rebind-v2.test.ts',
    'infra/test/scientific-active-rebind-review-v2.test.ts',
    'infra/test/research-fast-path-mutation-log.test.ts',
    'infra/test/research-fast-path-timing.test.ts',
    'infra/test/research-fast-path-operator-bridge.test.ts',
    'infra/test/scientific-stage-runtime-v2.test.ts',
    'infra/test/scientific-runtime-resources-v2.test.ts',
  ])].sort();
  if(!paths.includes('infra/lib/adaptive-watchdog-safety-repair.ts'))throw Error('technical E2E source inventory omits watchdog safety repair');
  if(!paths.includes('infra/scripts/prepare-adaptive-watchdog-safety-proposal-local.ts'))throw Error('technical E2E source inventory omits watchdog safety proposal builder');
  if(!paths.includes('infra/scripts/prepare-technical-e2e-pilot-command-repair-local.ts'))throw Error('technical E2E source inventory omits pilot command repair proposal builder');
  if(!paths.includes('infra/scripts/prepare-technical-e2e-new-campaign-iam-local.ts'))throw Error('technical E2E source inventory omits new campaign IAM proposal builder');
  return paths;
}
