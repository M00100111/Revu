import assert from 'node:assert/strict';
import test from 'node:test';
import type {ChangedFile, ReviewThread} from '../shared/githubChanges';
import {changeRows, fileDiscussions, fileThreadOrder, revealFolders} from '../src/githubChangeTree';
import {threadLineRange, threadLocation} from '../src/githubDiscussionLayout';

const changed = (path: string): ChangedFile => ({path, status: 'MODIFIED'});
const files = ['readme.md', 'src/lib/n10.ts', 'src/lib/n2.ts', 'src/App.tsx', 'docs/api/index.md'].map(changed);

function conversation(id: string, path: string, replies = 0): ReviewThread {
  const date = '2026-12-12T10:00:00Z';
  return {id, path, date, resolved: false, outdated: false, author: 'user', body: id, url: 'link',
    comments: Array.from({length: replies + 1}, (_, index) => ({
      id: id + index, date, author: 'user', body: 'message', pending: false, canEdit: false, canDelete: false
    }))};
}

test('the tree counts every visible comment exactly once across the PR, with file discussions first', () => {
  const path = 'src/App.tsx';
  const file = {...conversation('file', path, 1), fileLevel: true};
  const line = {...conversation('line', path, 5), line: 9, date: '2026-12-13T10:00:00Z'};
  const outdated = {...conversation('older', path), originalLine: 10, outdated: true, resolved: true};
  const pending = {...conversation('pending', path), line: 2};
  pending.comments![0].pending = true;
  const threads = [line, outdated, conversation('other', 'readme.md', 1), file, pending];
  const {grouped, digits} = fileDiscussions(files, files, threads);
  assert.equal(grouped.get(path)?.count, 10);
  assert.equal(grouped.get('readme.md')?.count, 2);
  assert.equal(grouped.get('src/lib/n2.ts'), undefined);
  assert.equal(digits, 2);
  assert.deepEqual(grouped.get(path)?.threads.sort(fileThreadOrder).map(t => t.id), ['file', 'line', 'older', 'pending']);
  const filtered = fileDiscussions([changed(path)], files, threads);
  assert.equal(filtered.grouped.get(path)?.count, 10);
  assert.equal(filtered.grouped.size, 1);
  assert.equal(fileDiscussions(files).digits, 0);
});

test('renames retain conversations in either range, without inheriting comments from copied or distinct files', () => {
  const rename: ChangedFile = {path: 'b.ts', previousPath: 'a.ts', status: 'RENAMED'};
  const threads = [conversation('before', 'a.ts'), conversation('after', 'b.ts', 1)];
  const current = [rename];
  assert.equal(fileDiscussions(current, current, threads).grouped.get('b.ts')?.count, 3);
  assert.equal(fileDiscussions([changed('a.ts')], current, threads).grouped.get('a.ts')?.count, 3);
  assert.equal(fileDiscussions([changed('b.ts')], current, threads).grouped.get('b.ts')?.count, 3);
  assert.equal(fileDiscussions([{...rename, status: 'COPIED'}], [], threads).grouped.get('b.ts')?.count, 2);
  const separate = fileDiscussions([changed('a.ts'), rename], current, threads).grouped;
  assert.equal(separate.get('a.ts')?.count, 1);
  assert.equal(separate.get('b.ts')?.count, 2);
});

test('line links show the same current or historical coordinates as Conversations', () => {
  const item = {...conversation('line', 'src/file.ts'), line: 13, startLine: 8, originalLine: 10, originalStartLine: 5};
  assert.equal(threadLineRange(item), '8–13');
  assert.equal(threadLineRange({...item, outdated: true}), '5–10');
  assert.equal(threadLocation({...item, outdated: true}), 'src/file.ts:5–10');
  assert.equal(threadLineRange({...item, fileLevel: true}), undefined);
  assert.equal(threadLineRange({...item, startLine: 13}), '13');
});

test('changed tree compacts only directory chains and sorts folders before files', () => {
  assert.deepEqual(changeRows(files, '', new Set()).map(row => [row.name, row.depth]), [
    ['docs/api', 0], ['index.md', 1], ['src', 0], ['lib', 1], ['n2.ts', 2], ['n10.ts', 2],
    ['App.tsx', 1], ['readme.md', 0]
  ]);
  assert.deepEqual(changeRows(files, '', new Set(['src/lib', 'docs/api'])).map(row => row.path),
    ['docs/api', 'src', 'src/lib', 'src/App.tsx', 'readme.md']);
});

test('filtering searches relative paths literally and retains parent folders', () => {
  const filtered = (query: string) => changeRows(files, query, new Set()).map(row => row.path);
  assert.deepEqual(filtered('SRC/LIB/n2.'), ['src/lib', 'src/lib/n2.ts']);
  assert.deepEqual(filtered('docs'), ['docs/api', 'docs/api/index.md']);
  assert.deepEqual(filtered('.*'), []);
});

test('revealing a thread opens its ancestors only, including compact folders', () => {
  const collapsed = new Set(['src', 'src/lib', 'src/library', 'docs/api']);
  const open = revealFolders(collapsed, 'src/lib/n2.ts');
  assert.deepEqual([...open], ['src/library', 'docs/api']);
  assert.equal(changeRows(files, '', open).find(row => row.path === 'src/lib/n2.ts')?.file, files[2]);
  assert.equal(collapsed.size, 4);
});

test('file-to-directory replacements keep both paths and original GitHub file details', () => {
  const removed: ChangedFile = {path: 'pkg', status: 'DELETED'};
  const renamed: ChangedFile = {path: 'pkg/main.ts', status: 'RENAMED', previousPath: 'old.ts', viewed: 'DISMISSED'};
  const rows = changeRows([removed, renamed], '', new Set());
  assert.deepEqual(rows.map(row => row.file), [undefined, renamed, removed]);
});
