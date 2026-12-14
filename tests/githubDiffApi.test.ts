import assert from 'node:assert/strict';
import test from 'node:test';
import {GitHubCode} from '../server/githubCode';
import type {GitHubAuth} from '../server/githubAuth';
import type {CommentInput, PullDiffRequest} from '../shared/githubChanges';

const repo = 'owner/project';
const headSha = 'a'.repeat(40);
const baseSha = 'b'.repeat(40);
const historical = 'c'.repeat(40);
const blob = 'd'.repeat(40);
const file = {filename: 'src/name.ts', sha: blob, status: 'modified', additions: 1, deletions: 1, patch: '@@ -1 +1 @@\n-old\n+new'};
const input: PullDiffRequest = {path: file.filename, headSha, baseSha};
const metadata = {base: {sha: baseSha}, head: {sha: headSha, repo: {full_name: 'fork/project'}}};
const unexpected = async () => assert.fail('Unexpected API call');
const binary = (s: string) => Response.json({size: s.length, encoding: 'base64', content: Buffer.from(s).toString('base64')});
const diffApi = (get: GitHubAuth['get']) => new GitHubCode({get, graphql: unexpected});

test('concurrent PR diff requests reuse paged patches and decode GitHub blobs, including removals', async () => {
  const calls: string[] = [];
  const old = 'e'.repeat(40);
  const api = diffApi(async path => {
    calls.push(path);
    if (path.endsWith('/pulls/5')) return Response.json(metadata);
    if (path.endsWith('page=1')) return Response.json([{...file, status: 'renamed', previous_filename: 'other.ts'}],
      {headers: {link: '<ignored>; rel="next"'}});
    if (path.endsWith('page=2')) return Response.json([{filename: '旧.ts', status: 'removed', sha: old, patch: '@@ -1 +0,0 @@\n-deleted'}]);
    if (path.endsWith('/git/blobs/' + blob)) return binary('new\n');
    if (path.endsWith('/git/blobs/' + old)) return binary('deleted\n');
    return unexpected();
  });
  const [changed, removed] = await Promise.all([
    api.pullDiff(repo, 5, input), api.pullDiff(repo, 5, {...input, path: '旧.ts'})
  ]);
  assert.deepEqual(changed, {status: 'RENAMED', previousPath: 'other.ts', text: 'new\n', deleted: false,
    additions: 1, deletions: 1, patch: file.patch});
  assert.equal(removed.deleted, true);
  assert.equal(removed.text, 'deleted\n');
  assert.equal((await api.pullDiff(repo, 5, input)).patch, file.patch);
  assert.equal(calls.filter(path => path.includes('/files?')).length, 2);
  assert.equal(calls.filter(path => path.includes('/git/blobs/')).length, 2);
});

test('immutable compare and commit trees supply patches without listing files per click or fabricating absent patches', async () => {
  let lists = 0;
  const api = diffApi(async path => {
    if (path.endsWith(blob)) return binary('new\n');
    lists++;
    return Response.json({files: [{...file, patch: path.includes('/compare/') ? file.patch : undefined}]});
  });
  for (const range of [{kind: 'commit', sha: historical}, {kind: 'compare', base: baseSha, head: historical}] as const) {
    assert.equal((await api.changedFiles(repo, range)).files[0].path, input.path);
    const diff = await api.pullDiff(repo, 5, {...input, range});
    assert.equal(diff.text, 'new\n');
    assert.equal(diff.patch, range.kind === 'commit' ? undefined : file.patch);
  }
  assert.equal(lists, 2);
});

test('a stale pull snapshot fails, retry reloads it and a fork is consulted only for a missing blob', async () => {
  let fetches = 0;
  const api = diffApi(async path => {
    if (path.includes('/files?')) {
      fetches++;
      return Response.json([{...file, status: 'added'}]);
    }
    if (path.endsWith('/pulls/5')) return Response.json(fetches === 1 ? {...metadata, base: {sha: historical}} : metadata);
    if (path.endsWith('/git/blobs/' + blob)) {
      return path.startsWith('/repos/fork/project/') ? binary('from fork') : new Response(null, {status: 404});
    }
    return unexpected();
  });
  await assert.rejects(api.pullDiff(repo, 5, input), /pull request changed/);
  assert.equal((await api.pullDiff(repo, 5, input)).text, 'from fork');
  assert.equal(fetches, 2);
  await assert.rejects(api.pullDiff(repo, 5, {...input, range: {kind: 'commit', sha: '../invalid'}}));
});

test('binary and oversized blobs keep the Code view error semantics', async () => {
  for (const code of ['binary', 'large']) {
    const api = diffApi(async path => path.includes('/commits/') ? Response.json({files: [file]})
      : code === 'binary' ? binary('\0') : Response.json({size: 5_000_000}));
    const read = () => api.pullDiff(repo, 1, {...input, range: {kind: 'commit' as const, sha: historical}});
    assert.deepEqual(await api.run(repo, read), {error: code});
  }
});

test('thread details preserve original coordinates, markdown, permissions and paged draft replies', async () => {
  const first = {
    id: '1', author: {login: 'm', avatarUrl: 'https://avatars.githubusercontent.com/u/1'}, authorAssociation: 'MEMBER',
    createdAt: '2026-01-01T10:10:00Z', bodyText: 'comment', body: '**comment**', originalCommit: {oid: historical},
    viewerCanUpdate: true, viewerCanDelete: false, state: 'SUBMITTED'
  };
  const api = new GitHubCode({get: unexpected, graphql: async (query, vars) => {
    if (query.includes('query ThreadComments')) {
      assert.deepEqual(vars, {id: 'thread1', after: 'more'});
      return Response.json({data: {node: {comments: {
        nodes: [{...first, id: '2', state: 'PENDING', body: 'reply'}], pageInfo: {hasNextPage: false}
      }}}});
    }
    assert.match(query, /viewerCanUnresolve/);
    const thread = {
      id: 'thread1', path: 'src/name.ts', isResolved: false, isOutdated: true, diffSide: 'LEFT',
      startDiffSide: 'LEFT', originalLine: 5, originalStartLine: 3, line: null, subjectType: 'LINE',
      viewerCanResolve: true, viewerCanUnresolve: false, viewerCanReply: true,
      comments: {nodes: [first], pageInfo: {hasNextPage: true, endCursor: 'more'}}
    };
    const reviewThreads = {nodes: [thread], pageInfo: {hasNextPage: false}};
    return Response.json({data: {repository: {pullRequest: {reviewThreads}}}});
  }});
  const [thread] = await api.pullThreads(repo, 5);
  assert.equal(thread.originalSha, historical);
  assert.equal(thread.body, 'comment');
  assert.deepEqual([thread.side, thread.line, thread.originalStartLine, thread.originalLine], ['LEFT', undefined, 3, 5]);
  assert.deepEqual(thread.comments?.map(item => [item.id, item.body, item.pending]), [
    ['1', '**comment**', false], ['2', 'reply', true]
  ]);
  assert.equal(thread.comments?.[0].association, 'MEMBER');
  assert.equal(thread.comments?.[0].canEdit, true);
  assert.equal(thread.canResolve, true);
  assert.equal(thread.canUnresolve, false);
});

const target = {path: 'a.ts', side: 'LEFT' as const, line: 4, startLine: 2, startSide: 'LEFT' as const};
const create = {kind: 'new', target, mode: 'single', headSha, body: 'Hello!'} as const;
const reply = {kind: 'reply', threadId: 'thread', mode: 'single', headSha, body: 'Thanks'} as const;

test('review reconciliation does not join an in-flight read from before a write', async () => {
  let unblock!: () => void, reads = 0;
  const slow = new Promise<void>(resolve => { unblock = resolve; });
  const api = new GitHubCode({
    viewerLogin: 'me', get: unexpected, post: async () => Response.json({id: 13}),
    graphql: async query => {
      if (query.includes('query PendingReview') && ++reads === 1) await slow;
      return Response.json({data: {repository: {pullRequest: {id: 'pr', headRefOid: headSha, reviews: {nodes: []}}}}});
    }
  });
  const before = api.pendingReview(repo, 5);
  await api.comment(repo, 5, create);
  const after = api.pendingReview(repo, 5);
  unblock();
  await Promise.all([before, after]);
  assert.equal(reads, 2);
});

function commentApi(options: {pending?: string; denied?: boolean; changed?: boolean} = {}) {
  const posts: {path: string; data: Record<string, string | number>}[] = [];
  const mutations: {query: string; variables: Record<string, string | number>}[] = [];
  const api = new GitHubCode({
    viewerLogin: 'me', get: unexpected,
    post: async (path, data) => {
      posts.push({path, data});
      return Response.json({id: 22});
    },
    graphql: async (query, variables) => {
      if (query.includes('query CommentTarget')) {
        assert.equal(variables.login, 'me');
        const node = {
          pullRequest: {id: 'pr'}, viewerCanReply: true, viewerCanUpdate: true, viewerCanDelete: !options.denied,
          viewerCanResolve: true, viewerCanUnresolve: true, comments: {nodes: [{fullDatabaseId: '123456789012'}]}
        };
        const reviews = {nodes: options.pending ? [{id: 'draft', commit: {oid: options.pending}}] : []};
        const pullRequest = {id: 'pr', headRefOid: options.changed ? baseSha : headSha, reviews};
        return Response.json({data: {node, repository: {pullRequest}}});
      }
      mutations.push({query, variables});
      return Response.json({data: {result: {
        pullRequestReview: {id: 'draft', state: 'PENDING'}, thread: {id: 'thread', isResolved: !query.includes('unresolveReviewThread')},
        comment: {id: 'comment'}, pullRequestReviewComment: {id: 'comment'}, clientMutationId: variables.clientId
      }}});
    }
  });
  return {post: (action: CommentInput) => api.comment(repo, 5, action), posts, mutations};
}

test('single comments and replies publish directly with GitHub file, line range and root comment fields', async () => {
  const {post, posts, mutations} = commentApi();
  await post({...create, commitSha: historical});
  await post({...create, target: {path: 'file.ts'}});
  await post(reply);
  assert.equal(mutations.length, 0);
  const path = '/repos/owner/project/pulls/5/comments';
  assert.deepEqual(posts, [
    {path, data: {commit_id: historical, path: 'a.ts', line: 4, side: 'LEFT', start_line: 2, start_side: 'LEFT', body: 'Hello!'}},
    {path, data: {commit_id: headSha, path: 'file.ts', subject_type: 'file', body: 'Hello!'}},
    {path: path + '/123456789012/replies', data: {body: 'Thanks'}}
  ]);
});

test('starting a review creates a draft, appending stays pending and never submits other comments', async () => {
  const start = commentApi();
  await start.post({...create, mode: 'start', commitSha: historical});
  assert.match(start.mutations[0].query, /threads: \[/);
  assert.equal(start.mutations[0].variables.sha, historical);
  assert.doesNotMatch(start.mutations[0].query, /event:/);
  const file = commentApi();
  await file.post({...create, mode: 'start', target: {path: 'file.ts'}});
  assert.match(file.mutations[1].query, /subjectType: FILE/);
  assert.equal(file.mutations[1].variables.reviewId, 'draft');
  const pending = commentApi({pending: headSha});
  await pending.post({...create, mode: 'pending', pendingId: 'draft'});
  await pending.post({...reply, mode: 'pending', pendingId: 'draft'});
  assert.match(pending.mutations[0].query, /subjectType: LINE/);
  assert.match(pending.mutations[1].query, /addPullRequestReviewThreadReply/);
  assert.deepEqual(pending.mutations.map(item => item.variables.reviewId), ['draft', 'draft']);
  assert.equal(pending.posts.length, 0);
});

test('comment maintenance and thread resolution always use the intended node and action', async () => {
  const {post, mutations} = commentApi();
  await post({kind: 'edit', commentId: 'comment', body: 'Edited', headSha});
  await post({kind: 'delete', commentId: 'comment', headSha});
  await post({kind: 'resolve', threadId: 'thread', resolved: true, headSha});
  await post({kind: 'resolve', threadId: 'thread', resolved: false, headSha});
  assert.deepEqual(mutations.map(item => item.variables.id), ['comment', 'comment', 'thread', 'thread']);
  assert.match(mutations[0].query, /updatePullRequestReviewComment/);
  assert.match(mutations[1].query, /deletePullRequestReviewComment/);
  assert.match(mutations[2].query, /resolveReviewThread/);
  assert.match(mutations[3].query, /unresolveReviewThread/);
});

test('stale, mismatched, invalid and unauthorized review writes are stopped before publication', async () => {
  const stale = commentApi({changed: true});
  const pending = commentApi({pending: historical});
  const denied = commentApi({denied: true});
  await assert.rejects(stale.post(create), /changed/);
  await assert.rejects(pending.post({...create, mode: 'pending', pendingId: 'draft'}), /another commit/);
  await assert.rejects(pending.post({...reply, mode: 'pending', pendingId: 'other'}), /changed/);
  await assert.rejects(pending.post({...create, mode: 'start'}), /changed/);
  await assert.rejects(denied.post({kind: 'delete', commentId: 'comment', headSha}), /not allow/);
  await assert.rejects(denied.post({...create, body: ' '}), /Enter a comment/);
  await assert.rejects(denied.post({...create, target: {...target, startLine: 9}}), /location/);
  for (const api of [stale, pending, denied]) assert.equal(api.posts.length + api.mutations.length, 0);
});
