import {randomUUID} from 'node:crypto';
import {lstat, mkdtemp, readFile, rename, rm, stat, writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import type {GitOperation} from '../shared/gitIntegration';
import {currentHead, git} from './git';
import {isFullObjectId} from './gitCommitObject';

// A one-commit cherry-pick -n has no native sequencer. A revert -n may have
// REVERT_HEAD, but its native --continue would commit the staged resolution.
type Pending = {
  id:string; kind:'revert'|'cherry-pick'; sha:string; head:string|null; indexTree:string;
  diskTree:string; originalMarker:string; marker?:string; paths?:string[];
};
const stateName='revu-no-commit.json';
const gitDir=async(root:string)=>(await git(root,['rev-parse','--absolute-git-dir'])).toString().trimEnd();

async function readMarker(dir:string) {
  try {
    const marker=await stat(join(dir,'MERGE_MSG'),{bigint:true});
    return [marker.ino,marker.birthtimeNs,marker.mtimeNs].join(':');
  } catch(error) {
    if ((error as NodeJS.ErrnoException).code==='ENOENT') return '';
    throw error;
  }
}

async function save(dir:string,state:Pending) {
  const temporary=join(dir,stateName+'.'+randomUUID()+'.tmp');
  try {
    await writeFile(temporary, JSON.stringify(state), {flag:'wx'});
    await rename(temporary,join(dir,stateName));
  } finally { await rm(temporary,{force:true}); }
}

async function changedPaths(root:string,tree:string) {
  return (await git(root,['diff','--cached','--no-renames','--name-only','-z',tree,'--']))
    .toString().split('\0').filter(Boolean);
}

async function isFile(path:string) {
  try {const entry=await lstat(path);return entry.isFile() || entry.isSymbolicLink();}
  catch(error) {
    if (['ENOENT','ENOTDIR'].includes((error as NodeJS.ErrnoException).code ?? '')) return false;
    throw error;
  }
}

async function worktreeSnapshot(root:string,dir:string,indexTree:string,sha:string,parent?:string) {
  // A merge may replace an ignored file or recreate a locally deleted file.
  // Capture the actual disk version independently from the user's staged version.
  const [updates,diskChanges]=await Promise.all([
    git(root,['diff-tree','--no-commit-id','-r','--no-renames','--name-only','-z',...(parent?[parent,sha]:['--root',sha]),'--']),
    git(root,['diff-files','--name-only','-z','--']),
  ]);
  const changed=updates.toString().split('\0').filter(Boolean);
  const untracked:string[]=[];
  for (const batch of batches(changed)) {
    const known=new Set((await git(root,['ls-files','--cached','-z','--',...batch])).toString().split('\0'));
    const candidates=batch.filter(path=>!known.has(path));
    for (let i=0;i<candidates.length;i+=64) {
      const group=candidates.slice(i,i+64);
      const files=await Promise.all(group.map(path=>isFile(join(root,path))));
      untracked.push(...group.filter((_,index)=>files[index]));
    }
  }
  if (!diskChanges.length && !untracked.length) return indexTree;
  const temp=await mkdtemp(join(dir,'revu-index-'));
  const env={GIT_INDEX_FILE:join(temp,'index')};
  try {
    await git(root,['read-tree',indexTree],[0],env);
    const fromInput=['--pathspec-from-file=-','--pathspec-file-nul'];
    if (diskChanges.length) await git(root,['add','-u',...fromInput],[0],env,diskChanges);
    if (untracked.length) await git(root,['add','-f',...fromInput],[0],env,Buffer.from(untracked.join('\0')+'\0'));
    return (await git(root,['write-tree'],[0],env)).toString().trim();
  } finally {await rm(temp,{recursive:true,force:true});}
}

export async function prepareNoCommit(root:string,kind:Pending['kind'],sha:string,head:string|null,parent?:string) {
  const [dir,index]=await Promise.all([gitDir(root),git(root,['write-tree'])]);
  const indexTree=index.toString().trim();
  const diskTree=await worktreeSnapshot(root,dir,indexTree,sha,parent);
  const state:Pending={kind,sha,head,indexTree,diskTree,id:randomUUID(),originalMarker:await readMarker(dir)};
  // Record the previous index before Git mutates it so a restart can recover an interrupted operation.
  await save(dir,state);
  return {dir,state};
}

export async function finishNoCommit(root:string,attempt:Awaited<ReturnType<typeof prepareNoCommit>>,conflict:boolean) {
  const {dir,state}=attempt;
  if (!conflict) {
    await rm(join(dir,stateName),{force:true});
    return;
  }
  state.marker=await readMarker(dir);
  state.paths=await changedPaths(root,state.indexTree);
  await save(dir,state);
}

export async function inspectNoCommit(root:string,dir:string):Promise<GitOperation|null> {
  let data:Pending;
  try {data=JSON.parse(await readFile(join(dir,stateName),'utf8'));}
  catch(error) {
    if ((error as NodeJS.ErrnoException).code==='ENOENT' || error instanceof SyntaxError) return null;
    throw error;
  }
  if (!data || !['cherry-pick','revert'].includes(data.kind) || !isFullObjectId(data.indexTree) || !isFullObjectId(data.diskTree) ||
    !isFullObjectId(data.sha) || !/^[a-f0-9-]{36}$/.test(data.id)) return null;
  const [marker,head]=await Promise.all([readMarker(dir),currentHead(root)]);
  if (!marker || marker===data.originalMarker || (data.marker && marker!==data.marker) || head!==data.head) return null;
  if (data.kind==='revert') {
    const revertHead=(await git(root,['rev-parse','--verify','--quiet','REVERT_HEAD'],[0,1])).toString().trim();
    if (revertHead!==data.sha) return null;
  }
  if (!data.marker) {
    if (data.kind!=='revert' && !(await git(root,['ls-files','-u','-z'])).length) return null;
    data.marker=marker;
    data.paths=await changedPaths(root,data.indexTree);
    await save(dir,data);
  }
  const quit=[data.kind,'--quit'];
  return {kind:data.kind,id:data.id,initialHead:head,autoCommit:false,mergeMessage:'',
    controls:{continue:[quit],abort:[...(await abortPlan(root,dir,data)).map(step=>step.args),quit]}};
}

type RestoreStep={args:string[]; file?:string; paths?:string[]};
function batches(paths:string[]) {
  const result:string[][]=[];
  let batch:string[]=[],size=0;
  for (const path of paths) {
    if (batch.length && size+path.length>16000) {result.push(batch);batch=[];size=0;}
    batch.push(path);size+=path.length+3;
  }
  if (batch.length) result.push(batch);
  return result;
}

async function abortPlan(root:string,dir:string,state:Pending) {
  const paths=state.paths ?? [];
  const steps:RestoreStep[]=[];
  // Git restore accepts paths present in the index or its source tree. A
  // user may have unstaged a cleanly applied file while resolving a conflict.
  async function restore(tree:string,options:string[],file:string) {
    const known=new Set<string>();
    for (const batch of batches(paths)) {
      const entries=await git(root,['ls-files','--cached','--with-tree='+tree,'-z','--',...batch]);
      for (const path of entries.toString().split('\0')) if (path) known.add(path);
    }
    const restorable=paths.filter(path=>known.has(path));
    if (restorable.length) steps.push({args:['--literal-pathspecs','restore','--source='+tree,...options,
      '--pathspec-from-file='+file,'--pathspec-file-nul'],file,paths:restorable});
    return known;
  }
  const prefix=join(dir,'revu-abort-'+state.id);
  const same=state.diskTree===state.indexTree;
  const disk=await restore(state.diskTree,same?['--staged','--worktree']:['--worktree'],prefix+'.worktree');
  const clean:string[]=[];
  for (const path of paths) if (!disk.has(path) && await isFile(join(root,path))) clean.push(path);
  for (const batch of batches(clean)) steps.push({args:['--literal-pathspecs','clean','-fx','--',...batch]});
  if (!same) await restore(state.indexTree,['--staged'],prefix+'.index');
  return steps;
}

type Runner=(args:string[])=>Promise<{status:string;output:string}>;
export async function controlNoCommit(root:string,type:'abort'|'continue',operation:GitOperation,run:Runner) {
  const dir=await gitDir(root);
  const state:Pending=JSON.parse(await readFile(join(dir,stateName),'utf8'));
  if (state.id!==operation.id || !operation.controls) throw new Error('The operation changed. Refresh Status and retry.');
  const steps=type==='abort'?await abortPlan(root,dir,state):[];
  steps.push({args:[state.kind,'--quit']});
  try {
    for (const {args,file,paths} of steps) {
      if (file && paths) await writeFile(file,paths.join('\0')+'\0');
      const result=await run(args);
      if (result.status!=='Succeeded') throw new Error(result.output.trim() || 'Git operation failed.');
    }
    await rm(join(dir,stateName),{force:true});
  } finally {await Promise.all(steps.flatMap(step=>step.file?[rm(step.file,{force:true})]:[]));}
}
