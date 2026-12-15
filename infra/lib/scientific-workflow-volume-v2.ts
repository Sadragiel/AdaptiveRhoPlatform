/** Offline longest-path bounds for acyclic simple state machines. Retry,
 * redrive, Map/Parallel and cycles require a different bound, never a guess.
 * Per-resource maxima can come from different paths: adding them is conservative.
 * One initial execution only; operator must separately prohibit redrives/replays. */
export function acyclicWorkflowVolumeV2(definition:any){
 const states=definition?.States,cache=new Map<string,{stateEntries:number;tasks:Record<string,number>}>();
 if(!states||typeof definition.StartAt!=='string')throw Error('invalid state machine');
 function visit(name:string,path:Set<string>):{stateEntries:number;tasks:Record<string,number>}{
  if(path.has(name))throw Error('cycle requires explicit loop bound');
  const cached=cache.get(name);if(cached)return cached;
  const s=states[name];if(!s||!['Task','Pass','Wait','Choice','Fail','Succeed'].includes(s.Type)||s.Retry!==undefined)throw Error('unsupported state/retry');
  const next=new Set<string>();
  if(s.Next!==undefined)next.add(s.Next);
  for(const c of s.Catch??[])next.add(c.Next);
  for(const c of s.Choices??[])next.add(c.Next);
  if(s.Default!==undefined)next.add(s.Default);
  if(s.Type==='Choice'&&(!s.Choices?.length||s.Default===undefined))throw Error('choice requires explicit branches');
  if(!next.size&&!s.End&&!['Fail','Succeed'].includes(s.Type))throw Error('unterminated state');
  const following=new Set(path);following.add(name);
  const children=[...next].map(n=>visit(n,following)),tasks:Record<string,number>={};
  for(const c of children)for(const [r,n]of Object.entries(c.tasks))tasks[r]=Math.max(tasks[r]??0,n);
  if(s.Type==='Task'){if(typeof s.Resource!=='string')throw Error('unresolved resource');tasks[s.Resource]=(tasks[s.Resource]??0)+1;}
  const result={stateEntries:1+Math.max(0,...children.map(c=>c.stateEntries)),tasks};cache.set(name,result);return result;
 }
 return {scope:'one-execution-no-redrive',...visit(definition.StartAt,new Set())};
}
