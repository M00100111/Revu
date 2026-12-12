import assert from 'node:assert/strict';
import test from 'node:test';
import {GitHubCode} from '../server/githubCode';
import {githubPreviewLimit} from '../shared/github';

const repo = 'owner/Repo';
const sha = (digit: string) => digit.repeat(40);
const head = sha('1');
const root = sha('2');
const entry = (path: string, type = 'tree', id = '3') => ({path, type, sha: sha(id)});
const commit = (id: string) => ({
  sha: id, author: {login: 'alice', avatar_url: 'https://avatars.githubusercontent.com/u/1'},
  commit: {tree: {sha: root}, message: 'First line\n\nMore', committer: {date: '2026-06-01T10:00:00Z'}}
});

test('branch listing follows pagination, including branch names containing slashes', async () => {
  const api = new GitHubCode({get: async path => {
    const page = new URL(path, 'https://api.github.com').searchParams.get('page');
    assert.match(path, /\/branches\?per_page=100/);
    return Response.json([{name: page === '1' ? 'main' : 'fix/one', commit: {sha: head}}],
      page === '1' ? {headers: {link: '<https://api.github.com/...>; rel="next"'}} : undefined);
  }});
  assert.deepEqual(await api.branches(repo), [{name: 'main', sha: head}, {name: 'fix/one', sha: head}]);
});

test('tree navigation collapses single directories, sorts folders first, and loads path-specific history', async () => {
  const calls: string[] = [];
  const api = new GitHubCode({get: async path => {
    calls.push(path);
    if (path.endsWith('/git/trees/' + root + '?recursive=1')) return Response.json({tree: [
      entry('a.txt', 'blob'), entry('src'), entry('src/ui'), entry('src/ui/a.ts', 'blob'),
      entry('src/ui/lib'), entry('src/ui/lib/b.ts', 'blob'), entry('z'), entry('z/b', 'blob')
    ]});
    const query = new URL(path, 'https://api.github.com').searchParams;
    assert.equal(query.get('sha'), head);
    return Response.json([commit(query.has('path') ? sha('4') : head)]);
  }});
  const top = await api.directory(repo, head, '');
  assert.deepEqual(top.entries.map(e => e.path), ['src/ui', 'z', 'a.txt']);
  assert.equal(top.commit?.message, 'First line');
  const child = await api.directory(repo, head, 'src/ui');
  assert.equal(child.commit?.sha, sha('4'));
  assert.equal(child.commit?.author, 'alice');
  assert.deepEqual(child.entries.map(e => e.path), ['src/ui/lib', 'src/ui/a.ts']);
  assert.deepEqual(await api.directory(repo, head, 'src/missing'), top);
  assert.deepEqual(await api.directory(repo, head, 'a.txt'), top);
  await api.latestCommit(repo, head, 'src/ui');
  assert.equal(calls.length, 3);
  await api.latestCommit(repo, head, 'src/空 格&?#.ts');
  assert.equal(new URL(calls.at(-1)!, 'https://api.github.com').searchParams.get('path'), 'src/空 格&?#.ts');
});

test('truncated recursive trees fall back to walking tree SHAs and recover missing paths', async () => {
  const api = new GitHubCode({get: async path => {
    if (path.includes('/commits?')) return Response.json([commit(head)]);
    if (path.includes('?recursive')) return Response.json({truncated: true, tree: []});
    if (path.endsWith(root)) return Response.json({tree: [entry('folder')]});
    return Response.json({tree: [entry('file', 'blob')]});
  }});
  assert.equal((await api.directory(repo, head, 'folder')).entries[0].path, 'folder/file');
  assert.equal((await api.directory(repo, head, 'gone')).path, '');
});

test('blob previews deduplicate pending reads, isolate repositories and reject unsuitable files', async () => {
  let calls = 0;
  const api = new GitHubCode({get: async path => {
    calls++;
    const bytes = path.endsWith(sha('5')) ? [0] : path.endsWith(sha('6')) ? [255] : Buffer.from('你好\n');
    return Response.json({encoding: 'base64', size: path.endsWith(sha('7')) ? githubPreviewLimit + 1 : bytes.length,
      content: Buffer.from(bytes).toString('base64')});
  }});
  assert.deepEqual(await Promise.all([api.blob(repo, head), api.blob(repo, head)]), ['你好\n', '你好\n']);
  await api.blob('owner/Other', head);
  assert.equal(calls, 2);
  for (const [id, error] of [['5', 'binary'], ['6', 'encoding'], ['7', 'large']]) {
    assert.deepEqual(await api.run(repo, () => api.blob(repo, sha(id))), {error});
  }
  await assert.rejects(api.run('invalid/..', () => api.blob(repo, head)));
  assert.deepEqual(await api.run(repo, () => api.blob(repo, '../other')), {error: 'offline'});
  assert.equal(calls, 5);
});

test('failed reads can be retried, while rate limits pause additional requests', async () => {
  let calls = 0;
  const api = new GitHubCode({get: async () => new Response(null, {status: ++calls === 1 ? 403 : 429})});
  const load = () => api.run(repo, () => api.latestCommit(repo, head, 'file'));
  assert.deepEqual(await load(), {error: 'inaccessible'});
  assert.deepEqual(await load(), {error: 'limited'});
  assert.deepEqual(await load(), {error: 'limited'});
  assert.equal(calls, 2);
});
