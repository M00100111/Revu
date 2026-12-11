import {concealGitCredentials, type GitCommandSource} from '../shared/gitPage';
import {pushArguments,type GitPushRequest,type GitPushResult} from '../shared/gitPush';
import {git} from './git';
import {repositoryBranches} from './gitBranches';

type Runner=(args:string[],source:GitCommandSource,local?:string)=>Promise<void>;
type RejectedPush=GitPushResult & {error:string};
type AdvertisedHeads=Map<string,string>;
type RemoteCheck={heads:AdvertisedHeads}|{error:string};
const missing='The remote branch no longer exists.';

function reason(error:unknown) {
  return concealGitCredentials(error instanceof Error?error.message:String(error)).trim() || 'Git command failed.';
}

async function advertisedHeads(root:string,remote:string,targets:string[]):Promise<AdvertisedHeads> {
  const refs=targets.map(name=>'refs/heads/'+name);
  const wanted=new Set(refs);
  // Fetch and push URLs can differ. Check the destination used by push. A fetch
  // without --prune can also leave an obsolete remote-tracking ref on disk.
  const urls=(await git(root,['remote','get-url','--push','--all',remote])).toString().trimEnd().split('\n').map(url=>url.trimEnd());
  const destinations=[...new Set(urls)];
  let heads:AdvertisedHeads|undefined;
  for(const destination of destinations){
    const listing=await git(root,['ls-remote','--refs','--heads','--',destination,...refs],[0],{GIT_TERMINAL_PROMPT:'0'});
    const next:AdvertisedHeads=new Map();
    for(const line of listing.toString().trimEnd().split('\n')){
      const [sha,ref]=line.split('\t');
      if(wanted.has(ref))next.set(ref.slice('refs/heads/'.length),sha);
    }
    if(heads && targets.some(target=>heads!.get(target)!==next.get(target)))
      throw new Error('The push URLs for this remote have different branch tips.');
    heads=next;
  }
  return heads??new Map();
}

async function leaseFailure(root:string,row:GitPushRequest,sha:string|null):Promise<RejectedPush> {
  let ahead:number|null=null,behind:number|null=null;
  if(sha){
    // With a separate push URL the advertised object may not be present locally.
    const counts=await git(root,['rev-list','--left-right','--count','refs/heads/'+row.local+'...'+sha,'--']).catch(()=>null);
    if(counts?.length)[ahead,behind]=counts.toString().trim().split(/\s+/).map(Number);
  }
  const error=sha?`Remote branch changed from ${row.expectedSha!.slice(0,7)} to ${sha.slice(0,7)}. Review before retrying.`:missing;
  return {local:row.local,error,remoteState:{sha,ahead,behind}};
}

export async function pushBranches(root:string,rows:GitPushRequest[],run:Runner,
  onRejected?:(row:GitPushRequest, error:string)=>Promise<void>):Promise<GitPushResult[]> {
  if(!Array.isArray(rows)||rows.some(row=>!row||typeof row.local!=='string'||typeof row.remote!=='string'||
    typeof row.target!=='string'||typeof row.force!=='boolean'||typeof row.setUpstream!=='boolean'||
    !(row.expectedSha===null||typeof row.expectedSha==='string'&&/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(row.expectedSha))))
    throw new Error('Invalid Push selection.');
  if(new Set(rows.map(row=>row.local)).size!==rows.length)throw new Error('Each branch can be pushed once per batch.');
  const branches=await repositoryBranches(root);
  const remotes=new Set(branches.remotes.map(remote=>remote.name));
  const invalid=new Map<string,string>();
  const forceTargets=new Map<string,Set<string>>();
  for(const row of rows){
    try{
      const branch=branches.local.find(item=>item.name===row.local);
      if(!branch)throw new Error('The local branch no longer exists.');
      if(!remotes.has(row.remote)||row.remote.startsWith('-'))throw new Error('Select a configured remote.');
      if(!row.target || row.target.includes('\0'))throw new Error('Enter a valid remote branch name.');
      await git(root,['check-ref-format','refs/heads/'+row.target]).catch(()=>{
        throw new Error('Enter a valid remote branch name.');
      });
      const upstream=branch.upstream?.remote==='.'?null:branch.upstream;
      if(row.setUpstream!==!branch.upstream || (upstream&&(upstream.remote!==row.remote||upstream.branch!==row.target)))
        throw new Error('The upstream changed. Reopen Push to review this branch.');
      if(row.force){
        if(!upstream || !row.expectedSha)throw new Error('Force requires a confirmed remote branch SHA.');
        const targets=forceTargets.get(row.remote)??new Set<string>();
        targets.add(row.target);forceTargets.set(row.remote,targets);
      }
    }catch(error){invalid.set(row.local,reason(error));}
  }
  const checks=new Map<string,RemoteCheck>();
  for(const [remote,targets] of forceTargets){
    try{
      await run(['fetch',remote],'auto');
      checks.set(remote,{heads:await advertisedHeads(root,remote,[...targets])});
    }catch(error){checks.set(remote,{error:reason(error)});}
  }
  const results:GitPushResult[]=[];
  for(const row of rows){
    const check=checks.get(row.remote);
    let error=invalid.get(row.local);
    let rejected:RejectedPush|undefined;
    if(!error && row.force){
      if(!check)error='The remote branch could not be verified.';
      else if('error' in check)error=check.error;
      else{
        const sha=check.heads.get(row.target)??null;
        if(!sha || sha!==row.expectedSha)rejected=await leaseFailure(root,row,sha);
      }
    }
    if(error)rejected={local:row.local,error};
    if(rejected){
      await onRejected?.(row,rejected.error);
      results.push(rejected);
      continue;
    }
    try{
      await run(pushArguments(row),'manual',row.local);
      results.push({local:row.local});
    }catch(error){
      // An update after the fetch is still blocked by the explicit lease.
      // Preserve the original push error if the destination cannot be reread.
      if(row.force&&check&&'heads' in check){
        const heads=await advertisedHeads(root,row.remote,[row.target]).catch(()=>undefined);
        const sha=heads?.get(row.target)??null;
        if(heads && sha!==row.expectedSha){
          results.push(await leaseFailure(root,row,sha));
          continue;
        }
      }
      results.push({local:row.local,error:reason(error)});
    }
  }
  return results;
}
