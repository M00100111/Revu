import assert from 'node:assert/strict';
import {mkdtemp,mkdir,readFile,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';
import type {GitIntegrationAction,GitOperationKind} from '../shared/gitIntegration';
import {currentHead,git} from '../server/git';
import {inspectGitOperation,readGitOperation,runGitIntegration} from '../server/gitIntegration';
import {GitPageService} from '../server/gitPage';
import type {GitCommandRecord} from '../shared/gitPage';

const environment={GIT_EDITOR:'true',GIT_SEQUENCE_EDITOR:'true',GIT_MERGE_AUTOEDIT:'no',GIT_TERMINAL_PROMPT:'0',LC_ALL:'C'};
async function fixture(work:(root:string,dir:string)=>Promise<void>){
  const dir=await mkdtemp(join(tmpdir(),'revu-integrate-')),root=join(dir,'work');
  try{
    await mkdir(root);await git(root,['init','-q','-b','main']);
    for(const [key,value] of [['user.name','Test'],['user.email','test@example.invalid'],['commit.gpgSign','false'],['core.autocrlf','false'],['rerere.enabled','false']])
      await git(root,['config',key,value]);
    await change(root,'base');await work(root,dir);
  }finally{await rm(dir,{recursive:true,force:true});}
}

async function change(root:string,value:string,file='sample.txt'){
  await writeFile(join(root,file),value+'\n');
  await git(root,['add','--',file]);
  await git(root,['commit','-qm',value]);
}
function run(root:string,action:GitIntegrationAction){
  return runGitIntegration(root,action,async args=>{
    let failed=false,output='';
    try{output=(await git(root,args,[0],environment)).toString();}
    catch(error){failed=true;output=String(error);}
    const unmerged=await git(root,['ls-files','-u','-z']);
    return {status:unmerged.length?'Conflict':failed?'Failed':'Succeeded',output};
  });
}
async function control(root:string,type:'abort'|'continue',kind:GitOperationKind){
  const operation=await readGitOperation(root);
  assert.equal(operation?.kind,kind);
  return run(root,{type,kind,operationId:operation!.id});
}

test('Merge execution reports readable file names and records a preflight failure if the selected branch disappears',()=>fixture(async(root,dir)=>{
  const events:GitCommandRecord[]=[];
  const service=new GitPageService(join(dir,'history.json'),record=>events.push({...record}));
  await git(root,['switch','-qc','topic']);
  await change(root,'file','文件.txt');
  await git(root,['switch','-q','main']);
  const result=await service.integration(root,{type:'merge',mode:'default',target:'topic'},'selected-merge');
  assert.equal(result.view,'History');
  const merge=events.filter(record=>record.executionId==='selected-merge');
  assert.equal(merge[0].status,'Running');
  assert.match(merge.at(-1)!.output,/文件\.txt/);
  await assert.rejects(service.integration(root,{type:'merge',mode:'default',target:'removed'},'removed-merge'),/unavailable/i);
  const skipped=events.filter(record=>record.executionId==='removed-merge');
  assert.deepEqual(skipped.map(record=>record.status),['Failed']);
  assert.match(skipped[0].output,/did not start.*unavailable/);
}));

test('Pull and Merge distinguish fast-forward, divergence and unchanged HEAD; With Commit creates a merge commit',()=>fixture(async(root,dir)=>{
  const remote=join(dir,'remote.git');
  await git(root,['init','-q','--bare',remote]);await git(root,['remote','add','origin',remote]);
  await git(root,['push','-qu','origin','main']);
  assert.equal((await run(root,{type:'pull',mode:'ff'})).view,'keep');
  await git(root,['switch','-qc','remote-work']);await change(root,'fast-forward','remote.txt');
  await git(root,['push','-q','origin','remote-work:main']);await git(root,['switch','-q','main']);
  assert.equal((await run(root,{type:'pull',mode:'ff'})).view,'History');
  await git(root,['switch','-q','remote-work']);await change(root,'remote again','remote.txt');
  await git(root,['push','-q','origin','remote-work:main']);await git(root,['switch','-q','main']);
  await change(root,'local only','local.txt');const before=await currentHead(root);
  await assert.rejects(run(root,{type:'pull',mode:'ff'}),/Branches have diverged. Choose Rebase or Merge/);
  await assert.rejects(run(root,{type:'merge',mode:'ff',target:'remote-work'}),/Branches have diverged. Choose another merge mode/);
  assert.equal(await currentHead(root),before);
  assert.equal((await run(root,{type:'pull',mode:'merge'})).view,'History');
  assert.equal((await run(root,{type:'merge',mode:'default',target:'remote-work'})).view,'keep');
  await git(root,['switch','-qc','new-work']);await change(root,'new work','new.txt');await git(root,['switch','-q','main']);
  const merged=await run(root,{type:'merge',mode:'commit',target:'new-work'});
  assert.equal(merged.view,'History');assert.equal((await git(root,['rev-list','--parents','-1','HEAD'])).toString().trim().split(' ').length,3);
}));

test('merge can abort or commit a resolved tree identical to HEAD with an edited multiline message',()=>fixture(async(root)=>{
  await git(root,['switch','-qc','topic']);await change(root,'incoming');await git(root,['switch','-q','main']);await change(root,'current');
  const original=await currentHead(root);
  const merge=()=>run(root,{type:'merge',mode:'default',target:'topic'});
  assert.deepEqual(await merge(),{view:'Status',head:original,conflict:true,operation:'merge'});
  const state=await readGitOperation(root);
  assert.ok(state?.mergeMessage.includes('topic'));assert.doesNotMatch(state!.mergeMessage,/# Conflicts:/);
  assert.equal((await control(root,'abort','merge')).view,'Status');
  assert.equal((await readFile(join(root,'sample.txt'),'utf8')).trim(),'current');
  await merge();const second=await readGitOperation(root);
  await assert.rejects(run(root,{type:'mergeCommit',message:'Test',operationId:second!.id}),/stage all conflicts/);
  await git(root,['checkout','--ours','--','sample.txt']);await git(root,['add','--','sample.txt']);
  assert.equal((await git(root,['diff','--cached'])).length,0);
  assert.equal((await readGitOperation(root))!.id,second!.id);
  await assert.rejects(run(root,{type:'abort',kind:'merge',operationId:'stale'}),/operation changed/);
  const result=await run(root,{type:'mergeCommit',message:'Reviewed merge\n\nResolved using local content.',operationId:second!.id});
  assert.equal(result.view,'History');assert.equal(result.operation,null);
  assert.match((await git(root,['log','-1','--format=%B'])).toString(),/^Reviewed merge\n\nResolved using local content\./);
}));

test('rebase continues through two conflicts using the original HEAD across detached intermediate commits',()=>fixture(async(root)=>{
  await git(root,['switch','-qc','topic']);await change(root,'topic one');await change(root,'topic two');
  const original=await currentHead(root);
  await git(root,['switch','-q','main']);await change(root,'new main');await git(root,['switch','-q','topic']);
  const first=await run(root,{type:'rebase',target:'main'});
  assert.equal(first.conflict,true);assert.equal(first.operation,'rebase');assert.equal(first.view,'Status');
  assert.equal((await readGitOperation(root))?.initialHead,original);
  await assert.rejects(control(root,'continue','rebase'),/stage all conflicts/);
  await writeFile(join(root,'sample.txt'),'first resolution\n');await git(root,['add','--','sample.txt']);
  const second=await control(root,'continue','rebase');
  assert.equal(second.conflict,true);assert.equal(second.view,'Status');
  assert.notEqual(second.head,first.head);assert.equal((await readGitOperation(root))?.initialHead,original);
  await writeFile(join(root,'sample.txt'),'final resolution\n');await git(root,['add','--','sample.txt']);
  const finished=await control(root,'continue','rebase');assert.equal(finished.view,'History');assert.equal(finished.operation,null);
  assert.equal((await git(root,['branch','--show-current'])).toString().trim(),'topic');
}));

test('native cherry-pick and revert pauses survive refresh and expose matching Continue and Abort',()=>fixture(async(root)=>{
  await git(root,['switch','-qc','topic']);await change(root,'incoming');const incoming=(await currentHead(root))!;
  await git(root,['switch','-q','main']);await change(root,'current');
  await assert.rejects(git(root,['cherry-pick',incoming],[0],environment));
  assert.equal((await inspectGitOperation(root)).operation?.kind,'cherry-pick');
  await writeFile(join(root,'sample.txt'),'resolved\n');await git(root,['add','--','sample.txt']);
  const finished=await control(root,'continue','cherry-pick');
  assert.equal(finished.view,'History');assert.equal(finished.operation,null);
  await assert.rejects(git(root,['revert','--no-edit',incoming],[0],environment));
  assert.equal((await readGitOperation(root))?.kind,'revert');
  assert.equal((await control(root,'abort','revert')).view,'Status');
  assert.equal(await currentHead(root),finished.head);
}));

test('an autostash conflict after a fast-forward is a Conflict in history and opens Status',()=>fixture(async(root,dir)=>{
  await git(root,['switch','-qc','topic']);await change(root,'incoming');await git(root,['switch','-q','main']);
  await git(root,['config','merge.autoStash','true']);
  await writeFile(join(root,'sample.txt'),'local uncommitted edit\n');
  const service=new GitPageService(join(dir,'commands.json'));
  const result=await service.integration(root,{type:'merge',mode:'ff',target:'topic'});
  assert.equal(result.conflict,true);assert.equal(result.view,'Status');
  assert.equal(result.operation,null); // Git has finished the fast-forward.
  assert.equal((await service.commands.list(root))[0]?.status,'Conflict');
  assert.equal(await currentHead(root),(await git(root,['rev-parse','topic'])).toString().trim());
}));

test('Status stages a saved resolution and rejects remaining conflict blocks, including after a UTF-8 BOM',()=>fixture(async(root,dir)=>{
  await git(root,['switch','-qc','topic']);await change(root,'incoming');
  await git(root,['switch','-q','main']);await change(root,'current');
  const service=new GitPageService(join(dir,'commands.json'));
  await service.integration(root,{type:'merge',target:'topic',mode:'default'});
  const path='sample.txt';
  const file=join(root,path);
  await writeFile(file,'\uFEFF'+await readFile(file,'utf8'));
  await assert.rejects(service.statusAction(root,{type:'resolve',path}),/Resolve and save/);
  await assert.rejects(service.statusAction(root,{type:'stageAll'}),/Resolve and save/);
  assert.ok((await git(root,['ls-files','-u','--',path])).length);
  await writeFile(file,'current\nincoming\n');
  await service.statusAction(root,{type:'resolve',path});
  assert.equal((await git(root,['ls-files','-u','--',path])).length,0);
  assert.equal((await git(root,['show',':'+path])).toString(),'current\nincoming\n');
  await assert.rejects(service.statusAction(root,{type:'resolve',path}),/no longer in conflict/);
}));
