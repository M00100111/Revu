import type {GitCommitChanges,GitCommitFilePreview,GitCommitParent} from '../shared/gitCommitPreview';
import {git} from './git';
import {fileChunks,readBlob} from './gitChunks';
import {gitCommitObject} from './gitCommitObject';

async function comparison(root:string,sha:string,parentNumber:number){
  const {shortSha,parents,shortParents}=await gitCommitObject(root,sha);
  // Git omits the parents of shallow boundaries from log output, even though
  // the commit object still names them. Only a genuine root compares to an empty tree.
  if(!parents.length){
    const object=await git(root,['cat-file','commit',sha]);
    const headers=object.subarray(0,object.indexOf('\n\n')).toString('utf8');
    if(/^parent /m.test(headers))throw new Error('The parent commit is unavailable in this repository.');
  }
  if(!Number.isInteger(parentNumber)||parentNumber<1||parentNumber>Math.max(1,parents.length))
    throw new Error('Invalid parent number for this commit.');
  return {sha,shortSha,parents,parentSha:parents[parentNumber-1]??null,
    parentShortSha:shortParents[parentNumber-1]??null,parentNumber};
}

export async function changedEntries(root:string,point:{parentSha:string|null;sha:string},path?:string){
  const revisions=point.parentSha?[point.parentSha,point.sha]:['--root',point.sha];
  const fields=(await git(root,['diff-tree','--no-commit-id','--no-abbrev','--raw','-r','-z','--no-renames',
    '--ignore-submodules=none',...revisions,'--',...(path?[path]:[])])).toString().split('\0');
  const entries=[];
  for(let i=0;i+1<fields.length;i+=2){
    const [oldMode,newMode,oldOid,newOid,status]=fields[i].slice(1).split(' ');
    // With rename detection disabled each raw record has exactly one literal pathname.
    // Type and permission changes share the same M badge as content changes.
    const kind:'A'|'M'|'D'=status==='A'?'A':status==='D'?'D':'M';
    entries.push({path:fields[i+1],kind,before:oldMode==='000000'?null:{mode:oldMode,oid:oldOid},
      after:newMode==='000000'?null:{mode:newMode,oid:newOid}});
  }
  return entries;
}

export async function commitChanges(root:string,sha:string,parentNumber:number):Promise<GitCommitChanges>{
  const point=await comparison(root,sha,parentNumber);
  const [entries,details]=await Promise.all([changedEntries(root,point),point.parents.length?
    git(root,['log','--no-walk=unsorted','--no-show-signature','-z','--format=%H%x00%h%x00%s',...point.parents,'--']):Buffer.alloc(0)]);
  const fields=details.toString().split('\0');
  const bySha=new Map<string,GitCommitParent>();
  for(let i=0;i+2<fields.length;i+=3)bySha.set(fields[i],{sha:fields[i],shortSha:fields[i+1],subject:fields[i+2]});
  const parents=point.parents.map(id=>{
    const parent=bySha.get(id);
    if(!parent)throw new Error('The parent commit is unavailable.');
    return parent;
  });
  return {sha,shortSha:point.shortSha,parents,parentNumber,files:entries.map(({path,kind})=>({path,kind}))};
}

export async function commitFilePreview(root:string,sha:string,parentNumber:number,path:string):Promise<GitCommitFilePreview>{
  if(typeof path!=='string'||!path||path.includes('\0')||path.split('/').some(part=>!part||part==='..'||part==='.'))
    throw new Error('Invalid repository file path.');
  const point=await comparison(root,sha,parentNumber);
  const entry=(await changedEntries(root,point,path)).find(row=>row.path===path);
  if(!entry)throw new Error('The file has no changes in this comparison.');
  return {sha,shortSha:point.shortSha,parentCount:point.parents.length,parentNumber,parentSha:point.parentSha,
    parentShortSha:point.parentShortSha,...await fileSnapshot(root,entry)};
}

export async function fileSnapshot(root:string,entry:Awaited<ReturnType<typeof changedEntries>>[number]){
  const {path}=entry;
  const [before,after]=await Promise.all([readBlob(root,path,entry.before),readBlob(root,path,entry.after)]);
  const deleted=!entry.after;
  const display=deleted?before:after;
  const chunks=before.reason||after.reason?[]:await fileChunks(before.text,after.text,!!entry.before,!!entry.after);
  return {path,deleted,text:display.text,reason:display.reason,chunks,
    diffMessage:before.reason??after.reason??(!chunks.length?'No text changes':undefined)};
}
