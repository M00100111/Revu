import assert from 'node:assert/strict';
import {mkdtemp,mkdir,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';
import {git} from '../server/git';
import {pushBranches} from '../server/gitPush';
import {GitPageService} from '../server/gitPage';
import type {GitCommandRecord} from '../shared/gitPage';
import {pushArguments,type GitPushRequest} from '../shared/gitPush';

async function fixture(work:(root:string,remote:string)=>Promise<void>){
  const folder=await mkdtemp(join(tmpdir(),'revu-push-'));
  try{
    const root=join(folder,'local'),remote=join(folder,'remote.git');
    await mkdir(root);
    await git(root,['init','-q','-b','main']);
    await git(root,['init','--bare','-q',remote]);
    await git(root,['config','user.name','Test']);
    await git(root,['config','user.email','test@example.invalid']);
    await git(root,['config','commit.gpgSign','false']);
    await git(root,['remote','add','backup',remote]);
    await git(root,['commit','-q','--allow-empty','-m','Base']);
    await work(root,remote);
  }finally{await rm(folder,{recursive:true,force:true});}
}

function publish(local:string,target=local):GitPushRequest{
  return {local,remote:'backup',target,force:false,setUpstream:true,expectedSha:null};
}
async function oid(root:string,ref:string){
  return (await git(root,['rev-parse','--verify',ref])).toString().trim();
}
function recorder(root:string,commands:string[][]){
  return async(args:string[])=>{commands.push(args);await git(root,args);};
}

test('execution events follow the selected branch and preserve a rejected Push without starting it',()=>fixture(async(root)=>{
  const events:GitCommandRecord[]=[];
  const service=new GitPageService(join(root,'.git','command-history.json'),record=>events.push({...record}));
  const [rejected,ok]=await service.pushBranches(root,[publish('missing'),publish('main')],'selected-push');
  assert.match(rejected.error!,/no longer exists/);
  assert.equal(ok.error,undefined);
  const group=events.filter(record=>record.executionId==='selected-push');
  const skipped=group.filter(record=>record.executionItem==='missing');
  assert.deepEqual(skipped.map(record=>record.status),['Failed']);
  assert.match(skipped[0].output,/did not start.*no longer exists/);
  const actual=group.filter(record=>record.executionItem==='main');
  assert.equal(actual[0].status,'Running');
  assert.equal(actual.at(-1)?.status,'Succeeded');
  assert.match(actual.at(-1)!.output,/objects/i);
  assert.equal(actual.at(-1)!.output.includes('\r'),false);
  assert.notEqual(actual[0].id,skipped[0].id);
  assert.equal((await service.commands.list(root)).filter(record=>record.executionId==='selected-push').length,2);
}));

test('partial Push runs rows in order and publishes only branches, including when either name is also a tag',()=>fixture(async(root,remote)=>{
  await git(root,['branch','second']);
  await git(root,['tag','main']);
  await git(root,['tag','release']);
  await git(root,['push','backup','refs/tags/release:refs/tags/release']);
  const originalTag=await oid(remote,'refs/tags/release');
  await git(root,['commit','-q','--allow-empty','-m','New main']);
  const commands:string[][]=[];
  const first=publish('main','release'),second=publish('second');
  const results=await pushBranches(root,[first,{...publish('missing')},second],recorder(root,commands));
  assert.equal(results[0].error,undefined);
  assert.match(results[1].error!,/no longer exists/);
  assert.equal(results[2].error,undefined);
  assert.deepEqual(commands,[pushArguments(first),pushArguments(second)]);
  assert.equal(await oid(remote,'refs/heads/release'),await oid(root,'refs/heads/main'));
  assert.equal(await oid(remote,'refs/tags/release'),originalTag);
  assert.equal((await git(root,['config','branch.main.merge'])).toString().trim(),'refs/heads/release');
}));

test('force rows share one Fetch, compare the approved SHA, and retry with a new explicit lease',()=>fixture(async(root,remote)=>{
  const base=await oid(root,'HEAD'),commands:string[][]=[];
  await git(root,['branch','other']);
  await git(root,['push','-u','backup','main','other']);
  await git(root,['commit','-q','--allow-empty','-m','Remote advanced']);
  const newer=await oid(root,'HEAD');
  await git(root,['push','backup','main']);
  await git(root,['reset','--soft',base]);
  const first={...publish('main'),force:true,setUpstream:false,expectedSha:base};
  const second={...first,local:'other',target:'other'};
  const run=recorder(root,commands);
  const responses=await pushBranches(root,[first,second],run);
  assert.deepEqual(responses[0].remoteState,{sha:newer,ahead:0,behind:1});
  assert.equal(responses[0].error,`Remote branch changed from ${base.slice(0,7)} to ${newer.slice(0,7)}. Review before retrying.`);
  assert.equal(responses[1].error,undefined);
  assert.deepEqual(commands,[['fetch','backup'],pushArguments(second)]);
  assert.equal(await oid(remote,'refs/heads/main'),newer);
  const retry={...first,expectedSha:newer};
  assert.equal((await pushBranches(root,[retry],run))[0].error,undefined);
  assert.deepEqual(commands.at(-1),['push','--force-with-lease=refs/heads/main:'+newer,'backup','refs/heads/main:refs/heads/main']);
  assert.equal(await oid(remote,'refs/heads/main'),base);
}));

test('force respects deletion with stale tracking refs and rejects a change between Fetch and Push',()=>fixture(async(root,remote)=>{
  const base=await oid(root,'HEAD');
  await git(root,['push','-u','backup','main']);
  await git(root,['commit','-q','--allow-empty','-m','Remote advance']);
  const newer=await oid(root,'HEAD');
  await git(root,['push','backup','main:refs/heads/seed']);
  await git(root,['reset','--soft',base]);
  const first={...publish('main'),force:true,setUpstream:false,expectedSha:base};
  const raced=await pushBranches(root,[first],async args=>{
    if(args[0]==='push')await git(remote,['update-ref','refs/heads/main',newer]);
    await git(root,args);
  });
  assert.equal(raced[0].error,`Remote branch changed from ${base.slice(0,7)} to ${newer.slice(0,7)}. Review before retrying.`);
  assert.equal(await oid(remote,'refs/heads/main'),newer);
  await git(remote,['update-ref','-d','refs/heads/main']);
  const commands:string[][]=[];
  const gone=await pushBranches(root,[first],recorder(root,commands));
  assert.match(gone[0].error!,/no longer exists/);
  assert.equal(gone[0].remoteState?.sha,null);
  assert.deepEqual(commands,[['fetch','backup']]);
  assert.equal(await oid(root,'refs/remotes/backup/main'),base);
}));

test('a failed Fetch blocks only force rows; independent first publications still run',()=>fixture(async(root,remote)=>{
  await git(root,['push','-u','backup','main']);
  await git(root,['branch','feature']);
  const force={...publish('main'),force:true,setUpstream:false,expectedSha:await oid(root,'HEAD')};
  const results=await pushBranches(root,[force,publish('feature')],async args=>{
    if(args[0]==='fetch')throw new Error('Network unavailable');
    await git(root,args);
  });
  assert.equal(results[0].error,'Network unavailable');
  assert.equal(results[1].error,undefined);
  assert.equal(await oid(remote,'refs/heads/feature'),force.expectedSha);
}));

test('publishing a branch with a local upstream preserves it and force requires an approved SHA',()=>fixture(async(root,remote)=>{
  await git(root,['branch','base']);
  await git(root,['branch','--set-upstream-to=base','main']);
  const row={...publish('main','feature/main'),setUpstream:false};
  const commands:string[][]=[];
  const run=recorder(root,commands);
  assert.equal((await pushBranches(root,[row],run))[0].error,undefined);
  assert.deepEqual(commands,[['push','backup','refs/heads/main:refs/heads/feature/main']]);
  assert.equal(await oid(remote,'refs/heads/feature/main'),await oid(root,'HEAD'));
  assert.equal((await git(root,['config','branch.main.remote'])).toString().trim(),'.');
  assert.equal((await git(root,['config','branch.main.merge'])).toString().trim(),'refs/heads/base');
  assert.ok((await pushBranches(root,[{...row,setUpstream:true}],run))[0].error);
  await git(root,['branch','--set-upstream-to=backup/feature/main','main']);
  assert.match((await pushBranches(root,[{...row,force:true}],run))[0].error!,/confirmed remote branch SHA/);
  assert.equal(commands.length,1);
}));
