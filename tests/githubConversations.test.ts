import assert from 'node:assert/strict';
import test from 'node:test';
import type {ReviewComment, ReviewThread} from '../shared/githubChanges';
import {conversationGroups, pendingOnly} from '../src/githubConversations';

const published: ReviewComment = {id: 'root', author: 'dev', date: '2026-12-13T10:00:00Z', body: 'Review',
  pending: false, canEdit: false, canDelete: false};
const pending = {...published, id: 'draft', date: '2026-12-14T10:00:00Z', pending: true};
const thread: ReviewThread = {id: 'topic', author: 'dev', date: published.date, body: 'Review', url: '',
  path: 'index.ts', resolved: false, outdated: false, comments: [published]};

test('only wholly pending conversations appear in the leading group', () => {
  const draft = {...thread, id: 'draft', comments: [pending, {...pending, id: 'second'}]};
  const mixed = {...thread, comments: [published, pending], outdated: true};
  const done = {...mixed, id: 'done', resolved: true};
  assert.deepEqual(conversationGroups([done, mixed, draft]), [
    {kind: 'pending', threads: [draft]},
    {kind: 'unresolved', threads: [mixed]},
    {kind: 'resolved', threads: [done]}
  ]);
  assert.equal(pendingOnly({...thread, comments: []}), false);
  assert.equal(pendingOnly({...thread, comments: undefined}), false);
});

test('the pending group disappears on publication and other groups remain even when empty', () => {
  assert.deepEqual(conversationGroups([]), [{kind: 'unresolved', threads: []}, {kind: 'resolved', threads: []}]);
  assert.deepEqual(conversationGroups([thread]), [
    {kind: 'unresolved', threads: [thread]}, {kind: 'resolved', threads: []}
  ]);
});

test('each group orders by conversation creation, preserving ties and the original API order in memory', () => {
  const older = {...thread, id: 'older', comments: [published, pending]};
  const newer = {...thread, id: 'newer', date: '2026-12-13T11:00:00Z'};
  const tie = {...thread, id: 'tie', date: '2026-12-13T19:00:00+08:00'};
  const items = Object.freeze([older, {...thread, id: 'unknown', date: ''}, newer, tie,
    {...older, id: 'p1', comments: [pending]}, {...newer, id: 'p2', comments: [pending]},
    {...older, id: 'r1', resolved: true}, {...newer, id: 'r2', resolved: true}]);
  const groups = conversationGroups(items);
  assert.deepEqual(groups.map(group => group.threads.map(item => item.id)), [
    ['p2', 'p1'], ['newer', 'tie', 'older', 'unknown'], ['r2', 'r1']
  ]);
});
