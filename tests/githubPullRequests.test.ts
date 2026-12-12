import assert from 'node:assert/strict';
import test from 'node:test';
import {GitHubCode} from '../server/githubCode';
import {pullListUrl, pullSearch, type PullCategory, type PullFilter} from '../shared/githubPullRequests';
import {appendPullPage, clearPullSessions, pullList, pullSession} from '../src/githubPullSession';

const repo = 'owner/Repo';
const open: PullFilter = {category: 'all', state: 'open'};
const closed: PullFilter = {category: 'all', state: 'closed'};
function api(graphql: (query: string, variables: Record<string, string>) => Promise<Response>) {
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
