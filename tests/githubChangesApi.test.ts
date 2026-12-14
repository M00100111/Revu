import assert from 'node:assert/strict';
import test from 'node:test';
import {GitHubCode} from '../server/githubCode';
import type {GitHubAuth} from '../server/githubAuth';
import type {ReviewInput} from '../shared/githubChanges';

const repo = 'person/project';
const head = 'e'.repeat(40);
const base = 'c'.repeat(40);
const viewerLogin = 'reviewer';
const noRequest = async () => assert.fail('Unexpected request');
const code = (graphql: GitHubAuth['graphql'] = noRequest, get: GitHubAuth['get'] = noRequest) =>
  new GitHubCode({graphql, get, viewerLogin});
const pull = (pullRequest: unknown) => Response.json({data: {repository: {pullRequest}}});
const page = (nodes: unknown[], endCursor: string | null = null) =>
  ({nodes, pageInfo: {hasNextPage: !!endCursor, endCursor}});
const metadata = {id: 'pr', headRefOid: head, baseRefOid: base, changedFiles: 2};

test('pull commits expose their first parent for inclusive comparisons, including merge commits', async () => {
  const api = code(async query => {
    if (query.includes('PullChecks')) return pull({statusCheckRollup: null});
    assert.match(query, /parents\(first: 1\)/);
    const commit = {oid: head, parents: {nodes: [{oid: base}]}, messageHeadline: 'Merge', committedDate: '2026-12-12T00:00:00Z'};
    const pullRequest = {
      ...metadata, number: 1, title: 'Feature', state: 'OPEN', baseRefName: 'main',
      headRefName: 'feature', additions: 1, deletions: 1, commits: {...page([{commit}]), totalCount: 1}
    };
    return Response.json({data: {repository: {pullRequest, allOpen: {totalCount: 1}}}});
  });
  assert.equal((await api.pullCommits(repo, 1)).commits[0].firstParent, base);
});

test('all files page together with GitHub viewed states, previous paths and the last submitted review', async () => {
  const api = code(async (query, vars) => {
    if (query.includes('query LastReview')) {
      assert.equal(vars.login, viewerLogin);
      assert.match(query, /author: \$login, last: 1/);
      assert.doesNotMatch(query, /PENDING/);
      return pull({reviews: {nodes: [{commit: {oid: base}}]}});
    }
    assert.match(query, /viewerViewedState/);
    return pull({...metadata, files: vars.after === 'file-2'
      ? page([{path: 'b', changeType: 'RENAMED', viewerViewedState: 'DISMISSED'}])
      : page([{path: 'a', changeType: 'ADDED', viewerViewedState: 'VIEWED'}], 'file-2')});
  }, async path => {
    if (path.endsWith('/pulls/2')) return Response.json({head: {sha: head}, base: {sha: base}});
    assert.equal(path, '/repos/person/project/pulls/2/files?per_page=100&page=1');
    return Response.json([{filename: 'b', status: 'renamed', previous_filename: 'old'}]);
  });
  assert.deepEqual(await api.pullFiles(repo, 2), {
    headSha: head, pullId: 'pr', lastReviewSha: base, truncated: false,
    files: [{path: 'a', status: 'ADDED', viewed: 'VIEWED'},
      {path: 'b', previousPath: 'old', status: 'RENAMED', viewed: 'DISMISSED'}]
  });
});

test('a missing review and unavailable viewer data are distinct, and unavailable viewed state is never inferred', async () => {
  const api = code(async (query, vars) => {
    if (vars.number === 1) return Response.json({errors: [{type: 'FORBIDDEN'}]});
    if (query.includes('LastReview')) return pull({reviews: {nodes: []}});
    return pull({...metadata, files: page([{path: 'a', changeType: 'MODIFIED', viewerViewedState: 'UNVIEWED'}])});
  }, async path => path.endsWith('/pulls/1')
    ? Response.json({node_id: 'id', head: {sha: head}, base: {sha: base}, changed_files: 1})
    : Response.json([{filename: 'a', status: 'modified'}]));
  const fallback = await api.pullFiles(repo, 1);
  assert.equal(fallback.lastReviewSha, undefined);
  assert.deepEqual(fallback.files, [{path: 'a', status: 'MODIFIED'}]);
  const normal = await api.pullFiles(repo, 2);
  assert.equal(normal.lastReviewSha, null);
  assert.equal(normal.truncated, true);
  assert.equal(normal.files[0].viewed, 'UNVIEWED');
});

test('files from a different PR head are never mixed during pagination', async () => {
  const api = code(async (query, vars) => {
    if (query.includes('LastReview')) return pull({reviews: {nodes: []}});
    return pull({...metadata, headRefOid: vars.after ? base : head, files: page([], vars.after ? null : 'next')});
  });
  await assert.rejects(api.pullFiles(repo, 1), /pull request changed/);
});

test('REST commit files follow next links, compare reads page one only, and invalid refs are rejected', async () => {
  const paths: string[] = [];
  const api = code(noRequest, async path => {
    paths.push(path);
    if (path.endsWith('page=2')) return Response.json({files: [{filename: 'b', status: 'removed'}]});
    const files = path.includes('/compare/') ? Array.from({length: 300}, (_, i) => ({filename: String(i), status: 'added'}))
      : [{filename: 'a', status: 'copied', previous_filename: 'source'}];
    return Response.json({files}, {headers: {link: '<https://api.github.com/ignored>; rel="next"'}});
  });
  assert.deepEqual(await api.changedFiles(repo, {kind: 'commit', sha: head}), {
    files: [{path: 'a', status: 'COPIED', previousPath: 'source'}, {path: 'b', status: 'DELETED'}], truncated: false
  });
  assert.equal((await api.changedFiles(repo, {kind: 'compare', base, head})).truncated, true);
  await assert.rejects(api.changedFiles(repo, {kind: 'compare', base: '../bad', head}));
  assert.deepEqual(paths, [
    '/repos/' + repo + '/commits/' + head + '?per_page=100&page=1',
    '/repos/' + repo + '/commits/' + head + '?per_page=100&page=2',
    '/repos/' + repo + '/compare/' + base + '...' + head + '?per_page=1'
  ]);
});

test('thread previews retain resolved and outdated discussions with their original commits, without arbitrary URLs', async () => {
  const api = code(async (query, vars) => {
    assert.match(query, /comments\(first: 10\)/);
    const second = !!vars.after;
    return pull({reviewThreads: page([{
      id: second ? 'b' : 'a', path: 'file.ts', isOutdated: !second, isResolved: second,
      comments: page([{
        author: null, bodyText: 'Issue', createdAt: '2026-12-01T00:00:00Z', originalCommit: {oid: base},
        url: second ? 'file:///unsafe' : 'https://github.com/person/project/pull/1#discussion_r1'
      }])
    }], second ? null : 'cursor')});
  });
  const threads = await api.pullThreads(repo, 1);
  assert.equal(threads[0].originalSha, base);
  assert.equal(threads[0].outdated, true);
  assert.equal(threads[0].author, 'ghost');
  assert.equal(threads[1].resolved, true);
  assert.equal(threads[1].url, 'https://github.com/person/project/pull/1/files');
});

test('viewed updates use GitHub mutations and surface permission errors without retries', async () => {
  let calls = 0;
  const api = code(async (query, vars) => {
    calls++;
    assert.deepEqual(vars, {pullId: 'id', path: 'a'});
    if (query.includes('unmarkFileAsViewed')) return Response.json({errors: [{type: 'FORBIDDEN', message: 'Access denied.'}]});
    assert.match(query, /markFileAsViewed/);
    return Response.json({data: {file: {pullRequest: {id: 'id'}}}});
  });
  assert.equal(await api.setFileViewed('id', 'a', true), true);
  assert.deepEqual(await api.run(repo, () => api.setFileViewed('id', 'a', false)), {error: 'inaccessible', message: 'Access denied.'});
  assert.equal(calls, 2);
});

test('permission errors preserve the GitHub message, unlike absent resources and throttling', async () => {
  const message = 'Resource not accessible by integration';
  const viewed = (reply: Response) => {
    const api = code(async () => reply);
    return api.run(repo, () => api.setFileViewed('id', 'a', true));
  };
  assert.deepEqual(await viewed(Response.json({message}, {status: 403})), {error: 'inaccessible', message});
  assert.deepEqual(await viewed(Response.json({errors: [{type: 'FORBIDDEN', message}]})), {error: 'inaccessible', message});
  assert.deepEqual(await viewed(Response.json({errors: [{type: 'NOT_FOUND'}]})), {error: 'inaccessible', reason: 'notFound'});
  assert.deepEqual(await viewed(Response.json({message}, {status: 403, headers: {'retry-after': '10'}})), {error: 'limited'});
});

test('viewer-specific pending review includes all draft comments, with original lines as fallback', async () => {
  const api = code(async (query, vars) => {
    assert.match(query, /states: \[PENDING\]/);
    assert.equal(vars.login, viewerLogin);
    const comments = vars.after ? page([{path: 'a', line: null, originalLine: 2, body: 'Two'}])
      : page([{path: 'a', line: 1, body: 'One'}], 'next');
    return pull({reviews: {nodes: vars.number === 1 ? [{id: 'draft', body: 'Review', commit: {oid: base}, comments: {...comments, totalCount: 2}}] : []}});
  });
  assert.deepEqual(await api.pendingReview(repo, 1), {id: 'draft', body: 'Review', commitSha: base, comments: [
    {path: 'a', line: 1, body: 'One'}, {path: 'a', line: 2, body: 'Two'}
  ]});
  assert.equal(await api.pendingReview(repo, 2), null);
});

test('new reviews target the displayed head, pending reviews submit by id, and stale requests cannot post', async () => {
  const writes: Record<string, string | number>[] = [];
  const api = code(async (query, vars) => {
    if (query.includes('query ReviewTarget')) {
      const nodes = vars.number === 2 ? [{id: 'review', comments: {totalCount: 3}}] : [];
      return pull({...metadata, viewerDidAuthor: vars.number === 3, reviews: {nodes}});
    }
    writes.push(vars);
    assert.match(query, vars.id === 'pr' ? /addPullRequestReview/ : /submitPullRequestReview/);
    return Response.json({data: {result: {pullRequestReview: {id: 'review', state: 'COMMENTED'}}}});
  });
  const input: ReviewInput = {event: 'APPROVE', headSha: head, body: ''};
  const draft: ReviewInput = {...input, event: 'COMMENT', pendingId: 'review', pendingCount: 3};
  await assert.rejects(api.submitReview(repo, 2, input));
  await assert.rejects(api.submitReview(repo, 1, draft));
  await assert.rejects(api.submitReview(repo, 1, {...input, headSha: base}));
  await assert.rejects(api.submitReview(repo, 2, {...draft, pendingCount: 2}));
  assert.deepEqual(await api.run(repo, () => api.submitReview(repo, 3, input)), {
    error: 'inaccessible', reason: 'selfReview', message: 'You can only comment on your own pull request.'
  });
  await assert.rejects(api.submitReview(repo, 1, {...input, event: 'DISMISS'} as unknown as ReviewInput));
  await api.submitReview(repo, 1, input);
  await api.submitReview(repo, 2, draft);
  await api.submitReview(repo, 1, {...input, event: 'REQUEST_CHANGES', body: 'Fix'});
  assert.deepEqual(writes, [
    {id: 'pr', sha: head, body: '', event: 'APPROVE'}, {id: 'review', body: '', event: 'COMMENT'},
    {id: 'pr', sha: head, body: 'Fix', event: 'REQUEST_CHANGES'}
  ]);
});
