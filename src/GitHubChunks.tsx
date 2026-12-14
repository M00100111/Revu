import {createContext, useContext, useLayoutEffect, useRef, useState, type ReactNode} from 'react';
import {createPortal} from 'react-dom';
import type {GitHubDiffDocument} from './githubDiff';
import {ChangeAlert} from './GitHubReviewActions';
import type {ChangeNotice} from './githubChangesData';
import {usePanelWindow} from './PanelPortal';
import ResizeHandle from './ResizeHandle';
import Icon from './Icon';
import ChunkPreviewLines from './ChunkPreviewLines';
import GitDiffBubble from './GitDiffBubble';
import GitChunkPreview, {ViewFileButton} from './GitChunkPreview';
import './GitHubChunks.css';

const Host = createContext<HTMLDivElement | null>(null);

// The right pane is owned by Files changed but travels with the detachable GitHub panel.
export function GitHubChunkSlot({children}: {children: ReactNode}) {
  const [host, setHost] = useState<HTMLDivElement | null>(null);
  return <Host.Provider value={host}>
    <div className="github-panes">
      {children}
      <div className="github-chunk-slot" ref={setHost}/>
    </div>
  </Host.Provider>;
}

export interface ChunkMemory {
  path: string;
  scope: string;
  scrollTop: number;
}

interface Contents {
  doc?: GitHubDiffDocument;
  error?: ChangeNotice;
  manageAccess: () => void;
  onWeb: () => void;
}

function Notice({doc, error, manageAccess, onWeb}: Contents) {
  if (error) return <ChangeAlert error={error} manageAccess={manageAccess} className="github-chunk-notice"/>;
  const reason = doc?.snapshot.reason;
  return <p className="github-chunk-notice" role={reason ? 'alert' : 'status'}>
    {reason ?? (doc ? doc.snapshot.diffMessage || 'No text changes' : 'Loading diff…')}
    {(reason || doc?.snapshot.diffMessage === 'Diff unavailable') &&
      <button type="button" className="github-pr-access" onClick={onWeb}>Open on GitHub</button>}
  </p>;
}

export function GitHubDiffPreview({path, anchor, onClose, onViewFile, ...content}: Contents & {
  path: string;
  anchor: HTMLElement;
  onClose: () => void;
  onViewFile: () => void;
}) {
  const {doc} = content;
  return <GitDiffBubble anchor={anchor} label="Pull request diff" onClose={onClose}>
    <header className="github-diff-heading">
      <span title={path}>{path}</span>
      <ViewFileButton disabled={!doc || !!doc.snapshot.reason} onClick={onViewFile}/>
    </header>
    {doc && !doc.snapshot.reason && doc.snapshot.chunks.length
      ? <GitChunkPreview key={doc.id} path={path} preview={doc.snapshot} patchLines={doc.right}/>
      : <Notice {...content}/>}
  </GitDiffBubble>;
}

const widthKey = 'revu-github-chunk-width';

interface PaneProps extends Contents {
  memory: ChunkMemory;
  activeChunk?: string;
  onHide: () => void;
  onReveal: (target: {chunkId: string}) => void;
}

export function GitHubChunks({memory, doc, error, activeChunk, onHide, onWeb, onReveal, manageAccess}: PaneProps) {
  const host = useContext(Host);
  const detached = usePanelWindow() !== window;
  const list = useRef<HTMLDivElement>(null);
  const active = useRef<HTMLButtonElement>(null);
  const restored = useRef<string | undefined>(undefined);
  const [width, setWidth] = useState(() => {
    const saved = Number(localStorage.getItem(widthKey));
    return Number.isFinite(saved) && saved >= 250 ? saved : 320;
  });
  const chunks = doc?.snapshot.chunks;
  const count = chunks?.length;
  useLayoutEffect(() => {
    if (doc && list.current) list.current.scrollTop = memory.scrollTop;
  }, [host, doc, memory]);
  useLayoutEffect(() => {
    if (!doc || !host) return;
    const restoreScroll = restored.current !== doc.id && memory.scrollTop > 0;
    restored.current = doc.id;
    if (restoreScroll) return;
    active.current?.scrollIntoView({block: 'nearest', inline: 'nearest'});
  }, [activeChunk, doc, host, memory]);

  return host && createPortal(<section className="review-chunk-pane github-chunks" aria-label="Chunks" style={{width}}>
    <header className="explorer-header">
      <span>Chunks</span>
      <button type="button" className="icon-button" title="Hide" aria-label="Hide chunks" onClick={onHide}>
        <Icon name="prHide" size={16}/>
      </button>
    </header>
    <div className="review-detail-heading github-chunk-file">
      <strong title={memory.path}>{memory.path.split('/').at(-1)}</strong>
      {count !== undefined && <span>{count} {count === 1 ? 'chunk' : 'chunks'}</span>}
    </div>
    <div ref={list} className="review-detail" data-panel-scroll
      onScroll={event => { if (doc) memory.scrollTop = event.currentTarget.scrollTop; }}>
      {!count && <Notice doc={doc} error={error} onWeb={onWeb} manageAccess={manageAccess}/>}
      {chunks?.map(chunk => {
        const current = chunk.id === activeChunk;
        return <button key={chunk.id} ref={current ? active : undefined} type="button" data-panel-anchor={chunk.id}
          className={'dashboard-chunk ' + chunk.kind + (current ? ' active' : '')}
          aria-current={current || undefined} title="Go to code" onClick={() => onReveal({chunkId: chunk.id})}>
          <span className={'review-actions ' + chunk.kind}>
            <span className={'review-state ' + chunk.kind}>{chunk.kind}</span>
            <span className="review-line">L{chunk.line}</span>
          </span>
          <span className="chunk-preview"><ChunkPreviewLines chunk={chunk}/></span>
        </button>;
      })}
    </div>
    <ResizeHandle edge={detached ? 'left' : 'right'} label="Resize GitHub chunks" onResize={next => {
      setWidth(next);
      localStorage.setItem(widthKey, String(next));
    }}/>
  </section>, host);
}
