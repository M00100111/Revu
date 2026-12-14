import type {Chunk} from '../shared/types';

export function firstPreviewLine(text: string) {
  return text.split(/\r?\n/).find(line => line.trim().length > 0) ?? '';
}

export default function ChunkPreviewLines({chunk}: {chunk: Pick<Chunk, 'oldText' | 'newText'>}) {
  const before = firstPreviewLine(chunk.oldText);
  const after = firstPreviewLine(chunk.newText);
  return <>
    <span className="removed">{before ? '- ' + before : ''}</span>
    <span className="added">{after ? '+ ' + after : ''}</span>
  </>;
}
