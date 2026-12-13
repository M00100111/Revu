import assert from 'node:assert/strict';
import test from 'node:test';
import {createReviewDraft, reviewFields, type ReviewContext} from '../src/githubReviewDraft';

const detail = {author: 'Author', headSha: 'a'.repeat(40)};
const clean: ReviewContext = {detail, login: 'Reviewer', pending: null};
const pending = {id: 'review', body: '', comments: [{path: 'index.ts', line: 2, body: 'Fix typo'}]};
const withComment = {...clean, pending};

test('review validation respects authorship and pending comments', async () => {
  const draft = createReviewDraft();
  const fields = (context: ReviewContext) => reviewFields(draft.read(), context);
  draft.edit(clean, {body: '  '});
  assert.equal(fields(clean).disabled, true);
  assert.equal(fields(withComment).disabled, false);
  draft.edit(withComment, {event: 'REQUEST_CHANGES'});
  assert.equal(fields(withComment).disabled, true);
  draft.edit(clean, {event: 'APPROVE'});
  assert.equal(fields(clean).disabled, false);
  assert.equal(fields({...clean, login: 'aUtHoR'}).event, 'COMMENT');
  for (const context of [{...clean, login: 'author'}, {...clean, pending: undefined}, {...clean, error: {message: 'offline'}}]) {
    assert.equal(await draft.submit(context, async () => undefined), false);
  }
});

test('failed submissions keep typed edits and do not persist a remote summary as a new comment', async () => {
  const draft = createReviewDraft();
  const context = {...clean, pending: {...pending, body: 'Remote summary'}};
  draft.edit(context, {event: 'APPROVE'});
  assert.equal(await draft.submit(context, async input => {
    assert.equal(input.body, 'Remote summary');
    return {message: 'Pending review changed'};
  }), false);
  assert.equal(draft.read().error?.message, 'Pending review changed');
  assert.equal(reviewFields(draft.read(), clean).body, '');
  assert.equal(reviewFields(draft.read(), clean).disabled, true);

  draft.edit(context, {body: 'Local draft'});
  assert.equal(await draft.submit(context, async () => { throw new Error('offline'); }), false);
  for (const changed of [clean, {...context, detail: {...detail, headSha: 'b'.repeat(40)}},
    {...context, pending: {...pending, id: 'another'}}, {...context, pending: {...pending, comments: []}}]) {
    const fields = reviewFields(draft.read(), changed);
    assert.equal(fields.event, 'COMMENT');
    assert.equal(fields.body, 'Local draft');
  }
});

test('pending review submission cannot be duplicated across tabs and resets only on success', async () => {
  const draft = createReviewDraft();
  draft.edit(withComment, {event: 'REQUEST_CHANGES', body: 'Please resolve'});
  const submission = draft.submit(withComment, async input => {
    assert.deepEqual(input, {event: 'REQUEST_CHANGES', body: 'Please resolve', headSha: detail.headSha,
      pendingId: pending.id, pendingCount: 1});
    return undefined;
  });
  assert.equal(draft.read().busy, true);
  const duplicate = draft.submit(withComment, async () => undefined);
  assert.equal(await submission, true);
  assert.equal(await duplicate, false);
  assert.deepEqual(draft.read(), {event: 'COMMENT'});
});
