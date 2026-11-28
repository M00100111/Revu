import assert from 'node:assert/strict';
import {test} from 'node:test';
import {mkdtemp,rm,unlink,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {git} from '../server/git';
import {commitChanges,commitFilePreview} from '../server/gitCommitPreview';
import {commitPreviewLabels} from '../shared/gitCommitPreview';

async function repository(run:(root:string)=>Promise<void>){
  const root=await mkdtemp(join(tmpdir(),'revu-history-preview-'));
  try{
    await git(root,['init','-q','-b','main']);
    await git(root,['config','user.name','History tester']);
    await git(root,['config','user.email','history@example.invalid']);
    await git(root,['config','core.autocrlf','false']);
    await git(root,['config','commit.gpgSign','false']);
    await run(root);
  }finally{await rm(root,{recursive:true,force:true});}
}

async function commit(root:string,message:string){
  await git(root,['add','-A']);
  await git(root,['commit','-q','-m',message]);
  return (await git(root,['rev-parse','HEAD'])).toString().trim();
}

test('root and ordinary comparison use immutable blobs, including empty additions, two chunks, binary changes and deleted files',()=>repository(async root=>{
  const name='notes [x].txt';
  await writeFile(join(root,name),'one\n\nthree\n\nfive\n');
  await writeFile(join(root,'deleted.txt'),'before deletion\n');
  await writeFile(join(root,'empty'),'');
  await writeFile(join(root,'binary'),Buffer.from([0,128]));
  const first=await commit(root,'Create files');
  const initial=await commitChanges(root,first,1);
  assert.deepEqual(initial.parents,[]);
  assert.deepEqual(initial.files.map(row=>row.kind),['A','A','A','A']);
  const empty=await commitFilePreview(root,first,1,'empty');
  assert.equal(empty.text,''); assert.equal(empty.chunks[0].kind,'add');
  assert.equal(commitPreviewLabels(empty).title,'empty · Empty tree → '+initial.shortSha);
  assert.match((await commitFilePreview(root,first,1,'binary')).reason??'',/binary/i);
  await writeFile(join(root,name),'ONE\n\nthree\n\nFIVE\n');
  await unlink(join(root,'deleted.txt'));
  const second=await commit(root,'Change text');
  await writeFile(join(root,name),'current working copy');
  await git(root,['add','--',name]);
  const current=await commitChanges(root,second,1);
  assert.deepEqual(current.parents,[{sha:first,shortSha:initial.shortSha,subject:'Create files'}]);
  assert.deepEqual(current.files,[{kind:'D',path:'deleted.txt'},{kind:'M',path:name}]);
  const modified=await commitFilePreview(root,second,1,name);
  assert.equal(modified.text,'ONE\n\nthree\n\nFIVE\n');
  assert.deepEqual(modified.chunks.map(chunk=>[chunk.kind,chunk.line]),[['modify',1],['modify',5]]);
  const deleted=await commitFilePreview(root,second,1,'deleted.txt');
  assert.equal(deleted.deleted,true);
  assert.equal(deleted.text,'before deletion\n');
  assert.deepEqual(deleted.chunks.map(chunk=>chunk.kind),['delete']);
  assert.equal(commitPreviewLabels(deleted).name,'deleted.txt · '+current.shortSha);
  await assert.rejects(commitChanges(root,first,2),/parent number/);
  await assert.rejects(commitChanges(root,'HEAD',1),/valid commit/);
  await assert.rejects(commitFilePreview(root,second,1,'empty'),/no changes/);
}));

test('merge comparison follows the selected parent in Git order and shows the parent-specific deleted version',()=>repository(async root=>{
  await writeFile(join(root,'base.txt'),'base\n');
  await commit(root,'Root');
  await git(root,['checkout','-qb','feature']);
  await writeFile(join(root,'branch.txt'),'feature\n');
  const feature=await commit(root,'Feature side');
  await git(root,['checkout','-q','main']);
  await writeFile(join(root,'branch.txt'),'main\n');
  const main=await commit(root,'Main side');
  await git(root,['merge','--no-ff','--no-commit','feature'],[1]);
  await git(root,['rm','--','branch.txt']);
  await writeFile(join(root,'merge-only.txt'),'from merge\n');
  const merge=await commit(root,'Merge both sides');
  for(const [index,parent] of [main,feature].entries()){
    const number=index+1;
    const changes=await commitChanges(root,merge,number);
    assert.deepEqual(changes.parents.map(row=>[row.sha,row.subject]),[[main,'Main side'],[feature,'Feature side']]);
    assert.deepEqual(changes.files,[{kind:'D',path:'branch.txt'},{kind:'A',path:'merge-only.txt'}]);
    const snapshot=await commitFilePreview(root,merge,number,'branch.txt');
    assert.equal(snapshot.parentSha,parent);
    assert.equal(snapshot.text,index?'feature\n':'main\n');
    assert.equal(snapshot.chunks[0].oldText,snapshot.text);
    assert.deepEqual(commitPreviewLabels(snapshot),{name:'branch.txt · '+changes.shortSha+' · P'+number,
      title:'branch.txt · '+changes.parents[index].shortSha+' → '+changes.shortSha});
  }
}));

test('a shallow boundary does not present every file as newly added',()=>repository(async root=>{
  await writeFile(join(root,'base.txt'),'base\n');
  await commit(root,'Root');
  await writeFile(join(root,'later.txt'),'later\n');
  const tip=await commit(root,'Second');
  const clone=join(root,'shallow');
  await git(root,['clone','-q','--depth=1',pathToFileURL(root).href,clone]);
  await assert.rejects(commitChanges(clone,tip,1),/parent commit is unavailable/);
  await assert.rejects(commitFilePreview(clone,tip,1,'base.txt'),/parent commit is unavailable/);
}));
