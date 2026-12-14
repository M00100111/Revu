import assert from 'node:assert/strict';
import test from 'node:test';
import {GitHubCode} from '../server/githubCode';
import {createPushRefresh} from '../server/githubPushes';
import {githubPushDestinations} from '../server/githubRepository';
import {git} from '../server/git';
import {mkdtemp, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';

const repo = 'acme/repo';
const base = 'a'.repeat(40);
const head = 'b'.repeat(40);
const branch = 'feature/测试+#';
const now = Date.now() - 5000;
const activity = (name: string, id = 1, ago = 0) => ({
  id, after: head, ref: 'refs/heads/' + name, actor: {login: 'Alice'},
  activity_type: 'push', timestamp: new Date(now - ago).toISOString()
});

function client(handler: (url: URL) => Response, viewerLogin = 'alice') {
  return new GitHubCode({
    viewerLogin,
    graphql: async () => assert.fail('Unexpected GraphQL request'),
    get: async path => handler(new URL(path, 'https://api.github.com'))
  });
}

function tips(...names: string[]) {
  return [{name: 'main', sha: base}, ...names.map(name => ({name, sha: head}))];
}

test('refresh Code three seconds after push completion, counting time to resolve destinations', t => {
  t.mock.timers.enable({apis: ['Date', 'setTimeout'], now: 10_000});
  const calls: string[] = [];
  const refresh = createPushRefresh(repo => calls.push(repo));
  const completedAt = Date.now();
  t.mock.timers.tick(130);
  refresh.schedule([repo], completedAt);
  t.mock.timers.tick(2869);
  assert.deepEqual(calls, []);
  t.mock.timers.tick(1);
  assert.deepEqual(calls, [repo]);
  t.mock.timers.tick(3000);
  assert.deepEqual(calls, [repo]);
});

test('coalesce repeated pushes per repository and cancel outstanding refreshes on close', t => {
  t.mock.timers.enable({apis: ['Date', 'setTimeout']});
  const calls: string[] = [];
  const refresh = createPushRefresh(repo => calls.push(repo));
  refresh.schedule([repo, 'other/repo'], Date.now());
  t.mock.timers.tick(1000);
  refresh.schedule(['Acme/Repo'], Date.now());
  t.mock.timers.tick(2000);
  assert.deepEqual(calls, ['other/repo']);
  t.mock.timers.tick(1000);
  assert.deepEqual(calls, ['other/repo', 'Acme/Repo']);
  refresh.schedule([repo], Date.now());
  refresh.dispose();
  t.mock.timers.tick(3000);
  assert.equal(calls.length, 2);
});

test('suggest PRs for the viewer’s latest pushes, with exact activity IDs and encoded head filters', async () => {
  const latest = {...activity(branch, 5), activity_type: 'force_push'};
  const earlier = {...activity('second', 4, 2000), activity_type: 'branch_creation'};
  const rows = [
    activity('old', 2, 31 * 60_000), earlier, activity(branch, 1, 10_000), latest,
    {...activity('other'), actor: {login: 'bob'}}, {...activity('merge'), activity_type: 'pr_merge'},
    {...activity('main'), after: base}, {...activity('tag'), ref: 'refs/tags/tag'},
    {...activity('updated'), after: 'c'.repeat(40)}, activity('deleted'), activity('third', 3, 5000)
  ];
  const heads: string[] = [];
  let comparisons = 0;
  const api = client(url => {
    if (url.pathname.endsWith('/activity')) {
      assert.equal(url.searchParams.get('actor'), 'alice');
      assert.equal(url.searchParams.get('time_period'), 'day');
      return new Response(JSON.stringify(rows).replace('"id":5,', '"id":9007199254740993,'));
    }
    if (url.pathname.endsWith('/pulls')) {
      assert.equal(url.searchParams.get('state'), 'open');
      heads.push(url.searchParams.get('head')!);
      return Response.json([]);
    }
    comparisons++;
    assert.equal(url.pathname, '/repos/' + repo + '/compare/' + base + '...' + head);
    return Response.json({ahead_by: 2});
  });
  const branches = tips(branch, 'other', 'merge', 'tag', 'updated', 'old', 'second', 'third');
  assert.deepEqual(await api.recentPushes(repo, 'main', branches), [
    {id: '9007199254740993', branch, sha: head, pushedAt: latest.timestamp},
    {id: '4', branch: 'second', sha: head, pushedAt: earlier.timestamp}
  ]);
  assert.deepEqual(heads, ['acme:' + branch, 'acme:second']);
  assert.equal(comparisons, 1);
});

test('handles push-format records and rechecks open PRs including drafts after a refresh', async () => {
  const pushedAt = new Date(now).toISOString();
  let pulls: object[] = [];
  const api = client(url => {
    if (url.pathname.endsWith('/activity')) return Response.json([{id: '99', ref: 'refs/heads/topic',
      after: head, pushed_at: pushedAt, pusher: {login: 'alice'}, push_type: 'normal'}]);
    if (url.pathname.endsWith('/pulls')) return Response.json(pulls);
    return Response.json({ahead_by: 1});
  });
  const load = () => api.recentPushes(repo, 'main', tips('topic'));
  assert.deepEqual(await load(), [{branch: 'topic', id: '99', sha: head, pushedAt}]);
  pulls = [{draft: true}];
  assert.deepEqual(await load(), []);
  pulls = [{draft: false}];
  assert.deepEqual(await load(), []);
});

test('skips branches with no new commits and limits queries for large push batches', async () => {
  const names = Array.from({length: 12}, (_, i) => 'feature/' + i);
  let checks = 0;
  const api = client(url => {
    if (url.pathname.endsWith('/activity')) return Response.json(names.map((name, i) => activity(name, i + 1)));
    if (url.pathname.endsWith('/pulls')) {
      checks++;
      return Response.json([]);
    }
    return Response.json({ahead_by: 0});
  });
  assert.deepEqual(await api.recentPushes(repo, 'main', tips(...names)), []);
  assert.equal(checks, 6);
});

test('avoids network access for missing viewers, invalid refs and missing default branches', async () => {
  const never = () => assert.fail('Unexpected GitHub request');
  const api = client(never);
  assert.deepEqual(await client(never, '').recentPushes(repo, 'main', tips(branch)), []);
  assert.deepEqual(await api.recentPushes(repo, '../invalid', tips('../invalid')), []);
  assert.deepEqual(await api.recentPushes(repo, 'missing', tips(branch)), []);
  assert.deepEqual(await api.recentPushes(repo, 'main', tips()), []);
  await assert.rejects(api.recentPushes(repo, 'main', [...tips(), {name: 'bad', sha: '../bad'}]));
});

test('handles activity permission failures independently from Code branch loading', async () => {
  const api = client(url => url.pathname.endsWith('/activity') ? new Response(null, {status: 403})
    : Response.json([{name: 'main', commit: {sha: base}}]));
  assert.deepEqual(await api.run(repo, () => api.recentPushes(repo, 'main', tips(branch))), {error: 'inaccessible'});
  assert.deepEqual(await api.branches(repo), tips());
});

test('a push toast uses the configured push URL, remote branch name and tip without exposing credentials', async t => {
  const root = await mkdtemp(join(tmpdir(), 'revu-push-links-'));
  t.after(() => rm(root, {recursive: true, force: true}));
  await git(root, ['init', '-q']);
  await git(root, ['remote', 'add', 'work', 'https://github.com/source/repo.git']);
  await git(root, ['remote', 'set-url', '--push', 'work', 'https://user:token@github.com/acme/repo.git']);
  await git(root, ['remote', 'add', 'other', 'https://example.com/acme/repo.git']);
  const destinations = await githubPushDestinations(root, [
    {remote: 'work', name: branch, sha: head}, {remote: 'other', name: 'main', sha: base}
  ]);
  assert.deepEqual([...destinations], [[repo, [{name: branch, sha: head}]]]);
});

test('a push suggestion matches only the current operation and opens the canonical comparison', async () => {
  const started = Date.now() - 3500;
  const fresh = {...activity(branch, 77), timestamp: new Date(started + 1200).toISOString()};
  const queried: string[] = [];
  const api = client(url => {
    if (url.pathname === '/repos/' + repo) return Response.json({
      id: 32, full_name: 'Acme/Repo', default_branch: 'release/v1', visibility: 'private'
    });
    if (url.pathname.endsWith('/branches/release%2Fv1')) return Response.json({commit: {sha: base}});
    if (url.pathname.endsWith('/activity')) return Response.json([
      {...fresh, ref: 'refs/heads/unrelated'}, {...fresh, ref: 'refs/heads/wrong-sha', after: 'c'.repeat(40)},
      {...activity('previous'), timestamp: new Date(started - 5000).toISOString()}, fresh
    ]);
    if (url.pathname.endsWith('/pulls')) {
      queried.push(url.searchParams.get('head')!);
      return Response.json([]);
    }
    assert.equal(url.pathname, '/repos/Acme/Repo/compare/' + base + '...' + head);
    return Response.json({ahead_by: 1});
  });
  assert.equal(await api.pushSuggestion(repo, [{name: 'release/v1', sha: head}], started), undefined);
  const targets = [branch, 'previous', 'wrong-sha'].map(name => ({name, sha: head}));
  assert.deepEqual(await api.pushSuggestion(repo, targets, started), {
    key: '32:77', url: 'https://github.com/Acme/Repo/compare/release/v1...feature/%E6%B5%8B%E8%AF%95%2B%23?expand=1'
  });
  assert.deepEqual(queried, ['Acme:' + branch]);
});

test('a repeated push with no new activity must not attach a stale PR suggestion', async () => {
  let checks = 0;
  const api = client(url => {
    if (url.pathname === '/repos/' + repo) return Response.json({
      id: 32, full_name: repo, default_branch: 'main', visibility: 'public'
    });
    if (url.pathname.endsWith('/branches/main')) return Response.json({commit: {sha: base}});
    assert.ok(url.pathname.endsWith('/activity'));
    checks++;
    return Response.json([activity(branch)]);
  });
  assert.equal(await api.pushSuggestion(repo, [{name: branch, sha: head}], Date.now()), undefined);
  assert.equal(checks, 2);
});
