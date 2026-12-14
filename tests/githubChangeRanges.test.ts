import {test} from 'node:test';
import assert from 'node:assert/strict';
import type {ChangeFiles, ChangeResult, CommentInput, GitHubChangesApi, PullFiles, ReviewThread} from '../shared/githubChanges';
import {discussionPosition, discussionTitle, threadLocation} from '../src/githubDiscussionLayout';
import {allChanges, commitSelection, selectedSpan, sinceLastReview, threadFile, threadSelections, viewedProgress,
  withViewed} from '../src/githubChangeRanges';
import {ChangesData} from '../src/githubChangesData';

const commits = ['a', 'b', 'c'].map(sha => ({sha, firstParent: 'parent-' + sha, date: '', author: 'dev', message: ''}));

test('select inclusive consecutive commits in either direction and preserve the starting parent', () => {
  const span = (a: string, b?: string) => selectedSpan(commits, commitSelection(a, b), 'base');
  assert.deepEqual(span('b')?.comparison, {kind: 'commit', sha: 'b'});
  assert.deepEqual(span('c', 'b'), span('b', 'c'));
  assert.deepEqual(span('c', 'b')?.comparison, {kind: 'compare', base: 'parent-b', head: 'c'});
  assert.equal(span('a', 'c')?.label, '3 commits');
  assert.equal(span('a', 'd'), undefined);
  assert.equal(selectedSpan(commits, allChanges, 'base'), undefined);
});

test('since last review excludes the reviewed commit and requires known history', () => {
  assert.deepEqual(sinceLastReview(commits, 'b', 'c', false), {
    label: '1 commit', comparison: {kind: 'compare', base: 'b', head: 'c'}
  });
  assert.equal(sinceLastReview(commits, 'c', 'c', false).label, 'No new changes');
  assert.equal(sinceLastReview(commits, null, 'c', false).label, 'Not reviewed yet');
  assert.equal(sinceLastReview(commits, 'd', 'c', false).comparison, undefined);
  assert.equal(sinceLastReview(commits, 'b', 'c', true).comparison, undefined);
});

test('discussion jumps try the PR prefix ending at the original commit, even after a later revert', () => {
  const thread: ReviewThread = {id: 't', path: 'x', resolved: false, outdated: true, originalSha: 'b',
    author: 'dev', date: '', body: 'test', url: ''};
  assert.deepEqual(threadSelections(thread, allChanges, commits), [commitSelection('a', 'b'), commitSelection('b')]);
  assert.deepEqual(threadSelections(thread, allChanges, commits.slice(2)), []);
  assert.deepEqual(threadSelections({...thread, outdated: false}, commitSelection('a'), commits), [commitSelection('a'), allChanges]);
  assert.equal(threadFile([{path: 'dest', status: 'RENAMED', previousPath: 'x'}], 'x')?.path, 'dest');
  assert.equal(threadFile([{path: 'dest', status: 'COPIED', previousPath: 'x'}], 'x'), undefined);
});

function pull(): PullFiles {
  return {pullId: 'pr', headSha: 'c', truncated: false, files: [
    {path: 'f', status: 'MODIFIED', viewed: 'DISMISSED'},
    {path: 'g', status: 'ADDED', viewed: 'VIEWED'},
    {path: 'h', status: 'DELETED', viewed: 'UNVIEWED'}
  ]};
}

test('only current PR files with GitHub state contribute to the range progress', () => {
  const files = withViewed([...pull().files, {path: 'lost', status: 'MODIFIED'}], pull().files);
  assert.equal(files[3].viewed, undefined);
  assert.deepEqual(viewedProgress(files), {total: 3, viewed: 1});
  assert.deepEqual(viewedProgress(withViewed(files, undefined)), {total: 0, viewed: 0});
});

function stub(overrides: Partial<GitHubChangesApi>): GitHubChangesApi {
  const fail = async (): Promise<never> => { throw new Error('Unexpected request'); };
  return {
    pullFiles: async () => ({data: pull()}), pullThreads: async () => ({data: []}), pendingReview: async () => ({data: null}),
    changedFiles: fail, pullDiff: fail, comment: fail, setFileViewed: fail, submitReview: fail, ...overrides
  };
}

function deferred<T>() {
  let resolve!: (value: ChangeResult<T>) => void;
  const promise = new Promise<ChangeResult<T>>(done => { resolve = done; });
  return {promise, resolve};
}

test('viewed writes disable duplicate clicks and roll back only the failed file', async () => {
  const data = new ChangesData();
  data.all = pull();
  const write = deferred<boolean>();
  const calls: string[] = [];
  const api = stub({setFileViewed: async (_repo, _id, path) => {
    calls.push(path);
    return path === 'f' ? write.promise : {data: true};
  }});
  const first = data.toggleViewed(api, 'me/repo', 'f');
  assert.equal(data.all.files[0].viewed, 'VIEWED');
  await data.toggleViewed(api, 'me/repo', 'f');
  await data.toggleViewed(api, 'me/repo', 'g');
  write.resolve({error: 'inaccessible', message: 'Denied'});
  await first;
  assert.deepEqual(calls, ['f', 'g']);
  assert.equal(data.all.files[0].viewed, 'DISMISSED');
  assert.equal(data.all.files[1].viewed, 'UNVIEWED');
  assert.equal(data.busyPaths.size, 0);
  assert.deepEqual(data.viewedError, {message: 'Denied', accessDenied: true});
});

test('Files changed suggests managing access only for permission failures, including review submissions', async () => {
  const data = new ChangesData();
  const api = stub({
    pullFiles: async () => ({error: 'offline'}),
    pendingReview: async () => ({error: 'inaccessible'}),
    pullThreads: async () => ({error: 'limited'}),
    submitReview: async () => ({error: 'inaccessible', message: 'Resource not accessible by integration'})
  });
  await data.refresh(api, 'me/repo', 1);
  assert.ok(!data.filesError?.accessDenied);
  assert.equal(data.pendingError?.accessDenied, true);
  assert.ok(!data.threadsError?.accessDenied);
  const input = {event: 'COMMENT', body: 'test', headSha: 'c'} as const;
  assert.deepEqual(await data.submit(api, 'me/repo', 1, input), {
    message: 'Resource not accessible by integration', accessDenied: true
  });
  for (const reason of ['notFound', 'selfReview'] as const) {
    const other = stub({submitReview: async () => ({error: 'inaccessible', reason})});
    assert.ok(!(await data.submit(other, 'me/repo', 1, input))?.accessDenied);
  }
});

test('stale refresh cannot undo a more recent write and the next refresh honors GitHub', async () => {
  const data = new ChangesData();
  data.all = pull();
  const read = deferred<PullFiles>();
  const api = stub({pullFiles: () => read.promise, setFileViewed: async () => ({data: true})});
  const loading = data.refresh(api, 'me/repo', 1);
  await data.toggleViewed(api, 'me/repo', 'f');
  read.resolve({data: pull()});
  await loading;
  assert.equal(data.all.files[0].viewed, 'VIEWED');
  await data.refresh(stub({}), 'me/repo', 1);
  assert.equal(data.all.files[0].viewed, 'DISMISSED');
});

test('comparison queries share in-flight work, isolate late results by SHA and retry errors', async () => {
  const data = new ChangesData();
  const read = deferred<ChangeFiles>();
  let calls = 0;
  const api = stub({changedFiles: async (_repo, range) => {
    calls++;
    return range.kind === 'commit' && range.sha === 'a' ? read.promise : {error: 'limited'};
  }});
  const a = {kind: 'commit', sha: 'a'} as const;
  const b = {kind: 'commit', sha: 'b'} as const;
  const first = data.compare(api, 'me/repo', a);
  const second = data.compare(api, 'me/repo', a);
  assert.equal(calls, 1);
  await data.compare(api, 'me/repo', b);
  read.resolve({data: pull()});
  await Promise.all([first, second]);
  await data.compare(api, 'me/repo', a);
  await data.compare(api, 'me/repo', b);
  assert.equal(calls, 3);
  assert.equal(data.cached(b), undefined);
  assert.equal(data.cached(a)?.files.length, 3);
});

test('a late pending review read cannot restore comments that just shipped', async () => {
  const data = new ChangesData();
  const old = deferred<{id: string; body: string; comments: []}>();
  const api = stub({pendingReview: () => old.promise, submitReview: async () => ({data: true})});
  const loading = data.refresh(api, 'me/repo', 1);
  await data.submit(api, 'me/repo', 1, {event: 'COMMENT', body: 'hello', headSha: 'c', pendingId: 'old'});
  old.resolve({data: {id: 'old', body: '', comments: []}});
  await loading;
  assert.equal(data.pending, null);
  assert.equal(data.all?.headSha, 'c');
});

const initialThread: ReviewThread = {id: 'thread', path: 'main.ts', resolved: false, outdated: false, author: 'dev',
  body: 'original', date: '', url: ''};

test('comment actions bind to the current pending review, blocking duplicate posts and concurrent submission', async () => {
  const data = new ChangesData();
  data.pending = {id: 'pending', body: '', comments: []};
  const action = {kind: 'reply', threadId: 'thread', mode: 'pending', body: 'Feedback'} as const;
  const write = deferred<boolean>();
  const inputs: CommentInput[] = [];
  let submits = 0;
  const api = stub({
    comment: (_repo, _number, input) => { inputs.push(input); return write.promise; },
    submitReview: async () => { submits++; return {data: true}; },
    pendingReview: async () => ({data: {id: 'pending', body: '', comments: [{path: 'main.ts', body: 'Feedback'}]}}),
    pullThreads: async () => ({data: [initialThread]})
  });
  const first = data.comment(api, 'me/repo', 1, action, 'c');
  assert.ok(await data.comment(api, 'me/repo', 1, action, 'c'));
  assert.ok(await data.submit(api, 'me/repo', 1, {event: 'COMMENT', body: 'test', headSha: 'c'}));
  await data.refresh(api, 'me/repo', 1);
  assert.equal(data.pending.comments.length, 0);
  assert.equal(data.all?.headSha, 'c');
  write.resolve({data: true});
  assert.equal(await first, undefined);
  assert.deepEqual(inputs, [{...action, headSha: 'c', pendingId: 'pending'}]);
  assert.equal(submits, 0);
  assert.equal(data.pending.comments.length, 1);
  assert.deepEqual(data.threads, [initialThread]);
});

test('a failed comment reconciles a partially created review and ignores stale discussion reads', async () => {
  const data = new ChangesData();
  data.pending = null;
  const oldThreads = deferred<ReviewThread[]>();
  const oldReview = deferred<null>();
  const loading = data.refresh(stub({pullThreads: () => oldThreads.promise, pendingReview: () => oldReview.promise}), 'r', 1);
  const draft = {id: 'incomplete', body: '', comments: []};
  const api = stub({
    comment: async () => ({error: 'inaccessible', message: 'Denied'}),
    pendingReview: async () => ({data: draft}),
    pullThreads: async () => ({data: [initialThread]})
  });
  const result = await data.comment(api, 'r', 1,
    {kind: 'new', mode: 'start', body: 'New', target: {path: 'main.ts'}}, 'c');
  assert.deepEqual(result, {accessDenied: true, message: 'Denied'});
  oldThreads.resolve({data: []});
  oldReview.resolve({data: null});
  await loading;
  assert.deepEqual(data.pending, draft);
  assert.deepEqual(data.threads, [initialThread]);
  const submitted = stub({
    submitReview: async () => ({data: true}),
    pullThreads: async () => ({data: [{...initialThread, body: 'Published'}]})
  });
  await data.submit(submitted, 'r', 1, {event: 'COMMENT', body: 'Reviewed', headSha: 'c', pendingId: draft.id});
  assert.equal(data.pending, null);
  assert.equal(data.threads?.[0].body, 'Published');
});

test('discussion titles, locations and popup placement handle historical lines and narrow panels', () => {
  assert.equal(discussionTitle({path: 'src/App.tsx'}, true), 'Comment on App.tsx');
  assert.equal(discussionTitle({path: 'main.ts', line: 12}, false), 'Line 12');
  assert.equal(discussionTitle({path: 'main.ts', startLine: 12, line: 18}, true), 'Comment on lines 12–18');
  assert.equal(threadLocation({...initialThread, originalStartLine: 1, originalLine: 5}), 'main.ts:1–5');
  assert.equal(threadLocation({...initialThread, fileLevel: true, line: 8}), 'main.ts');
  const row = {left: 380, right: 402, top: 300, bottom: 324};
  const box = {width: 480, height: 200};
  assert.deepEqual(discussionPosition(row, box, 'side', 1000, 720), {left: 410, top: 300});
  assert.deepEqual(discussionPosition(row, box, 'line', 1000, 720), {left: 380, top: 332});
  assert.deepEqual(discussionPosition(row, box, 'line', 650, 460), {left: 162, top: 92});
  assert.deepEqual(discussionPosition(row, {width: 390, height: 300}, 'side', 406, 500), {left: 8, top: 192});
});
