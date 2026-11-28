import {randomUUID} from 'node:crypto';
import {copyFile, lstat, open, rename, unlink} from 'node:fs/promises';
import {basename, dirname, isAbsolute, join, relative, resolve, sep} from 'node:path';
import {isKnownBinaryCodePath} from '../shared/codeSource';
import type {GitStageChunkRequest, GitStagedPreview} from '../shared/gitStatus';
import type {Chunk} from '../shared/types';
import {replaceExact} from '../shared/review';
import {diff, git} from './git';
import {decode, type Registered, type Workspace} from './workspace';

interface BlobEntry {mode:string; oid:string; flag?:string}
const changed = () => new Error('The file or index changed. Refresh the diff and select the chunk again.');

function validatePath(path:string) {
  if (typeof path !== 'string' || !path || isAbsolute(path) || path.includes('\0') ||
      path.split(process.platform === 'win32' ? /[\\/]/ : '/').some(part => !part || part === '.' || part === '..' || part.toLowerCase() === '.git'))
    throw new Error('Invalid repository file path.');
}

async function indexEntry(root:string,path:string,env?:NodeJS.ProcessEnv):Promise<BlobEntry|null> {
  const listing=await git(root,['ls-files','-v','--stage','-z','--',path],[0],env);
  for (const row of listing.toString().split('\0')) {
    const match=/^(.) (\d+) ([0-9a-f]+) (\d)\t([\s\S]+)$/.exec(row);
    if (!match || match[5]!==path) continue;
    if (match[4]!=='0') throw new Error('Resolve the file conflict before using chunk operations.');
    return {mode:match[2],oid:match[3],flag:match[1]};
  }
  return null;
}

async function headOid(root:string) {
  return (await git(root,['rev-parse','--verify','--quiet','HEAD'],[0,1])).toString().trim();
}

async function headEntry(root:string,head:string,path:string):Promise<BlobEntry|null> {
  if (!head) return null;
  const tree=await git(root,['ls-tree','-z',head,'--',path]);
  const match=/^(\d+) \w+ ([0-9a-f]+)\t([^\0]+)\0$/.exec(tree.toString());
  return match && match[3]===path ? {mode:match[1],oid:match[2]} : null;
}

export async function readBlob(root:string,path:string,entry:BlobEntry|null) {
  if (entry && !['100644','100755','120000'].includes(entry.mode))
    return {text:'',bom:false,readOnly:true,reason:'Unsupported file type.'};
  const bytes=entry ? await git(root,['cat-file','blob',entry.oid]) : Buffer.alloc(0);
  const blob=decode(bytes,{knownBinary:!!entry && isKnownBinaryCodePath(path)});
  // Nonstandard line endings and symlink targets remain readable as immutable
  // blobs. Their contents are not editable line chunks in Revu.
  return {text:blob.text,bom:blob.bom,readOnly:!!blob.reason || entry?.mode==='120000',
    reason:blob.text ? undefined : blob.reason};
}

export async function fileChunks(before:string,after:string,hadFile:boolean,hasFile:boolean):Promise<Chunk[]> {
  if (hadFile===hasFile) return diff(before,after);
  const kind=hasFile?'add':'delete';
  return [{id:'file-'+kind,kind,fileChange:kind,oldStart:0,oldEnd:before.length,start:0,end:after.length,
    oldText:before,newText:after,line:1}];
}

function selectChunk(chunks:Chunk[],requested:Chunk) {
  const match=chunks.find(chunk=>chunk.kind===requested.kind && chunk.fileChange===requested.fileChange &&
    chunk.oldStart===requested.oldStart && chunk.oldEnd===requested.oldEnd && chunk.start===requested.start &&
    chunk.end===requested.end && chunk.oldText===requested.oldText && chunk.newText===requested.newText);
  if (!match) throw changed();
  return match;
}

async function stagedState(root:string,path:string) {
  validatePath(path);
  const [head,index,patch]=await Promise.all([headOid(root),indexEntry(root,path),
    git(root,['diff','--cached','--no-color','--no-ext-diff','--no-textconv','--no-renames','--',path])]);
  const parent=await headEntry(root,head,path);
  const [before,after]=await Promise.all([readBlob(root,path,parent),readBlob(root,path,index)]);
  const deleted=!!parent&&!index;
  const reason=(deleted?before:after).reason;
  const chunks=before.readOnly||after.readOnly||!patch.length?[]:await fileChunks(before.text,after.text,!!parent,!!index);
  const version=[head,index?.mode,index?.oid,index?.flag].join(':');
  return {head,index,parent,before,after,deleted,reason,chunks,version,patch:patch.toString('utf8')};
}

export async function stagedPreview(root:string,path:string):Promise<GitStagedPreview> {
  const state=await stagedState(root,path);
  return {text:state.deleted?state.before.text:state.after.text,patch:state.patch,reason:state.reason,
    chunks:state.chunks,version:state.version,deleted:state.deleted};
}

async function removeTemporary(path:string) {
  try {await unlink(path);}
  catch(error){if((error as NodeJS.ErrnoException).code!=='ENOENT')throw error;}
}

// Native Git and other Revu windows honor index.lock. Work on a copy of the
// entire current index, including unrelated entries and Git-managed extensions.
async function editIndex(root:string,edit:(env:NodeJS.ProcessEnv)=>Promise<()=>Promise<void>>) {
  const index=resolve(root,(await git(root,['rev-parse','--git-path','index'])).toString().replace(/\r?\n$/,''));
  const lockPath=index+'.lock';
  const lock=await open(lockPath,'wx').catch(error=>{
    if((error as NodeJS.ErrnoException).code==='EEXIST')throw new Error('The Git index is locked. Retry when the other operation finishes.');
    throw error;
  });
  const alt=join(dirname(index),'.revu-'+basename(index)+'-'+randomUUID());
  let published=false;
  try {
    await lock.close();
    try {await copyFile(index,alt);}
    catch(error){if((error as NodeJS.ErrnoException).code!=='ENOENT')throw error;}
    const verify=await edit({GIT_INDEX_FILE:alt});
    await copyFile(alt,lockPath);
    await verify();
    await rename(lockPath,index);
    published=true;
  } finally {
    if(!published)await removeTemporary(lockPath);
    await removeTemporary(alt);
  }
}

function editable(entry:BlobEntry|null) {
  if(entry && (entry.flag && entry.flag!=='H' || !['100644','100755'].includes(entry.mode)))
    throw new Error('This index entry does not support chunk operations.');
}

async function writeEntry(root:string,path:string,env:NodeJS.ProcessEnv,entry:BlobEntry|null,previous:BlobEntry|null) {
  if(!entry&&!previous)throw changed();
  const row=(entry ? entry.mode+' '+entry.oid : '0 '+'0'.repeat(previous!.oid.length))+'\t'+path+'\0';
  await git(root,['update-index','-z','--index-info'],[0],env,Buffer.from(row));
}

async function writeText(root:string,text:string,bom:boolean) {
  return (await git(root,['hash-object','-w','--stdin'],[0],undefined,Buffer.from((bom?'\uFEFF':'')+text))).toString().trim();
}

// Revu may display a CRLF checkout of an LF-normalized blob. Map the chunk's
// line boundaries into Git's canonical representation, keeping every other byte.
function canonicalRange(display:string,canonical:string,start:number,end:number) {
  if(display===canonical)return [start,end] as const;
  if(display.replace(/\r\n/g,'\n')!==canonical.replace(/\r\n/g,'\n'))
    throw new Error('A Git filter changes this file’s content. Stage the file from Status.');
  const at=(offset:number)=>{
    if(offset===display.length)return canonical.length;
    const lines=display.slice(0,offset).split('\n').length-1;
    let pos=0;
    for(let i=0;i<lines;i++)pos=canonical.indexOf('\n',pos)+1;
    return pos;
  };
  return [at(start),at(end)] as const;
}

export async function stageChunk(workspace:Workspace,project:Registered,root:string,path:string,request:GitStageChunkRequest) {
  validatePath(path);
  const absolute=resolve(project.root,path);
  const repoPath=relative(root,absolute).split(sep).join('/');
  validatePath(repoPath);
  await workspace.path(project,path,true);
  await editIndex(root,async env=>{
    const [base,disk,index]=await Promise.all([
      workspace.indexBaseline({...project,repo:root},path),workspace.read(project,path),indexEntry(root,repoPath),
    ]);
    editable(index);
    if(base.reason||disk.reason)throw new Error(base.reason??disk.reason);
    if(base.hash!==request.indexHash || disk.hash!==request.diskHash)throw changed();
    const chunk=selectChunk(await fileChunks(base.text,disk.text,base.exists,disk.exists),request.chunk);
    let target:BlobEntry|null=null;
    if(disk.exists) {
      if(!(await lstat(absolute)).isFile())throw new Error('Chunk operations require a regular file.');
      // Git prepares the candidate in a private index, honoring ignore rules,
      // executable bits, attributes and clean filters exactly as file-level Add.
      await git(root,['add','--',repoPath],[0],env);
      const candidate=await indexEntry(root,repoPath,env);
      if(!candidate)throw changed();
      editable(candidate);
      const newBlob=await readBlob(root,repoPath,candidate);
      if(newBlob.readOnly)throw new Error(newBlob.reason??'The stored file does not support chunk operations.');
      const [c,d]=canonicalRange(disk.text,newBlob.text,chunk.start,chunk.end);
      target=candidate;
      if(index) {
        const oldBlob=await readBlob(root,repoPath,index);
        if(oldBlob.readOnly)throw new Error(oldBlob.reason??'The stored file does not support chunk operations.');
        const [a,b]=canonicalRange(base.text,oldBlob.text,chunk.oldStart,chunk.oldEnd);
        const text=oldBlob.text.slice(0,a)+newBlob.text.slice(c,d)+oldBlob.text.slice(b);
        if(text===oldBlob.text)throw new Error('The selected change has no staged representation after Git normalization.');
        target={mode:index.mode,oid:await writeText(root,text,oldBlob.bom)};
      }
    }
    await writeEntry(root,repoPath,env,target,index);
    return async()=>{if((await workspace.read(project,path)).hash!==disk.hash)throw changed();};
  });
}

export async function unstageChunk(root:string,path:string,version:string,requested:Chunk) {
  validatePath(path);
  await editIndex(root,async env=>{
    const state=await stagedState(root,path);
    if(state.version!==version)throw changed();
    if(state.reason)throw new Error(state.reason);
    editable(state.index);editable(state.parent);
    const chunk=selectChunk(state.chunks,requested);
    let target=state.parent;
    if(!chunk.fileChange && state.index) {
      const text=replaceExact(state.after.text,chunk.start,chunk.end,chunk.newText,chunk.oldText);
      target={mode:state.index.mode,oid:await writeText(root,text,state.after.bom)};
    }
    await writeEntry(root,path,env,target,state.index);
    return async()=>{if(await headOid(root)!==state.head)throw changed();};
  });
}
