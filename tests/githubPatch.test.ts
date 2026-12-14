import assert from 'node:assert/strict';
import test from 'node:test';
import type {PullDiffFile, ReviewThread} from '../shared/githubChanges';
import {commentRange, parseGitHubPatch} from '../shared/githubPatch';
import {ChangesData} from '../src/githubChangesData';
import {previewContextRanges} from '../src/gitPreviewContext';
import {diffCommit, type GitHubDiffSource, loadGitHubDiff, threadsForDiff, threadState} from '../src/githubDiff';

const path = 'src/index.ts';
const change: PullDiffFile = {
  status: 'MODIFIED', text: 'before\nnew\nafter\n', deleted: false,
  patch: '@@ -1,4 +1,3 @@\n before\n-old\n-removed\n+new\n after', additions: 1, deletions: 2
};

test('patch maps context and changed lines separately and constrains comment ranges to one side and hunk', () => {
  const {snapshot, left, right} = parseGitHubPatch(path, change);
  assert.deepEqual([...left.keys()], [2, 3]);
  assert.deepEqual([...right.keys()], [1, 2, 3]);
  const [chunk] = snapshot.chunks;
  assert.equal(chunk.kind, 'modify');
  assert.equal(chunk.oldText, 'old\nremoved\n');
  assert.equal(chunk.newText, 'new\n');
  assert.equal(right.get(1)?.chunkId, undefined);
  assert.equal(right.get(2)?.chunkId, chunk.id);
  assert.equal(left.get(3)?.chunkId, chunk.id);
  assert.deepEqual([left.get(3)?.displayLine, left.get(3)?.removedIndex], [2, 1]);
  const first = left.get(2)!, last = left.get(3)!;
  assert.deepEqual(commentRange(path, last, first), {path, line: 3, side: 'LEFT', startLine: 2, startSide: 'LEFT'});
  assert.deepEqual(commentRange(path, first, first), {path, line: 2, side: 'LEFT'});
  assert.equal(commentRange(path, first, right.get(2)!), undefined);
  assert.equal(commentRange(path, first, {...last, hunk: 2}), undefined);
});

test('multiple hunks preserve exact offsets, CRLF, surrogate pairs, EOF markers and unpatched gaps', () => {
  const text = 'a\r\n😀 first\r\nsecond\r\nb\r\ngap\r\ntail';
  const old = 'a\r\nold\r\nb\r\ngap\r\noldtail';
  const eof = '\\ No newline at end of file';
  const patch = ['@@ -1,3 +1,4 @@ heading', ' a\r', '-old\r', '+😀 first\r', '+second\r', ' b\r',
    '@@ -5 +6 @@', '-oldtail', eof, '+tail', eof].join('\n');
  const {snapshot, right} = parseGitHubPatch(path, {...change, text, patch, additions: 3});
  assert.equal(snapshot.chunks.length, 2);
  for (const chunk of snapshot.chunks) {
    assert.equal(text.slice(chunk.start, chunk.end), chunk.newText);
    assert.equal(old.slice(chunk.oldStart, chunk.oldEnd), chunk.oldText);
  }
  assert.equal(snapshot.chunks[1].oldText, 'oldtail');
  assert.equal(snapshot.chunks[1].newText, 'tail');
  assert.equal(right.get(5), undefined);
  assert.equal(right.get(6)?.hunk, 2);
});

test('preview follows remote context across long runs, short gaps, and both file edges', () => {
  const text = Array.from({length: 16}, (_, i) => i + 1).join('\n') + '\n';
  const patch = [
    '@@ -2,11 +2,11 @@', ' 2', '-three', '+3', ' 4', ' 5', ' 6', ' 7', ' 8', ' 9', ' 10',
    '-eleven', '+11', ' 12', '@@ -14 +14 @@', '-fourteen', '+14'
  ].join('\n');
  const {right, snapshot} = parseGitHubPatch(path, {status: 'MODIFIED', text, deleted: false, patch});
  assert.deepEqual(snapshot.chunks.map(c => c.line), [3, 11, 14]);
  assert.deepEqual(previewContextRanges(0, 2, right), [
    {start: 0, end: 1, kind: 'outside'}, {start: 1, end: 2, kind: 'patch'}
  ]);
  assert.deepEqual(previewContextRanges(3, 10, right), [{start: 3, end: 10, kind: 'patch'}]);
  assert.deepEqual(previewContextRanges(11, 13, right), [
    {start: 11, end: 12, kind: 'patch'}, {start: 12, end: 13, kind: 'outside'}
  ]);
  assert.deepEqual(previewContextRanges(14, 16, right), [{start: 14, end: 16, kind: 'outside'}]);
});

test('a pure deletion can have an empty patch on the right without falling back to local context', () => {
  const {right} = parseGitHubPatch(path, {status: 'MODIFIED', text: 'a\nb\n', deleted: false,
    patch: '@@ -2 +1,0 @@\n-removed'});
  assert.deepEqual(previewContextRanges(0, 1, right), [{start: 0, end: 1, kind: 'outside'}]);
  assert.deepEqual(previewContextRanges(1, 2, right), [{start: 1, end: 2, kind: 'outside'}]);
  assert.deepEqual(previewContextRanges(1, 1, right), []);
  assert.deepEqual(previewContextRanges(0, 10), [{start: 0, end: 10, kind: 'local'}]);
});

test('whole additions and removals use the correct surviving source and line coordinates', () => {
  const text = 'one\ntwo\n';
  const added = parseGitHubPatch(path, {text, deleted: false, status: 'ADDED', patch: '@@ -0,0 +1,2 @@\n+one\n+two\n'});
  assert.equal(added.snapshot.chunks[0].fileChange, 'add');
  assert.equal(added.snapshot.chunks[0].newText, text);
  assert.equal(added.left.size, 0);
  const removed = parseGitHubPatch(path, {text, deleted: true, status: 'DELETED', patch: '@@ -1,2 +0,0 @@\n-one\n-two'});
  assert.equal(removed.snapshot.chunks[0].fileChange, 'delete');
  assert.equal(removed.snapshot.chunks[0].oldText, text);
  assert.equal(removed.left.get(2)?.displayLine, 2);
  assert.equal(removed.left.get(2)?.removedIndex, undefined);
  assert.equal(removed.right.size, 0);
});

test('pure insertion and deletion hunks apply zero-count boundaries correctly', () => {
  const text = 'a\ninserted\nb\n';
  const {snapshot} = parseGitHubPatch(path, {text, deleted: false, status: 'MODIFIED',
    patch: '@@ -1,0 +2 @@\n+inserted\n@@ -3 +3,0 @@\n-last'});
  assert.deepEqual(snapshot.chunks.map(c => [c.kind, c.line, c.start, c.end, c.oldStart]), [
    ['add', 2, 2, 11, 2], ['delete', 4, 13, 13, 4]
  ]);
});

test('incomplete or inconsistent GitHub data cannot yield a partial local preview or comment target', () => {
  for (const overrides of [
    {patch: undefined}, {patch: 'not a patch'}, {patch: change.patch!.slice(0, -7)}, {additions: 2},
    {text: 'wrong\nnew\nafter\n'}, {text: 'before\nwrong\nafter\n'}, {patch: change.patch + '\n@@ -6 +5 @@\n+wrong'}
  ]) {
    const result = parseGitHubPatch(path, {...change, ...overrides});
    assert.equal(result.snapshot.diffMessage, 'Diff unavailable');
    assert.equal(result.snapshot.text, overrides.text ?? change.text);
    assert.equal(result.snapshot.chunks.length + result.left.size + result.right.size, 0);
  }
  const same = {...change, patch: undefined, additions: 0, deletions: 0};
  assert.equal(parseGitHubPatch(path, {...same, status: 'RENAMED'}).snapshot.diffMessage, 'File renamed');
  assert.equal(parseGitHubPatch(path, {...same, status: 'COPIED'}).snapshot.diffMessage, 'File copied');
  assert.equal(parseGitHubPatch(path, {...change, reason: 'Binary file'}).snapshot.reason, 'Binary file');
});

const source = (): GitHubDiffSource => ({
  projectId: 'project', repo: 'owner/repo', remote: new ChangesData(), url: 'https://github.com/owner/repo/pull/1',
  file: {path, status: 'RENAMED', previousPath: 'old.ts'}, label: 'All changes', detail: {
    number: 1, title: 'PR', status: 'Open', author: 'me', owner: true, comments: 0,
    headSha: 'head', baseSha: 'base', head: 'feature', base: 'main',
    additions: 1, deletions: 2, changedFiles: 1, commitCount: 4, allOpen: 1
  }
});
const thread: ReviewThread = {
  id: 'new', path, line: 2, author: 'me', resolved: false, outdated: false, date: 'now', body: 'Hello', url: ''
};

test('current, renamed, removed and outdated conversations attach only to the relevant snapshot', () => {
  const doc = {...source(), id: 'doc', ...parseGitHubPatch(path, change)};
  doc.remote.threads = [thread, {...thread, id: 'oldPath', path: 'old.ts', side: 'LEFT', line: 3},
    {...thread, id: 'outdated', outdated: true, originalSha: 'earlier', originalLine: 3, originalStartLine: 2},
    {...thread, id: 'other', path: 'other.ts'}, {...thread, id: 'missing', line: 10}];
  assert.equal(diffCommit(doc), 'head');
  assert.deepEqual(threadsForDiff(doc).map(t => [t.id, t.position]), [['new', 2], ['oldPath', 2]]);
  const copied = {...doc, file: {...doc.file, status: 'COPIED' as const}};
  assert.deepEqual(threadsForDiff(copied).map(t => t.id), ['new']);
  const earlier = {...doc, range: {kind: 'commit' as const, sha: 'earlier'}};
  assert.equal(diffCommit(earlier), 'earlier');
  assert.deepEqual(threadsForDiff(earlier).map(t => [t.id, t.startLine, t.line]), [['outdated', 2, 3]]);
  assert.equal(diffCommit({...doc, range: {kind: 'compare', head: 'end', base: 'begin'}}), 'end');
  doc.remote.all = {headSha: 'newer', files: [], pullId: 'id', truncated: false};
  assert.deepEqual(threadsForDiff(doc), []);
});

test('file discussions occupy the file header and pending comments take precedence over resolution', () => {
  const doc = {...source(), id: 'doc', ...parseGitHubPatch(path, change)};
  doc.remote.threads = [{...thread, fileLevel: true, line: undefined}];
  assert.equal(threadsForDiff(doc)[0].position, 0);
  assert.equal(threadState(thread), 'unresolved');
  assert.equal(threadState({...thread, resolved: true}), 'resolved');
  assert.equal(threadState({...thread, resolved: true, comments: [
    {id: 'reply', author: 'me', body: 'reply', date: 'now', pending: true, canEdit: true, canDelete: true}
  ]}), 'pending');
});

test('diff previews share in-flight requests, isolate sessions and ranges, retry errors and evict older entries', async t => {
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'window');
  t.after(() => {
    if (previous) Object.defineProperty(globalThis, 'window', previous);
    else Reflect.deleteProperty(globalThis, 'window');
  });
  let calls = 0;
  let result: unknown = {data: change};
  const pullDiff = async () => { calls++; return result; };
  Object.defineProperty(globalThis, 'window', {configurable: true, value: {revu: {github: {pullDiff}}}});
  const all = source();
  const [a, b] = await Promise.all([loadGitHubDiff(all), loadGitHubDiff({...all, label: 'Other label'})]);
  assert.equal(calls, 1);
  assert.equal(a.snapshot, b.snapshot);
  assert.equal(b.label, 'Other label');
  await loadGitHubDiff(source());
  assert.equal(calls, 2);
  const range = {...all, range: {kind: 'commit' as const, sha: 'end'}};
  result = {error: 'inaccessible'};
  await assert.rejects(loadGitHubDiff(range), {accessDenied: true});
  result = {data: change};
  assert.notEqual((await loadGitHubDiff(range)).id, a.id);
  assert.equal(calls, 4);
  result = {error: 'binary'};
  const moved = {...all, detail: {...all.detail, headSha: 'new'}};
  assert.equal((await loadGitHubDiff(moved)).snapshot.reason, 'Binary file');
  result = {data: change};
  for (let i = 0; i < 12; i++) await loadGitHubDiff({...all, file: {...all.file, path: 'file-' + i}});
  assert.notEqual((await loadGitHubDiff(all)).snapshot, a.snapshot);
});
