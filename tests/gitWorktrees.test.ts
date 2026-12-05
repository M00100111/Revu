import assert from 'node:assert/strict';
import {mkdir, mkdtemp, readFile, realpath, rename, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join, normalize} from 'node:path';
import {test} from 'node:test';
import {git} from '../server/git';
import {GitPageService} from '../server/gitPage';
import type {GitWorktreeCreateRequest} from '../shared/gitWorktreeCreate';

async function fixture(work:(root:string, linked:string, directory:string, service:GitPageService)=>Promise<void>) {
  const directory = await realpath(await mkdtemp(join(tmpdir(), 'revu-worktrees-')));
  const root = join(directory, 'main tree');
  const linked = join(directory, 'linked tree');
  try {
    await mkdir(root);
    await git(root, ['init', '-q', '-b', 'main']);
    await git(root, ['-c','user.name=Test','-c','user.email=test@example.invalid','-c','commit.gpgSign=false',
      'commit','-qm','Initial','--allow-empty']);
    await git(root, ['worktree','add','-q','-b','topic/linked',linked]);
    await work(root, linked, directory, new GitPageService(join(directory, 'history.json')));
  } finally {
    await rm(directory, {recursive:true, force:true});
  }
}

test('remote worktrees use the local tracking ref at execution, with explicit upstream behavior and no fetch', () =>
  fixture(async (root, _linked, directory, service) => {
    await git(root,['remote','add','team',join(directory,'offline-remote')]);
    await git(root,['config','remote.team.fetch','+refs/heads/*:refs/remotes/custom/*']);
    const ref='refs/remotes/custom/topic/remote';
    await git(root,['update-ref',ref,'HEAD']);
    const detach:GitWorktreeCreateRequest={remote:'team',branch:'topic/remote',mode:'detach',
      destination:join(directory,'review'),newBranch:''};
    assert.equal(await service.validateWorktreeCreate(root,detach),null);
    await git(root,['-c','user.name=Test','-c','user.email=test@example.invalid','-c','commit.gpgSign=false','commit','--allow-empty','-qm','New tip']);
    const tip=(await git(root,['rev-parse','HEAD'])).toString().trim();
    await git(root,['update-ref',ref,tip]);
    const review=await service.createWorktree(root,detach);
    assert.equal((await git(review,['rev-parse','HEAD'])).toString().trim(),tip);
    assert.equal((await git(review,['symbolic-ref','-q','HEAD'],[1])).length,0);

    for(const track of [true,false]){
      const newBranch=track?'topic/remote':'separate-task';
      const request:GitWorktreeCreateRequest={...detach,mode:'checkout',track,newBranch,destination:join(directory,track?'tracked':'independent')};
      const tree=await service.createWorktree(root,request);
      assert.equal((await git(tree,['symbolic-ref','--short','HEAD'])).toString().trim(),newBranch);
      assert.equal((await git(tree,['rev-parse','HEAD'])).toString().trim(),tip);
      assert.equal((await git(tree,['for-each-ref','--format=%(upstream)','refs/heads/'+newBranch])).toString().trim(),track?ref:'');
      assert.match(await service.validateWorktreeCreate(root,request)??'',/already exists/);
    }
    await git(root,['update-ref','-d',ref]);
    await assert.rejects(service.createWorktree(root,{...detach,destination:join(directory,'stale')}),/remote branch is no longer available/);
  }));

test('History worktrees stay at the selected commit after the branch moves and may share the same starting SHA', () =>
  fixture(async (root, _linked, directory, service) => {
    const commit=(await git(root,['rev-parse','HEAD'])).toString().trim();
    const detach:GitWorktreeCreateRequest={commit,mode:'detach',newBranch:'',destination:join(directory,'history-detach')};
    assert.equal(await service.validateWorktreeCreate(root,detach),null);
    await git(root,['-c','user.name=Test','-c','user.email=test@example.invalid','-c','commit.gpgSign=false',
      'commit','--allow-empty','-qm','Move main']);
    const review=await service.createWorktree(root,detach);
    assert.equal((await git(review,['rev-parse','HEAD'])).toString().trim(),commit);
    assert.equal((await git(review,['symbolic-ref','-q','HEAD'],[1])).length,0);

    const newBranch='fix/from-history';
    const checkout:GitWorktreeCreateRequest={...detach,mode:'checkout',newBranch,destination:join(directory,'history-branch')};
    const tree=await service.createWorktree(root,checkout);
    assert.equal((await git(tree,['rev-parse','HEAD'])).toString().trim(),commit);
    assert.equal((await git(tree,['symbolic-ref','--short','HEAD'])).toString().trim(),newBranch);
    assert.equal((await git(tree,['for-each-ref','--format=%(upstream)','refs/heads/'+newBranch])).toString().trim(),'');
    assert.match(await service.validateWorktreeCreate(root,checkout)??'',/already exists/);

    const treeId=(await git(root,['rev-parse','HEAD^{tree}'])).toString().trim();
    for(const invalid of [treeId,'0'.repeat(commit.length),commit.slice(0,7),'main']){
      const request={...detach,commit:invalid,destination:join(directory,'invalid')};
      assert.ok(await service.validateWorktreeCreate(root,request));
      await assert.rejects(service.createWorktree(root,request));
    }
  }));

test('porcelain inventory resolves main and current independently, detached HEAD and locked/offline reasons', () =>
  fixture(async (root, linked, directory, service) => {
    const detached = join(directory, 'detached [1]');
    await git(root, ['worktree','add','-q','--detach',detached]);
    const rows = await service.worktrees(linked);
    const main = rows[0];
    assert.equal(normalize(main.path), root);
    assert.equal(main.main, true);
    assert.equal(main.current, false);
    assert.equal(main.branch, 'main');
    const current = rows.find(row => row.current)!;
    assert.equal(normalize(current.path), linked);
    assert.equal(current.branch, 'topic/linked');
    assert.equal(current.main, false);
    const review = rows.find(row => normalize(row.path) === detached)!;
    assert.equal(review.branch, null);
    assert.equal(review.head, (await git(root, ['rev-parse','HEAD'])).toString().trim());
    assert.equal(review.accessible, true);

    await service.worktreeAction(root, {type:'lock', path:detached, reason:'USB drive offline'});
    await rename(detached, join(directory, 'unmounted'));
    const offline = (await service.worktrees(root)).find(row => row.locked)!;
    assert.equal(normalize(offline.path), detached);
    assert.equal(offline.accessible, false);
    assert.equal(offline.lockReason, 'USB drive offline');
    assert.equal(offline.prunable, false);
    assert.equal((await service.previewWorktreePrune(root)).trim(), '');
    await service.worktreeAction(root, {type:'unlock', path:detached});
    assert.equal((await service.worktrees(root)).find(row => normalize(row.path) === detached)?.locked, false);
  }));

test('move uses an exact unused destination; locked or dirty removal safeguards protect files and preserve the branch', () =>
  fixture(async (root, linked, directory, service) => {
    const occupied = join(directory, 'occupied');
    await mkdir(occupied);
    await assert.rejects(service.worktreeAction(root, {type:'move', path:linked, destination:occupied}));
    await assert.rejects(service.worktreeAction(root, {type:'remove', path:root, force:true}));
    const moved = join(directory, 'moved tree');
    await service.worktreeAction(root, {type:'move', path:linked, destination:moved});
    assert.ok((await service.worktrees(root)).some(row => normalize(row.path) === moved && row.branch === 'topic/linked'));
    const draft = join(moved, 'local draft.txt');
    await writeFile(draft, 'unsaved to git');
    await assert.rejects(service.worktreeAction(root, {type:'remove', path:moved, force:false}));
    await service.worktreeAction(root, {type:'lock', path:moved, reason:''});
    await assert.rejects(service.worktreeAction(root, {type:'remove', path:moved, force:true}));
    await assert.rejects(service.worktreeAction(root, {type:'move', path:moved, destination:linked}));
    assert.equal(await readFile(draft, 'utf8'), 'unsaved to git');
    await service.worktreeAction(root, {type:'unlock', path:moved});
    await service.worktreeAction(root, {type:'remove', path:moved, force:true});
    assert.equal((await service.worktrees(root)).length, 1);
    await assert.rejects(realpath(moved), {code:'ENOENT'});
    assert.equal((await git(root, ['branch','--list','topic/linked'])).toString().trim(), 'topic/linked');
  }));

test('repair accepts the manually moved tree, rejects a different linked tree and verifies its new registration', () =>
  fixture(async (root, linked, directory, service) => {
    const moved = join(directory, 'renamed externally');
    const other = join(directory, 'other tree');
    await git(root, ['worktree','add','-q','--detach',other]);
    await rename(linked, moved);
    const missing = (await service.worktrees(root)).find(row => row.prunable)!;
    assert.equal(normalize(missing.path), linked);
    assert.equal(missing.accessible, false);
    await assert.rejects(service.worktreeAction(root, {type:'repair', path:linked, destination:other}));
    assert.ok((await service.worktrees(root)).some(row => row.prunable && normalize(row.path) === linked));
    await service.worktreeAction(root, {type:'repair', path:linked, destination:moved});
    const repaired = (await service.worktrees(moved)).find(row => row.current)!;
    assert.equal(normalize(repaired.path), moved);
    assert.equal(repaired.branch, 'topic/linked');
    assert.equal(repaired.prunable, false);
    assert.equal(repaired.accessible, true);
  }));

test('prune previews a repository-wide selection and refuses to clear entries added after confirmation', () =>
  fixture(async (root, linked, directory, service) => {
    await rename(linked, join(directory, 'offline one'));
    const original = await service.previewWorktreePrune(root);
    assert.ok(original.trim());
    const other = join(directory, 'another registration');
    await git(root, ['worktree','add','-q','--detach',other]);
    await rename(other, join(directory, 'offline two'));
    await assert.rejects(service.worktreeAction(root, {type:'prune', preview:original}));
    assert.equal((await service.worktrees(root)).filter(row => row.prunable).length, 2);
    const latest = await service.previewWorktreePrune(root);
    await service.worktreeAction(root, {type:'prune', preview:latest});
    assert.equal((await service.worktrees(root)).length, 1);
    assert.equal((await git(root, ['branch','--list','topic/linked'])).toString().trim(), 'topic/linked');
  }));

test('a stale registration cannot remove an unrelated directory which reused the original name', () =>
  fixture(async (root, linked, directory, service) => {
    await rename(linked, join(directory, 'manually moved'));
    await mkdir(linked);
    const unrelated = join(linked, 'unrelated file');
    await writeFile(unrelated, 'keep');
    const entry = (await service.worktrees(root)).find(row => normalize(row.path) === linked)!;
    assert.equal(entry.accessible, false);
    let prepared = false;
    await assert.rejects(service.worktreeAction(root, {type:'remove', path:linked, force:true}, async () => {prepared=true;}));
    assert.equal(prepared, false);
    assert.equal(await readFile(unrelated, 'utf8'), 'keep');
  }));

test('Switch checks out exactly the selected local branch in an existing empty directory', () =>
  fixture(async (root, _linked, directory, service) => {
    const destination = join(directory, 'empty branch folder');
    await mkdir(destination);
    const branch = 'feature/modulo';
    await git(root, ['branch', branch]);
    const request:GitWorktreeCreateRequest = {mode:'switch', branch, destination, newBranch:''};
    assert.equal(await service.validateWorktreeCreate(root, request), null);
    assert.equal(await service.createWorktree(root, request), await realpath(destination));
    assert.equal((await git(destination, ['symbolic-ref','HEAD'])).toString().trim(), 'refs/heads/'+branch);
    assert.equal((await git(root, ['symbolic-ref','--short','HEAD'])).toString().trim(), 'main');
    const occupied = await service.validateWorktreeCreate(root, {...request, destination:join(directory,'other')});
    assert.ok(occupied?.includes(destination));
  }));

test('Checkout derives from the selected local branch even when a tag shares its name and it is checked out elsewhere', () =>
  fixture(async (root, linked, directory, service) => {
    const sourceHead = (await git(linked, ['rev-parse','HEAD'])).toString().trim();
    await git(root, ['-c','user.name=Test','-c','user.email=test@example.invalid','-c','commit.gpgSign=false',
      'commit','-qm','Advance main','--allow-empty']);
    await git(root, ['tag','topic/linked']);
    const request:GitWorktreeCreateRequest = {mode:'checkout', branch:'topic/linked',
      newBranch:'topic/linked-new', destination:join(directory,'nested parent','derived')};
    await mkdir(join(directory,'nested parent'));
    assert.equal(await service.validateWorktreeCreate(root, request), null);
    const path = await service.createWorktree(root, request);
    assert.equal((await git(path, ['symbolic-ref','HEAD'])).toString().trim(), 'refs/heads/'+request.newBranch);
    assert.equal((await git(path, ['rev-parse','HEAD'])).toString().trim(), sourceHead);
    assert.equal((await git(linked, ['symbolic-ref','HEAD'])).toString().trim(), 'refs/heads/topic/linked');
  }));

test('worktree creation rejects stale registrations, occupied destinations and invalid or duplicate branch names', () =>
  fixture(async (root, linked, directory, service) => {
    const request:GitWorktreeCreateRequest = {mode:'switch', branch:'topic/linked',
      newBranch:'', destination:join(directory,'available destination')};
    await rename(linked, join(directory,'moved externally'));
    const stale = await service.validateWorktreeCreate(root, request);
    assert.ok(stale?.includes(linked));
    assert.match(stale ?? '', /prunable/i);
    await assert.rejects(service.createWorktree(root, request));
    await git(root,['branch','unused']);
    assert.ok(await service.validateWorktreeCreate(root,{...request,branch:'unused',destination:linked}));
    await writeFile(request.destination, 'preserve');
    assert.ok(await service.validateWorktreeCreate(root,{...request,branch:'unused'}));
    assert.equal(await readFile(request.destination,'utf8'),'preserve');
    const checkout:GitWorktreeCreateRequest = {...request, mode:'checkout', branch:'main', destination:join(directory,'other')};
    for(const newBranch of ['unused','invalid..ref','topic','unused/sub']){
      const invalid = {...checkout, newBranch};
      assert.ok(await service.validateWorktreeCreate(root, invalid),newBranch);
      await assert.rejects(service.createWorktree(root, invalid));
    }
    await assert.rejects(realpath(checkout.destination),{code:'ENOENT'});
  }));

test('execution rechecks the preflight after files appear or another caller claims the branch', () =>
  fixture(async (root, _linked, directory, service) => {
    const destination = join(directory,'was empty');
    const branch = 'available';
    const request:GitWorktreeCreateRequest = {mode:'switch', branch, newBranch:'', destination};
    await git(root,['branch',branch]);
    await mkdir(destination);
    assert.equal(await service.validateWorktreeCreate(root,request),null);
    await writeFile(join(destination,'.keep'),'local file');
    await assert.rejects(service.createWorktree(root,request));
    assert.equal(await readFile(join(destination,'.keep'),'utf8'),'local file');
    const targets = ['competing one','competing two'].map(name=>join(directory,name));
    const outcomes = await Promise.allSettled(targets.map(path=>service.createWorktree(root,{...request,destination:path})));
    assert.equal(outcomes.filter(result=>result.status==='fulfilled').length,1);
    const trees = (await service.worktrees(root)).filter(tree=>tree.branch===branch);
    assert.equal(trees.length,1);
    assert.ok(targets.includes(normalize(trees[0].path)));
  }));

test('invalid Windows destination names are rejected before creating a worktree or branch',
  {skip:process.platform !== 'win32'}, () => fixture(async (root, _linked, directory, service) => {
    const request:GitWorktreeCreateRequest = {mode:'checkout',branch:'main',newBranch:'not-created',destination:''};
    for (const name of ['bad?name','NUL.txt','LPT1','data:stream','trailing.','trailing ']) {
      const candidate = {...request,destination:join(directory,name)};
      assert.match(await service.validateWorktreeCreate(root,candidate) ?? '', /Windows directory/);
    }
    await assert.rejects(service.createWorktree(root,{...request,destination:join(directory,'bad?name')}));
    assert.equal((await git(root,['branch','--list',request.newBranch])).length,0);
  }));
