import assert from 'node:assert/strict';
import test from 'node:test';
import {createElement} from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import ChunkPreviewLines from '../src/ChunkPreviewLines';

const preview = (oldText: string, newText: string) =>
  renderToStaticMarkup(createElement(ChunkPreviewLines, {chunk: {oldText, newText}}));

test('Review and GitHub previews show only the first nonempty line per side', () => {
  assert.equal(preview(' \t\r\n  old\r\nignored', '\n\n<new>\nignored'),
    '<span class="removed">-   old</span><span class="added">+ &lt;new&gt;</span>');
});

test('blank sides have no change prefix', () => {
  assert.equal(preview('', 'add'), '<span class="removed"></span><span class="added">+ add</span>');
  assert.equal(preview('remove', ' \t\r\n'), '<span class="removed">- remove</span><span class="added"></span>');
});
