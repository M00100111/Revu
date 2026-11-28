import assert from 'node:assert/strict';
import {mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';
import {git} from '../server/git';
import {GitPageService} from '../server/gitPage';
import {listStashes,stashDiff,stashFiles} from '../server/gitStash';

async function fixture(work:(root:string,service:GitPageService)=>Promise<void>){
  const root=await mkdtemp(join(tmpdir(),'revu-stash-'));
  try{
    await git(root,['init','-q','-b','main']);
    await git(root,['config','user.name','Test']);
    await git(root,['config','user.email','test@example.invalid']);
    await git(root,['config','commit.gpgSign','false']);
    await git(root,['config','core.autocrlf','false']);
    await writeFile(join(root,'tracked.txt'),'original\n');
    await git(root,['add','.']);
    await git(root,['commit','-qm','Initial']);
    await work(root,new GitPageService(join(root,'.git','revu-test-history.json')));
  }finally{await rm(root,{recursive:true,force:true});}
}

test('stash captures tracked and untracked literal paths, keeps optional messages and previews from immutable objects',()=>fixture(async(root,service)=>{
  const novel='note [1].txt';
  await writeFile(join(root,'tracked.txt'),'changed\n');
  await writeFile(join(root,novel),'a new note\n');
  await service.stashAction(root,{type:'create',message:'',includeUntracked:false});
  assert.equal((await service.commands.list(root))[0].command,'git stash push');
  assert.equal(await readFile(join(root,novel),'utf8'),'a new note\n');
  await service.stashAction(root,{type:'create',message:'a "quoted" note',includeUntracked:true});
  assert.equal((await git(root,['status','--porcelain'])).toString(),'','creating the inclusive stash cleans captured files from disk');
  const [newer,older]=await listStashes(root);
  assert.equal(newer.message,'a "quoted" note');assert.equal(older.index,1);
  assert.deepEqual(await stashFiles(root,newer.sha),[{path:novel,status:'A'}]);
  assert.deepEqual(await stashFiles(root,older.sha),[{path:'tracked.txt',status:'M'}]);
  assert.match(await stashDiff(root,newer.sha,novel),/\+a new note/);
  assert.match(await stashDiff(root,older.sha,'tracked.txt'),/-original\n\+changed/);
  await service.stashAction(root,{type:'apply',index:older.index,sha:older.sha});
  assert.equal(await readFile(join(root,'tracked.txt'),'utf8'),'changed\n');
  assert.equal((await listStashes(root)).length,2);
  await service.stashAction(root,{type:'pop',index:newer.index,sha:newer.sha});
  assert.equal(await readFile(join(root,novel),'utf8'),'a new note\n');
  assert.deepEqual((await listStashes(root)).map(row=>row.sha),[older.sha]);
}));

test('stale stash indices and clear selections are rejected before a destructive command is sent',()=>fixture(async(root,service)=>{
  await writeFile(join(root,'tracked.txt'),'first\n');
  await service.stashAction(root,{type:'create',includeUntracked:false,message:'first'});
  const [first]=await listStashes(root);
  await writeFile(join(root,'tracked.txt'),'second\n');
  await service.stashAction(root,{type:'create',includeUntracked:false,message:'second'});
  for(const type of ['drop','pop','apply'] as const)
    await assert.rejects(service.stashAction(root,{type,index:0,sha:first.sha}),/changed/);
  await assert.rejects(service.stashAction(root,{type:'clear',shas:[first.sha]}),/changed/);
  assert.equal((await service.commands.list(root)).length,2);
  await service.stashAction(root,{type:'drop',index:1,sha:first.sha});
  const entries=await listStashes(root);
  assert.equal(entries.length,1);assert.equal(entries[0].message,'second');
  await service.stashAction(root,{type:'clear',shas:entries.map(row=>row.sha)});
  assert.deepEqual(await listStashes(root),[]);
}));

test('both Pop and Apply keep a conflicting stash and leave the file in the unmerged index',()=>fixture(async(root,service)=>{
  await writeFile(join(root,'tracked.txt'),'from stash\n');
  await service.stashAction(root,{type:'create',includeUntracked:false,message:'conflicting'});
  const [entry]=await listStashes(root);
  await writeFile(join(root,'tracked.txt'),'from branch\n');
  await git(root,['commit','-qam','Diverged']);
  for(const type of ['apply','pop'] as const){
    assert.equal(await service.stashAction(root,{type,index:0,sha:entry.sha}),'Conflict');
    assert.equal((await service.commands.list(root))[0].status,'Conflict');
    assert.deepEqual(await listStashes(root),[entry]);
    assert.ok((await git(root,['ls-files','--unmerged'])).length>0);
    await git(root,['reset','--hard','HEAD']);
  }
}));
