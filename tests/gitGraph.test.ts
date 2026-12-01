import assert from 'node:assert/strict';
import {mkdtemp, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test from 'node:test';
import {git} from '../server/git';
import {repositoryGraph} from '../server/gitGraph';
import {graphRows} from '../shared/gitGraph';
import {gitCommitPageSize} from '../shared/gitStatus';

test('History walks selected branch tips, includes merged parents once and labels custom remote refs', async () => {
  const root = await mkdtemp(join(tmpdir(), 'revu-history-'));
  try {
    await git(root, ['init', '-b', 'main']);
    const current = {scope:'current', remotes:false} as const;
    const all = {scope:'all', remotes:false} as const;
    const empty = await repositoryGraph(root, current);
    assert.equal(empty.head, null);
    assert.deepEqual(empty.items, []);
    // Give every tip its own name and ancestry, including a tag/stash-only tip.
    const commits = [
      ['refs/heads/main','root',[]], ['refs/heads/main','main change',[1]],
      ['refs/heads/feature','feature change',[1]], ['refs/heads/main','merge',[2,3]],
      ['refs/heads/other','other',[1]], ['refs/tracked/remote','remote only',[1]],
      ['refs/stash','hidden',[1]],
    ] as const;
    const input = commits.map(([ref,subject,parents],i) => [
      'commit ' + ref, 'mark :' + (i + 1), 'committer Lee <lee@example.invalid> ' + (1600000000 + i) + ' +0000',
      'data ' + subject.length, subject,
      ...parents.map((n,index) => (index === 0 ? 'from :' : 'merge :') + n), '',
    ].join('\n')).join('\n') + '\n';
    await git(root, ['fast-import','--quiet'], [0], undefined, Buffer.from(input));
    await git(root, ['branch','alias','main']);
    await git(root, ['remote','add','backup','.']);
    await git(root, ['config','remote.backup.fetch','+refs/heads/*:refs/tracked/*']);
    await git(root, ['update-ref','refs/tracked/main','refs/heads/main']);
    await git(root, ['tag','not-a-branch','refs/stash']);
    const local = await repositoryGraph(root, current);
    assert.equal(local.items[0].subject, 'merge');
    assert.equal(local.items[0].sha, local.head);
    assert.deepEqual(local.items[0].branches,[{name:'main',kind:'current'},{name:'alias',kind:'ordinary'}]);
    assert.deepEqual(local.items[0].parents.map(id => local.items.find(c => c.sha === id)!.subject),['main change','feature change']);
    assert.deepEqual(local.items.map(c => c.subject).sort(),['feature change','main change','merge','root']);
    const withLabels = await repositoryGraph(root, {...current,remotes:true});
    assert.deepEqual(withLabels.items.map(c => c.sha), local.items.map(c => c.sha));
    assert.deepEqual(withLabels.items[0].branches,[{name:'main',kind:'current'},{name:'backup/main',kind:'remote-main'},{name:'alias',kind:'ordinary'}]);
    await git(root,['branch','--set-upstream-to=refs/tracked/main','main']);
    const tracking = await repositoryGraph(root,{...current,remotes:true});
    assert.notEqual(tracking.version,withLabels.version);
    assert.deepEqual(tracking.items[0].branches[1],{name:'backup/main',kind:'upstream'});
    assert.ok((await repositoryGraph(root,all)).items.some(c => c.subject === 'other'));
    const remoteTips = await repositoryGraph(root, {...all,remotes:true});
    assert.deepEqual(remoteTips.items.map(c => c.subject).sort(),['feature change','main change','merge','other','remote only','root']);
    await git(root,['switch','--detach','main~1']);
    const detached = await repositoryGraph(root,current);
    assert.equal(detached.items[0].sha,detached.head);
    assert.deepEqual(detached.items[0].branches,[{name:'Detached HEAD',kind:'detached'}]);
    await assert.rejects(repositoryGraph(root,{...current,skip:-1}),/filter/);
  } finally {await rm(root,{recursive:true,force:true});}
});

test('History paginates without repeated rows and changes its version when branch tips move', async () => {
  const root = await mkdtemp(join(tmpdir(), 'revu-graph-pages-'));
  try {
    await git(root, ['init','-b','main']);
    const count = gitCommitPageSize + 2;
    const commands = Array.from({length:count},(_,i) => [
      'commit refs/heads/main','mark :' + (i+1),'committer Lee <lee@example.invalid> ' + (1600000000 + i) + ' +0000',
      'data 1','x',...(i ? ['from :' + i] : []),'',
    ].join('\n')).join('\n') + '\n';
    await git(root, ['fast-import','--quiet'], [0], undefined, Buffer.from(commands));
    const filter = {scope:'current',remotes:false} as const;
    const first = await repositoryGraph(root,filter);
    const next = await repositoryGraph(root,{...filter,skip:first.items.length});
    assert.equal(first.items.length,gitCommitPageSize);
    assert.equal(first.more,true);
    assert.equal(first.version,next.version);
    assert.equal(next.items.length,2);
    assert.equal(next.more,false);
    assert.equal(first.items.at(-1)!.parents[0],next.items[0].sha);
    assert.equal(new Set([...first.items,...next.items].map(c=>c.sha)).size,count);
    await git(root,['branch','pin','main~2']);
    const refreshed = await repositoryGraph(root,{...filter,count});
    assert.notEqual(refreshed.version,first.version);
    assert.deepEqual(refreshed.items.map(c=>c.sha),[...first.items,...next.items].map(c=>c.sha));
    assert.equal(refreshed.more,false);
  } finally {await rm(root,{recursive:true,force:true});}
});

test('graph lanes connect every octopus parent, preserve tracks across pages and stop at roots', () => {
  const input = [
    {sha:'M',parents:['A','B','C']}, {sha:'A',parents:['base']},
    {sha:'B',parents:['base']}, {sha:'C',parents:['base']}, {sha:'base',parents:[]}, {sha:'other',parents:[]},
  ];
  const rows = graphRows(input);
  assert.deepEqual(rows.slice(0,2),graphRows(input.slice(0,2)));
  assert.deepEqual(rows.map(row=>row.lane),[0,0,1,2,0,0]);
  assert.deepEqual(rows[0].outgoing.map(line=>line.to),[0,1,2]);
  assert.deepEqual(rows[2].through.map(line=>line.from),[0,2]);
  assert.deepEqual(rows[4].outgoing,[]);
  assert.equal(rows[4].incoming,true);
  assert.equal(rows[5].incoming,false);
});
