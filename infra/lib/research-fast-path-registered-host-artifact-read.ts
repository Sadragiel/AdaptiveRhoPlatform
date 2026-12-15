import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';

export interface RegisteredHostZipReceipt {
  bucket:string;
  key:string;
  versionId:string;
  sha256:string;
}

export type RegisteredHostZipReceipts=Record<'controller'|'observer'|'dispatcher',RegisteredHostZipReceipt>;

const hash=(value:unknown)=>'sha256:'+createHash('sha256').update(JSON.stringify(value)).digest('hex');
const sid:Record<keyof RegisteredHostZipReceipts,string>={
  controller:'ReadStep5ControllerZipVersion20261012',
  observer:'ReadStep5ObserverZipVersion20261012',
  dispatcher:'ReadStep5DispatcherZipVersion20261012'};

function exactStatement(kind:keyof RegisteredHostZipReceipts,receipt:RegisteredHostZipReceipt){
  assert.match(receipt.bucket,/^cdk-hnb659fds-assets-[0-9]{12}-us-east-1$/);
  assert.match(receipt.key,new RegExp(`^scientific-v2/${kind==='dispatcher'?'launching-dispatcher':kind}/[a-f0-9]{64}\\.zip$`));
  assert.match(receipt.versionId,/^[A-Za-z0-9._-]+$/);
  assert.match(receipt.sha256,/^sha256:[a-f0-9]{64}$/);
  assert.equal(receipt.key.split('/').at(-1),receipt.sha256.slice(7)+'.zip');
  return{Sid:sid[kind],Effect:'Allow',Action:'s3:GetObjectVersion',
    Resource:`arn:aws:s3:::${receipt.bucket}/${receipt.key}`,
    Condition:{StringEquals:{'s3:VersionId':receipt.versionId}}};
}

export function planRegisteredHostArtifactReadPolicy(current:any,receipts:RegisteredHostZipReceipts){
  assert.equal(current.Version,'2012-10-17');assert(Array.isArray(current.Statement));
  for(const kind of Object.keys(sid) as (keyof RegisteredHostZipReceipts)[]){
    assert(!current.Statement.some((statement:any)=>statement.Sid===sid[kind]),`statement already exists: ${sid[kind]}`);
    const expected=exactStatement(kind,receipts[kind]);
    assert(!current.Statement.some((statement:any)=>JSON.stringify(statement)===JSON.stringify(expected)),
      `exact ${kind} permission already exists`);
  }
  const next=structuredClone(current);
  for(const kind of ['controller','observer','dispatcher'] as const)next.Statement.push(exactStatement(kind,receipts[kind]));
  assert.equal(next.Statement.length,current.Statement.length+3);
  assert(JSON.stringify(next).length<=6144,'managed policy exceeds 6144 non-whitespace characters');
  return{before:structuredClone(current),after:next,beforeHash:hash(current),afterHash:hash(next),
    addedSids:['ReadStep5ControllerZipVersion20261012','ReadStep5ObserverZipVersion20261012',
      'ReadStep5DispatcherZipVersion20261012'],compactLength:JSON.stringify(next).length};
}

export function assertRegisteredHostArtifactReadPolicy(document:any,receipts:RegisteredHostZipReceipts){
  assert.equal(document.Version,'2012-10-17');assert(Array.isArray(document.Statement));
  for(const kind of ['controller','observer','dispatcher'] as const){
    const expected=exactStatement(kind,receipts[kind]);
    const matches=document.Statement.filter((statement:any)=>statement.Sid===sid[kind]);
    assert.deepEqual(matches,[expected],`missing or changed exact ${kind} ZIP permission`);
  }
}

/** Replace only the three exact version-pinned ZIP grants already owned by
 * this policy.  This keeps the managed policy within its size limit and
 * cannot add a new action, resource family, statement, or attachment. */
export function renewRegisteredHostArtifactReadPolicy(current:any,receipts:RegisteredHostZipReceipts){
  assert.equal(current.Version,'2012-10-17');assert(Array.isArray(current.Statement));
  const next=structuredClone(current);
  for(const kind of ['controller','observer','dispatcher'] as const){
    const indexes=next.Statement.map((statement:any,index:number)=>statement?.Sid===sid[kind]?index:-1)
      .filter((index:number)=>index>=0);
    assert.equal(indexes.length,1,`expected one existing ${kind} ZIP statement`);
    const previous=next.Statement[indexes[0]];
    assert.equal(previous.Effect,'Allow');assert.equal(previous.Action,'s3:GetObjectVersion');
    assert.match(previous.Resource,new RegExp(`^arn:aws:s3:::cdk-hnb659fds-assets-[0-9]{12}-us-east-1/scientific-v2/${kind==='dispatcher'?'launching-dispatcher':kind}/[a-f0-9]{64}\\.zip$`));
    assert.deepEqual(Object.keys(previous.Condition??{}),['StringEquals']);
    assert.match(previous.Condition.StringEquals?.['s3:VersionId']??'',/^[A-Za-z0-9._-]+$/);
    next.Statement[indexes[0]]=exactStatement(kind,receipts[kind]);
  }
  assert.equal(next.Statement.length,current.Statement.length);
  assert(JSON.stringify(next).length<=6144,'managed policy exceeds 6144 non-whitespace characters');
  return{before:structuredClone(current),after:next,beforeHash:hash(current),afterHash:hash(next),
    replacedSids:[sid.controller,sid.observer,sid.dispatcher],compactLength:JSON.stringify(next).length};
}
