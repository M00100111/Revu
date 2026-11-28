import assert from 'node:assert/strict';
import {mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';
import type {GitCommitAction} from '../shared/gitCommitActions';
import {commitActionCommand} from '../shared/gitCommitActions';
import {currentHead,git} from '../server/git';
import {runGitCommitAction} from '../server/gitCommitActions';
import {readGitOperation,runGitIntegration} from '../server/gitIntegration';

const env={GIT_EDITOR:'true',GIT_MERGE_AUTOEDIT:'no',LC_ALL:'C'};
async function fixture(work:(root:string)=>Promise<void>) {
  const root=await mkdtemp(join(tmpdir(),'revu-history-action-'));
  try {
    await git(root,['init','-qb','main']);
    for (const [key,value] of [['user.name','Test'],['user.email','user@example.invalid'],['core.autocrlf','false'],['core.filemode','false'],['commit.gpgSign','false'],['rerere.enabled','false']])
      await git(root,['config',key,value]);
    await writeFile(join(root,'a'),'base\n');await writeFile(join(root,'unrelated'),'original\n');
    await commit(root,'base'); await work(root);
  } finally {await rm(root,{recursive:true,force:true});}
}
async function commit(root:string,message:string) {
  await git(root,['add','.']);await git(root,['commit','-qm',message]);
  return (await currentHead(root))!;
}
const runner=(root:string)=>async(args:string[])=>{
  const unmerged=(await git(root,['ls-files','-u'])).toString();
  try {return {status:'Succeeded' as const,output:(await git(root,args,[0],env)).toString()};}
  catch(error) {
    const after=(await git(root,['ls-files','-u'])).toString();
    return {status:after && after!==unmerged?'Conflict' as const:'Failed' as const,output:String(error)};
  }
};
const execute=(root:string,action:GitCommitAction)=>runGitCommitAction(root,action,runner(root));

test('History creates from an exact SHA; all reset modes route to History including unchanged HEAD',()=>fixture(async root=>{
  const base=(await currentHead(root))!;
  await writeFile(join(root,'a'),'two\n');const tip=await commit(root,'two');
  assert.equal((await execute(root,{type:'checkout',sha:base,name:'feature/one'})).view,'Status');
  for (const mode of ['soft','mixed','hard','keep'] as const)
    assert.equal((await execute(root,{type:'reset',sha:base,mode})).view,'History');
  await execute(root,{type:'reset',sha:tip,mode:'hard'});
  assert.equal(await readFile(join(root,'a'),'utf8'),'two\n');
  await writeFile(join(root,'a'),'local\n');
  await assert.rejects(execute(root,{type:'reset',sha:base,mode:'keep'}));
  assert.equal(await readFile(join(root,'a'),'utf8'),'local\n');
  await assert.rejects(execute(root,{type:'checkout',sha:'HEAD',name:'test'}),/valid commit/);
  await assert.rejects(execute(root,{type:'checkout',sha:base,name:'feature/one'}),/already exists/);
}));

test('mainline actions use exactly the selected parent, keep a clean no-commit revert staged and append source SHA only on request',()=>fixture(async root=>{
  const base=(await currentHead(root))!;
  await git(root,['switch','-qc','feature']);await writeFile(join(root,'theirs'),'feature');await commit(root,'theirs');
  await git(root,['switch','main']);await writeFile(join(root,'ours'),'main');const first=await commit(root,'ours');
  await git(root,['merge','--no-ff','-m','combined','feature']);const merge=(await currentHead(root))!;
  await assert.rejects(execute(root,{type:'revert',autoCommit:false,sha:merge,mainline:3}),/mainline/);
  const reverted=await execute(root,{type:'revert',autoCommit:false,sha:merge,mainline:2});
  assert.equal(reverted.view,'Status');assert.equal(reverted.head,merge);assert.equal(await readGitOperation(root),null);
  assert.equal((await git(root,['diff','--cached','--name-only'])).toString().trim(),'ours');
  await git(root,['reset','--hard','-q',first]);
  const picked=await execute(root,{type:'cherry-pick',autoCommit:true,appendSource:true,sha:merge,mainline:1});
  assert.equal(picked.view,'History');
  assert.match((await git(root,['log','-1','--format=%B'])).toString(),new RegExp('cherry picked from commit '+merge));
  assert.deepEqual(commitActionCommand({type:'cherry-pick',sha:base,autoCommit:false,appendSource:true}),['cherry-pick','-n',base]);
  await git(root,['reset','--hard','-q',first]);
  const merged=await runGitIntegration(root,{type:'merge',mode:'ff',targetKind:'commit',target:merge},runner(root));
  assert.equal(merged.head,merge);
  assert.equal((await runGitIntegration(root,{type:'rebase',targetKind:'commit',target:merge},runner(root))).view,'keep');
}));

for (const type of ['cherry-pick','revert'] as const) {
  test(type+' without auto commit keeps resolved changes staged, can abort without losing preexisting changes, and forgets external quit',()=>fixture(async root=>{
    await git(root,['switch','-qc','topic']);await writeFile(join(root,'a'),'incoming\n');
    await writeFile(join(root,'part-of-change'),'extra\n');
    const incoming=await commit(root,'incoming');
    await git(root,['switch','main']);await writeFile(join(root,'a'),'local\n');
    const original=await commit(root,'local');
    await writeFile(join(root,'unrelated'),'staged\n');await git(root,['add','unrelated']);
    await writeFile(join(root,'unrelated'),'unstaged\n');
    const act:GitCommitAction=type==='cherry-pick'?{type,sha:incoming,autoCommit:false,appendSource:true}:{type,sha:incoming,autoCommit:false};
    await writeFile(join(root,'a'),'unstaged in affected file\n');
    await assert.rejects(execute(root,act));
    assert.equal(await readFile(join(root,'a'),'utf8'),'unstaged in affected file\n');
    assert.equal(await readGitOperation(root),null);
    await writeFile(join(root,'a'),'staged in affected file\n');await git(root,['add','a']);await git(root,['update-index','--chmod=+x','a']);
    const originalIndex=(await git(root,['ls-files','--stage'])).toString();
    const first=await execute(root,act);assert.equal(first.conflict,true);assert.equal(first.operation,type);
    const paused=(await readGitOperation(root))!;
    assert.equal(paused.autoCommit,false);
    await assert.rejects(runGitIntegration(root,{type:'continue',kind:type,operationId:paused.id},runner(root)),/stage all conflicts/);
    const aborted=await runGitIntegration(root,{type:'abort',kind:type,operationId:paused.id},runner(root));
    assert.equal(aborted.view,'Status');assert.equal(await readGitOperation(root),null);
    assert.equal(await readFile(join(root,'a'),'utf8'),'staged in affected file\n');
    assert.equal((await git(root,['show',':unrelated'])).toString(),'staged\n');
    assert.equal(await readFile(join(root,'unrelated'),'utf8'),'unstaged\n');
    assert.equal((await git(root,['ls-files','--stage'])).toString(),originalIndex);
    await execute(root,act);const second=(await readGitOperation(root))!;
    await writeFile(join(root,'a'),'resolved\n');await git(root,['add','a']);
    const continued=await runGitIntegration(root,{type:'continue',kind:type,operationId:second.id},runner(root));
    assert.equal(continued.view,'Status');assert.equal(continued.head,original);assert.equal(continued.operation,null);
    assert.equal((await git(root,['show',':a'])).toString(),'resolved\n');
    await git(root,['reset','--hard',original]);await execute(root,act);await git(root,[type,'--quit']);
    assert.equal(await readGitOperation(root),null);
    await git(root,['reset','--hard',original]);await execute(root,act);await git(root,['reset','--hard',original]);
    assert.equal(await readGitOperation(root),null);
  }));
}

test('aborting a no-commit conflict restores unstaged applied files, including additions and deletions',()=>fixture(async root=>{
  await writeFile(join(root,'b'),'base b\n');await writeFile(join(root,'removed'),'original disk\n');
  await commit(root,'three files');
  await git(root,['switch','-qc','topic']);await writeFile(join(root,'a'),'incoming\n');
  await writeFile(join(root,'b'),'incoming b\n');await writeFile(join(root,'added'),'new\n');await git(root,['rm','removed']);
  const incoming=await commit(root,'incoming');await git(root,['switch','main']);
  await writeFile(join(root,'a'),'local conflict\n');await commit(root,'local');
  await writeFile(join(root,'unrelated'),'unsaved on disk\n');
  const result=await execute(root,{type:'cherry-pick',sha:incoming,autoCommit:false,appendSource:false});
  assert.equal(result.conflict,true);
  await git(root,['reset','--','b','added','removed']);
  assert.equal(await readFile(join(root,'b'),'utf8'),'incoming b\n');
  const paused=(await readGitOperation(root))!;
  await runGitIntegration(root,{type:'abort',kind:'cherry-pick',operationId:paused.id},runner(root));
  assert.equal(await readFile(join(root,'b'),'utf8'),'base b\n');
  assert.equal(await readFile(join(root,'removed'),'utf8'),'original disk\n');
  await assert.rejects(readFile(join(root,'added')),{code:'ENOENT'});
  assert.equal(await readFile(join(root,'unrelated'),'utf8'),'unsaved on disk\n');
  assert.equal((await git(root,['status','--porcelain'])).toString().trimEnd(),' M unrelated');
}));
