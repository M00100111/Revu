import assert from 'node:assert/strict';
import test from 'node:test';
import type {ChangedFile} from '../shared/githubChanges';
import {changeRows, revealFolders} from '../src/githubChangeTree';

const changed = (path: string): ChangedFile => ({path, status: 'MODIFIED'});
const files = ['readme.md', 'src/lib/n10.ts', 'src/lib/n2.ts', 'src/App.tsx', 'docs/api/index.md'].map(changed);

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
