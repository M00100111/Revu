import assert from 'node:assert/strict';
import {test} from 'node:test';
import {clampDiscussionPosition, clampDiscussionSize, discussionPosition, parseDiscussionPosition} from '../src/githubDiscussionLayout';

const box = {width: 480, height: 180};

test('the saved position stores only finite window coordinates', () => {
  const point = {left: 95.5, top: 340};
  assert.deepEqual(parseDiscussionPosition(JSON.stringify({...point, path: 'irrelevant'})), point);
  for (const raw of [null, '', 'broken', 'null', '[]', '{}', '{"left":10}', '{"left":"0","top":4}',
    '{"left":1e999,"top":2}', '{"left":8,"top":null}']) {
    assert.equal(parseDiscussionPosition(raw), undefined);
  }
});

test('saved dimensions are optional and invalid sizes leave the saved position intact', () => {
  const point = {left: 80, top: 70};
  const layout = {...point, size: {width: 620, height: 510}};
  assert.deepEqual(parseDiscussionPosition(JSON.stringify(layout)), layout);
  for (const size of [null, {width: 10}, {width: 'wide', height: 10}, {width: 360, height: -5}]) {
    assert.deepEqual(parseDiscussionPosition(JSON.stringify({...point, size})), point);
  }
});

test('resize uses the fixed top left corner, the minimum size and the available viewport', () => {
  const origin = {left: 120, top: 80};
  const size = {width: 720, height: 600};
  assert.deepEqual(clampDiscussionSize({width: 10, height: 10}, 900, 720, origin), {width: 360, height: 180});
  assert.deepEqual(clampDiscussionSize(size, 800, 650, origin), {width: 672, height: 562});
  assert.deepEqual(clampDiscussionSize(size, 300, 160), {width: 284, height: 144});
  assert.deepEqual(clampDiscussionSize(size, 900, 720), size);
});

test('dragging beyond any edge preserves a visible margin in both regular and narrow windows', () => {
  assert.deepEqual(clampDiscussionPosition({left: -25, top: -1}, box, 1000, 720), {left: 8, top: 8});
  assert.deepEqual(clampDiscussionPosition({left: 1200, top: 900}, box, 1000, 720), {left: 512, top: 532});
  assert.deepEqual(clampDiscussionPosition({left: 200, top: 200}, {width: 300, height: 226}, 316, 242),
    {left: 8, top: 8});
});

test('resizing the window or expanding a thread clamps without losing the original preference', () => {
  const saved = Object.freeze({left: 480, top: 420});
  assert.deepEqual(clampDiscussionPosition(saved, box, 700, 500), {left: 212, top: 312});
  assert.deepEqual(clampDiscussionPosition(saved, {...box, height: 480}, 1000, 720), {left: 480, top: 232});
  assert.deepEqual(clampDiscussionPosition(saved, box, 1000, 720), saved);
});

test('default placement follows the current anchor independently of the saved coordinates', () => {
  const row = {left: 320, right: 344, top: 170, bottom: 194};
  assert.deepEqual(discussionPosition(row, box, 'side', 1000, 720), {left: 352, top: 170});
  const moved = {...row, top: 600, bottom: 624};
  assert.deepEqual(discussionPosition(moved, box, 'side', 1000, 720), {left: 352, top: 532});
  assert.deepEqual(discussionPosition(moved, box, 'line', 1000, 720), {left: 320, top: 412});
});
