import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {resolve} from 'node:path';
import {describe,it} from 'node:test';

describe('research fast-path unregistered routing-window renewal',()=>{
  const prepare=readFileSync(resolve(__dirname,'../scripts/prepare-research-fast-path-step5-continuation.ts'),'utf8');
  const routing=readFileSync(resolve(__dirname,'../scripts/run-research-fast-path-step5-continuation-routing.ts'),'utf8');
  const adaptiveBinding=readFileSync(resolve(__dirname,'../scripts/run-research-fast-path-qualified-adaptive-binding.ts'),'utf8');

  it('requires a qualified packet, invocation, proposal and exact old routing digest',()=>{
    assert.match(prepare,/if\(unregisteredRoutingWindowRenewal\)[\s\S]*assert\(qualifiedPacket\);assert\(windowInvocation\);[\s\S]*RESEARCH_FAST_PATH_PARENT_WINDOW_REBIND_PROPOSAL_HASH[\s\S]*RESEARCH_FAST_PATH_APPROVED_ROUTING_OLD_DIGEST/);
  });

  it('renews routing without selecting the funded-campaign operator path',()=>{
    assert.match(prepare,/const routingWindowRenewal=runtimeWindowRenewal\|\|unregisteredRoutingWindowRenewal/);
    assert.match(prepare,/else if\(runtimeWindowRenewal\)[\s\S]*funded-window renewal requires existing/);
  });

  it('pins the one approved existing routing digest in the write runner',()=>{
    assert.match(routing,/RESEARCH-FAST-PATH-WATCHDOG-CONTAINER-IMAGE-REPAIR-AND-CONTINUE-20261120':'sha256:54bf94bfe470a37febb26c977dccb5ed98eb055612730ce11ac401f5b2de6c1e'/);
    assert.match(routing,/RESEARCH-FAST-PATH-WATCHDOG-SCAN-PAGINATION-BOUND-REPAIR-AND-CONTINUE-20261120':'sha256:54bf94bfe470a37febb26c977dccb5ed98eb055612730ce11ac401f5b2de6c1e'/);
    assert.match(routing,/RESEARCH-FAST-PATH-WATCHDOG-CAP-BINDING-REPAIR-AND-CONTINUE-20261120':'sha256:186549678aa0fed126effaaf0be1284ad05c56d5a33625d7a77e66ab30cfaa3e'/);
    assert.match(routing,/RESEARCH-FAST-PATH-WATCHDOG-ORPHAN-CAPACITY-RECOVERY-AND-CONTINUE-20261120':'sha256:a9a33b28ec52e184bd540046e71e22ec26b7f0684745ecbfde71f8df309e1c70'/);
  });

  it('cuts launch over to hosts created by the same image-deployment window',()=>{
    assert.match(adaptiveBinding,/const hosts=\(repairedHostWindowRenewal\|\|watchdogImageDeployment\)\?predictions\(\)\.hosts/);
    assert.match(adaptiveBinding,/if\(watchdogImageDeployment\)[\s\S]*planActiveAdaptiveHosts\(before,target,packet\.adaptive!\.platformImageDigest,packet\.adaptive!\.watchdogImageDigest,true\)/);
  });

  it('accepts only the exact approved pagination-repair packet and predecessor chain',()=>{
    assert.match(adaptiveBinding,/paginationRecovery=recoveryHash==='sha256:8122901478cdcf3128b3dccf9412287a7404208772000d4ef03719e319976ce9'/);
    assert.match(adaptiveBinding,/watchdog-scan-pagination-recovery-20261120-proposal\/proposal\.json/);
    assert.match(adaptiveBinding,/capBindingRecovery=recoveryHash==='sha256:0eab8495839ea256ca27891ab371e159511e89b19e9d99b1230a089376976bb9'/);
    assert.match(adaptiveBinding,/watchdog-cap-binding-recovery-20261120-proposal\/proposal\.json/);
    assert.match(adaptiveBinding,/watchdog-orphan-capacity-recovery-20261120-proposal\/proposal\.json/);
    assert.match(adaptiveBinding,/orphanCapacityRecovery=capBindingRecovery/);
    assert.match(adaptiveBinding,/paginationRecovery[\s\S]*watchdog-pre-registry-subphase-diagnostic-20261120-proposal\/qualified-packet\.json/);
  });
});
