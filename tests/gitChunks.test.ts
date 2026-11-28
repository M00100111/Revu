import assert from 'node:assert/strict';
import {mkdir, mkdtemp, readFile, realpath, rm, unlink, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';
import {diff,git} from '../server/git';
import {stageChunk,stagedPreview,unstageChunk} from '../server/gitChunks';
import {Workspace, type Registered} from '../server/workspace';
import type {GitStageChunkRequest} from '../shared/gitStatus';

async function fixture(run:(root:string,ws:Workspace,project:Registered)=>Promise<void>){
  const root=await realpath(await mkdtemp(join(tmpdir(),'revu-chunks-')));
  const ws=new Workspace();
  try{
    await git(root,['init','-q']);
    await git(root,['config','core.autocrlf','false']);
    await mkdir(join(root,'src'));
    await run(root,ws,ws.get((await ws.add(join(root,'src'))).id));
  }finally{ws.dispose();await rm(root,{recursive:true,force:true});}
}

async function request(ws:Workspace,p:Registered,path:string):Promise<GitStageChunkRequest[]>{
  const [base,disk]=await Promise.all([ws.indexBaseline(p,path),ws.read(p,path)]);
  const chunks=await diff(base.text,disk.text);
  if(base.exists!==disk.exists){
    const kind=disk.exists?'add':'delete';
    return [{indexHash:base.hash,diskHash:disk.hash,chunk:{id:'editor-id',kind,fileChange:kind,line:1,
      oldStart:0,oldEnd:base.text.length,start:0,end:disk.text.length,oldText:base.text,newText:disk.text}}];
  }
  return chunks.map(chunk=>({indexHash:base.hash,diskHash:disk.hash,chunk:{...chunk,id:'accepted-record-id'}}));
}

async function commit(root:string){
  await git(root,['-c','user.name=Fixture','-c','user.email=fixture@example.invalid','-c','commit.gpgSign=false','commit','-qm','Initial']);
}

test('stage and unstage only the chosen complete chunk; keep prior staged edits, other entries, modes and disk',()=>fixture(async(root,ws,p)=>{
  const file='sample [1].txt', path='src/'+file;
  const disk=join(root,path);
  const original='top\none\ntwo\nthree\nfour\nfive\nlast';
  await writeFile(disk,original);
  await git(root,['add','--',path]); await commit(root);
  const previouslyStaged=original.replace('one','ONE');
  await writeFile(disk,previouslyStaged);
  await writeFile(join(root,'other'),'unrelated');
  await git(root,['add','.']);
  await git(root,['update-index','--chmod=+x','--',path]);
  const working=previouslyStaged.replace('three\n','three\nadded\n').replace('last','');
  await writeFile(disk,working);
  const options=await request(ws,p,file);
  assert.equal(options.length,2);
  await stageChunk(ws,p,root,file,options[0]);
  const expected=previouslyStaged.replace('three\n','three\nadded\n');
  assert.equal((await git(root,['show',':'+path])).toString(),expected);
  assert.match((await git(root,['ls-files','--stage','--',path])).toString(),/^100755/);
  assert.equal((await git(root,['show',':other'])).toString(),'unrelated');
  const preview=await stagedPreview(root,path);
  assert.equal(preview.chunks.length,2);
  const first=preview.chunks.find(chunk=>chunk.newText==='ONE\n')!;
  await unstageChunk(root,path,preview.version,first);
  assert.equal((await git(root,['show',':'+path])).toString(),expected.replace('ONE','one'));
  assert.equal(await readFile(disk,'utf8'),working);
  await assert.rejects(unstageChunk(root,path,preview.version,first),/changed/i);
}));

test('unborn empty file and fully deleted file preserve existence independently of text',()=>fixture(async(root,ws,p)=>{
  const file='empty.txt',path='src/'+file, disk=join(root,path);
  await writeFile(disk,'');
  const add=(await request(ws,p,file))[0];
  await stageChunk(ws,p,root,file,add);
  let preview=await stagedPreview(root,path);
  assert.equal(preview.chunks[0].fileChange,'add');
  await unstageChunk(root,path,preview.version,preview.chunks[0]);
  assert.equal((await git(root,['ls-files','--',path])).length,0);
  assert.equal(await readFile(disk,'utf8'),'');
  await stageChunk(ws,p,root,file,add); await commit(root);
  await unlink(disk);
  await stageChunk(ws,p,root,file,(await request(ws,p,file))[0]);
  preview=await stagedPreview(root,path);
  assert.equal(preview.deleted,true);
  assert.equal(preview.chunks[0].fileChange,'delete');
  await writeFile(disk,'new worktree version');
  await unstageChunk(root,path,preview.version,preview.chunks[0]);
  assert.equal((await git(root,['diff','--cached'])).length,0);
  assert.equal(await readFile(disk,'utf8'),'new worktree version');
}));

test('CRLF working chunks map to canonical UTF-8 index lines, retaining BOM and final-newline differences',()=>fixture(async(root,ws,p)=>{
  await writeFile(join(root,'.gitattributes'),'*.txt text eol=crlf\n');
  const file='notes.txt',path='src/'+file, disk=join(root,path);
  const before='\uFEFFa🐈\r\nbefore\r\ncontext\r\ncontext\r\nlast\r\n';
  await writeFile(disk,before);await git(root,['add','.']);await commit(root);
  const after=before.replace('before','after').slice(0,-2);
  await writeFile(disk,after);
  const options=await request(ws,p,file);
  assert.equal(options.length,2);
  await stageChunk(ws,p,root,file,options[1]);
  assert.equal((await git(root,['show',':'+path])).toString(),before.replaceAll('\r\n','\n').slice(0,-1));
  await stageChunk(ws,p,root,file,(await request(ws,p,file))[0]);
  const preview=await stagedPreview(root,path);
  assert.equal(preview.chunks.length,2);
  await unstageChunk(root,path,preview.version,preview.chunks[0]);
  assert.equal((await git(root,['show',':'+path])).toString(),before.replaceAll('\r\n','\n').slice(0,-1));
  assert.equal(await readFile(disk,'utf8'),after);
}));

test('reject stale files, stale indices, invented hunks and an external index lock without replacing other work',()=>fixture(async(root,ws,p)=>{
  const file='app.txt',path='src/'+file,disk=join(root,path);
  await writeFile(disk,'one\ntwo\n');await git(root,['add','.']);await commit(root);
  await writeFile(disk,'ONE\ntwo\n');
  const req=(await request(ws,p,file))[0];
  await writeFile(disk,'another\n');
  await assert.rejects(stageChunk(ws,p,root,file,req),/changed/i);
  await writeFile(disk,'ONE\ntwo\n');
  await assert.rejects(stageChunk(ws,p,root,file,{...req,chunk:{...req.chunk,oldStart:5}}),/changed/i);
  const lock=join(root,'.git','index.lock');
  await writeFile(lock,'another process');
  await assert.rejects(stageChunk(ws,p,root,file,req),/locked/i);
  assert.equal(await readFile(lock,'utf8'),'another process');
  await unlink(lock);
  await git(root,['add','.']);
  await assert.rejects(stageChunk(ws,p,root,file,req),/changed/i);
  assert.equal((await git(root,['show',':'+path])).toString(),'ONE\ntwo\n');
}));

test('nonstandard text and file type changes keep a readable staged preview without chunk writes',()=>fixture(async(root)=>{
  const path='src/content.txt',disk=join(root,path);
  await writeFile(disk,Buffer.from([0,1,2]));await git(root,['add','.']);await commit(root);
  await writeFile(disk,'first\nsecond\n');await git(root,['add','--',path]);
  const converted=await stagedPreview(root,path);
  assert.equal(converted.text,'first\nsecond\n');
  assert.equal(converted.reason,undefined);
  assert.deepEqual(converted.chunks,[]);
  await commit(root);
  for(const text of ['first\rsecond\r','first\r\nsecond\n']){
    await writeFile(disk,text);await git(root,['add','--',path]);
    const preview=await stagedPreview(root,path);
    assert.equal(preview.text,text);
    assert.equal(preview.reason,undefined);
    assert.deepEqual(preview.chunks,[]);
  }
  // Construct the staged symlink portably, even without symlink privileges on Windows.
  const link=await git(root,['hash-object','-w','--stdin'],[0],undefined,Buffer.from('target.txt'));
  await git(root,['update-index','--cacheinfo','120000,'+link.toString().trim()+','+path]);
  const preview=await stagedPreview(root,path);
  assert.equal(preview.text,'target.txt');
  assert.ok(preview.patch);
  assert.deepEqual(preview.chunks,[]);
}));

test('chunk stage refuses content-changing Git attributes even for a newly added file',()=>fixture(async(root,ws,p)=>{
  await writeFile(join(root,'.gitattributes'),'*.txt ident\n');
  const disk=join(root,'src','ident.txt');
  const text='$Id: old-content $\n';
  await writeFile(disk,text);
  await assert.rejects(stageChunk(ws,p,root,'ident.txt',(await request(ws,p,'ident.txt'))[0]),/filter/i);
  assert.equal((await git(root,['ls-files','--','src/ident.txt'])).length,0);
  assert.equal(await readFile(disk,'utf8'),text);
}));
