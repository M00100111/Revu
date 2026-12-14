import assert from 'node:assert/strict';
import test from 'node:test';
import {GitHubCode} from '../server/githubCode';
import {diffBlocks, pullListUrl, pullSearch, type PullCategory, type PullFilter} from '../shared/githubPullRequests';
import {appendCommits, appendPullPage, clearPullSessions, pullDetail, pullList, pullSession, sameHistory} from '../src/githubPullSession';
import {ChangesData} from '../src/githubChangesData';
import {createReviewDraft} from '../src/githubReviewDraft';

const repo = 'owner/Repo';
const open: PullFilter = {category: 'all', state: 'open'};
const closed: PullFilter = {category: 'all', state: 'closed'};
function api(graphql: (query: string, variables: Record<string, string | number>) => Promise<Response>) {
  return new GitHubCode({get: async () => assert.fail('Unexpected REST request'), graphql});
}
const node = {
  number: 1, title: 'Fix', author: {login: 'owner', avatarUrl: 'https://avatars.githubusercontent.com/u/1'},
  authorAssociation: 'OWNER', state: 'OPEN', isDraft: false, totalCommentsCount: 0
};
const list = {nodes: [node], totalCount: 31, pageInfo: {hasNextPage: true, endCursor: 'cursor'}};

test('repository PR pages include drafts, count merged as closed and retain zero comments', async () => {
  const requests = api(async (query, variables) => {
    assert.match(query, /first: 30, after: \$after/);
    assert.match(query, /field: CREATED_AT, direction: DESC/);
    assert.match(query, /totalCommentsCount/);
    assert.equal(variables.name, 'Repo');
    assert.equal(variables.owner, 'owner');
    const first = query.includes('after: $after, states: [OPEN]');
    const nodes = first ? [node, {...node, number: 2, isDraft: true, totalCommentsCount: 4}] : [
      {...node, state: 'CLOSED', isDraft: true, author: null},
      {...node, number: 2, state: 'MERGED', authorAssociation: 'MEMBER'}];
    if (!first) {
      assert.match(query, /after: \$after, states: \[CLOSED, MERGED\]/);
      assert.equal(variables.after, 'cursor');
    }
    return Response.json({data: {repository: {list: {...list, nodes}, other: {totalCount: 7}}}});
  });
  const first = await requests.pullRequests(repo, open);
  assert.deepEqual(first.items.map(item => [item.status, item.comments]), [['Open', 0], ['Draft', 4]]);
  assert.equal(first.items[0].owner, true);
  assert.equal(first.items[0].avatar, node.author.avatarUrl);
  assert.deepEqual([first.open, first.closed, first.allOpen, first.next], [31, 7, 31, 'cursor']);
  const next = await requests.pullRequests(repo, closed, 'cursor');
  assert.deepEqual(next.items.map(item => item.status), ['Closed', 'Merged']);
  assert.equal(next.items[0].author, 'ghost');
  assert.equal(next.items[1].owner, false);
  assert.deepEqual([next.open, next.closed, next.allOpen], [7, 31, 7]);
});

test('each personal filter scopes queries to this repository and opens the same web search', async () => {
  for (const [category, qualifier] of Object.entries({
    authored: 'author', assigned: 'assignee', involves: 'involves', review: 'review-requested'
  })) {
    const filter: PullFilter = {category: category as PullCategory, state: 'closed'};
    const requests = api(async (query, variables) => {
      assert.match(query, /totalCount: issueCount/);
      assert.equal(variables.current, 'repo:owner/Repo is:pr state:closed ' + qualifier + ':@me sort:created-desc');
      assert.equal(variables.other, 'repo:owner/Repo is:pr state:open ' + qualifier + ':@me');
      return Response.json({data: {repository: {allOpen: {totalCount: 80}}, list, other: {totalCount: 2}}});
    });
    const page = await requests.pullRequests(repo, filter);
    assert.deepEqual([page.open, page.closed, page.allOpen], [2, 31, 80]);
    const url = new URL(pullListUrl('https://github.com/' + repo, filter, 'user'));
    assert.equal(url.pathname, '/owner/Repo/pulls');
    assert.equal(url.searchParams.get('q'), 'is:pr state:closed ' + qualifier + ':user sort:created-desc');
  }
  assert.equal(pullSearch(open), 'is:pr state:open');
});

test('open badge deduplicates in-flight reads, refreshes after completion and handles access denial', async () => {
  let calls = 0;
  const requests = api(async query => {
    assert.doesNotMatch(query, /nodes/);
    if (++calls === 2) return Response.json({errors: [{type: 'FORBIDDEN'}]});
    return Response.json({data: {repository: {allOpen: {totalCount: 0}}}});
  });
  const read = () => requests.run(repo, () => requests.openPullCount(repo));
  assert.deepEqual(await Promise.all([read(), read()]), [{data: 0}, {data: 0}]);
  assert.equal(calls, 1);
  assert.deepEqual(await read(), {error: 'inaccessible'});
  await assert.rejects(requests.pullRequests(repo, {...open, category: 'unknown' as PullCategory}));
  assert.equal(calls, 2);
});

test('PR sessions isolate accounts, projects, remotes, categories and states, and never duplicate rows between pages', () => {
  const session = pullSession('me', 'root', 1);
  const filter: PullFilter = {category: 'review', state: 'closed'};
  session.filter = filter;
  const cached = pullList(session, filter);
  cached.scrollTop = 55;
  assert.equal(pullList(pullSession('me', 'root', 1), filter).scrollTop, 55);
  assert.equal(pullList(session, closed).scrollTop, 0);
  assert.equal(pullList(session, {...filter, state: 'open'}).scrollTop, 0);
  assert.deepEqual(pullSession('other', 'root', 1).filter, open);
  assert.deepEqual(pullSession('me', 'other', 1).filter, open);
  assert.deepEqual(pullSession('me', 'root', 2).filter, open);
  const item = {number: 1, title: 'Fix', status: 'Open' as const, owner: true, author: 'me', comments: 0};
  const initial = {items: [item], next: 'cursor', allOpen: 3, open: 3, closed: 2};
  const merged = appendPullPage(initial, {...initial, items: [{...item, comments: 2}, {...item, number: 2}]});
  assert.equal(merged.next, null);
  assert.deepEqual(merged.items.map(pr => pr.number), [1, 2]);
  assert.equal(merged.items[0].comments, 2);
  clearPullSessions();
  assert.deepEqual(pullSession('me', 'root', 1).filter, open);
});

const head = 'b'.repeat(40);
const detail = {
  ...node, headRefName: 'feature/测试', baseRefName: 'main', headRefOid: head, baseRefOid: 'a'.repeat(40),
  changedFiles: 55, additions: 2772, deletions: 47,
  commits: {totalCount: 51, pageInfo: list.pageInfo, nodes: [{commit: {
    oid: head, messageHeadline: 'Fix', committedDate: '2026-12-10T20:00:00Z',
    author: {name: 'Author', user: node.author}
  }}]}
};
function pullResponse(pullRequest: unknown) {
  return Response.json({data: {repository: {pullRequest, allOpen: {totalCount: 3}}}});
}

test('pull detail reads real counts, pages by cursor, preserves checks and deduplicates commits by SHA', async () => {
  let checks = 0;
  const requests = api(async (query, variables) => {
    assert.equal(variables.number, 1);
    if (query.includes('query PullChecks')) {
      checks++;
      return pullResponse({statusCheckRollup: {contexts: {checkRunCount: 8}}});
    }
    assert.match(query, /commits\(first: 50, after: \$after\)/);
    if (!variables.after) return pullResponse(detail);
    assert.equal(variables.after, 'cursor');
    const commit = {...detail.commits.nodes[0].commit, oid: 'c'.repeat(40), author: {user: null, name: 'Anon'}};
    return pullResponse({...detail, commits: {...detail.commits, nodes: [...detail.commits.nodes, {commit}]}});
  });
  const first = await requests.pullCommits(repo, 1);
  assert.deepEqual([first.detail.head, first.detail.base, first.detail.changedFiles, first.detail.conversation,
    first.detail.commitCount, first.detail.checks, first.detail.allOpen], ['feature/测试', 'main', 55, 0, 51, 8, 3]);
  assert.equal(first.commits[0].avatar, node.author.avatarUrl);
  const next = await requests.pullCommits(repo, 1, first.next!);
  assert.equal(sameHistory(first, next), true);
  assert.equal(sameHistory(first, {...next, detail: {...next.detail, baseSha: 'd'.repeat(40)}}), false);
  assert.equal(sameHistory(first, {...next, detail: {...next.detail, headSha: 'd'.repeat(40)}}), false);
  const merged = appendCommits(first, next);
  assert.equal(merged.detail.checks, 8);
  assert.equal(checks, 1);
  assert.deepEqual(merged.commits.map(row => row.author), ['owner', 'Anon']);
  assert.equal(merged.next, null);
});

test('checks permissions do not block commits, unknown counts stay hidden, invalid input is rejected', async () => {
  let calls = 0;
  const requests = api(async query => {
    calls++;
    if (query.includes('query PullChecks')) return Response.json({errors: [{type: 'FORBIDDEN'}]});
    return pullResponse({...detail, totalCommentsCount: null});
  });
  const page = await requests.pullCommits(repo, 1);
  assert.equal(page.detail.checks, undefined);
  assert.equal(page.detail.conversation, undefined);
  assert.equal(page.commits[0].sha, head);
  for (const invalid of [-1, 0, 2.2, NaN]) await assert.rejects(requests.pullCommits(repo, invalid));
  assert.equal(calls, 2);
  const malformed = api(async () => pullResponse({...detail, headRefOid: 'not-a-sha'}));
  await assert.rejects(malformed.pullCommits(repo, 1));
});

test('detail cache separates repositories and PR numbers, clearing on sign out', async () => {
  const session = pullSession('me', 'a', 1);
  const cache = pullDetail(session, 1);
  const requests = api(async query => pullResponse(query.includes('query PullChecks') ? {statusCheckRollup: null} : detail));
  cache.data = await requests.pullCommits(repo, 1);
  cache.scrollTop = 127;
  assert.equal(cache.data.detail.checks, 0);
  assert.equal(pullDetail(session, 1).scrollTop, 127);
  assert.equal(pullDetail(session, 2).data, undefined);
  assert.equal(pullDetail(pullSession('me', 'a', 2), 1).scrollTop, 0);
  session.openPull(cache.data.detail);
  assert.equal(pullSession('me', 'a', 2).snapshot().selected, undefined);
  assert.equal(pullSession('me', 'a', 1).snapshot().selected?.number, 1);
  clearPullSessions();
  assert.deepEqual(pullSession('me', 'a', 1).snapshot(), {view: 'Code'});
  assert.equal(pullDetail(pullSession('me', 'a', 1), 1).data, undefined);
});

test('remount restores independent tabs and PR detail state without treating restoration as a new list click', t => {
  t.after(clearPullSessions);
  const current = () => pullSession('me', 'work', 42);
  const session = current();
  const item = {number: 3, title: 'Review', status: 'Open' as const, author: 'me', owner: true, comments: 1};
  const views: string[] = [];
  const unsubscribe = session.subscribe(() => views.push(session.snapshot().view));
  session.activate('Pull requests');
  assert.equal(current().snapshot().view, 'Pull requests');
  session.openPull(item);
  assert.deepEqual(views, ['Pull requests', 'Detail']);
  unsubscribe();
  const cache = pullDetail(session, item.number);
  cache.section = '/commits';
  cache.scrollTop = 110;
  const selection = {kind: 'range' as const, anchor: 'a', end: 'b'};
  cache.changes = {
    draft: createReviewDraft(), remote: new ChangesData(), selection,
    chunks: {scope: 'a...b', path: 'src/main.ts', scrollTop: 94}, trees: new Map()
  };
  cache.changes.trees.set('a...b', {
    filter: 'main', selected: 'src/main.ts',
    full: {collapsed: new Set(['tests']), scrollTop: 180}, filtered: {collapsed: new Set(), scrollTop: 20}
  });
  for (const other of [pullSession('other', 'work', 42), pullSession('me', 'other', 42), pullSession('me', 'work', 24)]) {
    assert.deepEqual(other.snapshot(), {view: 'Code'});
    other.openPull({...item, number: 9});
  }
  assert.deepEqual(current().snapshot(), {view: 'Detail', selected: item});
  const restored = pullDetail(current(), 3);
  assert.equal(restored.section, '/commits');
  assert.equal(restored.scrollTop, 110);
  assert.deepEqual(restored.changes?.selection, selection);
  assert.equal(restored.changes?.chunks?.scrollTop, 94);
  assert.equal(restored.changes?.trees.get('a...b')?.filtered.scrollTop, 20);
  current().activate('Pull requests');
  current().activate('Detail');
  assert.equal(restored.section, '/commits');
  current().activate('Pull requests');
  current().openPull(item);
  assert.equal(restored.section, '/files');
  assert.equal(restored.changes?.chunks?.path, 'src/main.ts');
  current().closePull('Detail');
  assert.equal(restored.changes?.chunks, undefined);
  assert.deepEqual(views, ['Pull requests', 'Detail']);
});

test('closing Detail honors the first click, preserves a code snapshot and ignores late detail updates', t => {
  t.after(clearPullSessions);
  const current = () => pullSession('me', 'checkout', 8);
  const item = {number: 1, title: 'Old', status: 'Open' as const, author: 'me', owner: true, comments: 0};
  const session = current();
  session.openPull(item);
  session.updatePull({...item, title: 'Updated'});
  session.browse(head);
  assert.equal(current().snapshot().selected?.title, 'Updated');
  assert.equal(current().snapshot().snapshotSha, head);
  const previous = session.snapshot().view;
  session.activate('Detail');
  session.activate('Detail');
  session.closePull(previous);
  session.updatePull(item);
  assert.deepEqual(current().snapshot(), {view: 'Code', snapshotSha: head});
  session.activate('Pull requests');
  assert.equal(current().snapshot().snapshotSha, undefined);
  session.openPull(item);
  session.closePull('Detail');
  assert.deepEqual(current().snapshot(), {view: 'Pull requests'});
  session.activate('Detail');
  assert.equal(current().snapshot().view, 'Pull requests');
});

test('diffstat shows five blocks, flooring each proportion independently', () => {
  assert.deepEqual(diffBlocks(2772, 47), ['added', 'added', 'added', 'added', 'empty']);
  assert.deepEqual(diffBlocks(1, 1), ['added', 'added', 'deleted', 'deleted', 'empty']);
  assert.deepEqual(diffBlocks(0, 0), Array(5).fill('empty'));
  assert.deepEqual(diffBlocks(0, 12), Array(5).fill('deleted'));
});
