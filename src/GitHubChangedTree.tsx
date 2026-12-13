import {useLayoutEffect, useMemo, useRef, useState} from 'react';
import type {ChangedFile} from '../shared/githubChanges';
import {changeRows, revealFolders} from './githubChangeTree';
import Icon from './Icon';
import './GitHubChangedTree.css';

interface Reveal {
  path: string;
}

interface TreePosition {
  collapsed: Set<string>;
  scrollTop: number;
}

export interface TreeMemory {
  filter: string;
  full: TreePosition;
  filtered: TreePosition;
  selected?: string;
  lastReveal?: Reveal;
}

function initialPosition(): TreePosition {
  return {collapsed: new Set(), scrollTop: 0};
}

export function createTreeMemory(): TreeMemory {
  return {filter: '', full: initialPosition(), filtered: initialPosition()};
}

interface Props {
  files: ChangedFile[];
  memory: TreeMemory;
  reveal?: Reveal;
  busyPaths: ReadonlySet<string>;
  onViewed: (file: ChangedFile) => void;
}

const viewedActions = {
  VIEWED: 'Mark as unviewed',
  UNVIEWED: 'Mark as viewed',
  DISMISSED: 'Mark as viewed again'
};

export default function GitHubChangedTree({files, memory, reveal, busyPaths, onViewed}: Props) {
  const [filter, setFilter] = useState(memory.filter);
  const position = filter ? memory.filtered : memory.full;
  const [collapsed, setCollapsed] = useState(position.collapsed);
  const [selected, setSelected] = useState(memory.selected);
  const [jump, setJump] = useState<Reveal>();
  const list = useRef<HTMLUListElement>(null);
  const active = useRef<HTMLLIElement>(null);
  const rows = useMemo(() => changeRows(files, filter, collapsed), [files, filter, collapsed]);
  const hasRows = rows.length > 0;

  // Keep the unfiltered tree intact while exploring matches.
  function search(value: string) {
    memory.filter = value;
    memory.filtered = initialPosition();
    setFilter(value);
    setCollapsed(value ? memory.filtered.collapsed : memory.full.collapsed);
  }

  function toggle(path: string) {
    const next = new Set(collapsed);
    if (!next.delete(path)) next.add(path);
    position.collapsed = next;
    setCollapsed(next);
  }

  function select(path: string) {
    memory.selected = path;
    setSelected(path);
  }

  useLayoutEffect(() => {
    if (hasRows) list.current!.scrollTop = position.scrollTop;
  }, [position, hasRows]);

  useLayoutEffect(() => {
    if (!reveal || reveal === memory.lastReveal || !files.some(file => file.path === reveal.path)) return;
    memory.lastReveal = reveal;
    memory.full.collapsed = revealFolders(memory.full.collapsed, reveal.path);
    search('');
    select(reveal.path);
    setJump(reveal);
  }, [files, memory, reveal]);

  useLayoutEffect(() => {
    if (jump) active.current?.scrollIntoView({block: 'nearest'});
  }, [jump]);

  return <section className="github-changed-tree">
    <label className="github-changed-filter">
      <Icon name="prSearch" size={14}/>
      <input value={filter} onChange={event => search(event.target.value)} spellCheck={false}
        aria-label="Filter changed files" placeholder="Filter changed files"/>
    </label>
    <ul ref={list} data-panel-scroll="" aria-label="Changed files" onScroll={event => {
      position.scrollTop = event.currentTarget.scrollTop;
    }}>
      {rows.map(({file, name, path, depth}) => {
        const current = !!file && path === selected;
        const action = file?.viewed ? viewedActions[file.viewed] : 'Unavailable';
        const title = file?.previousPath ? file.previousPath + ' → ' + path : path;
        return <li key={(file ? 'file:' : 'folder:') + path} data-panel-anchor="" data-active={current}
          ref={current ? active : undefined}>
          <button type="button" className="github-changed-name" title={title} data-status={file?.status}
            aria-label={file ? path + ', ' + file.status.toLowerCase() : path}
            aria-expanded={file ? undefined : !collapsed.has(path)} aria-pressed={file ? current : undefined}
            onClick={() => file ? select(path) : toggle(path)}>
            <span className="github-changed-indent" style={{width: depth * 16}}/>
            {!file && <Icon name="down" size={12} style={{transform: collapsed.has(path) ? 'rotate(-90deg)' : undefined}}/>}
            <Icon name={file ? 'prFile' : 'prFolder'} size={16}/>
            <span className="github-changed-label">{name}</span>
          </button>
          {file && <>
            <button type="button" className="icon-button" data-viewed={file.viewed} disabled={!file.viewed || busyPaths.has(path)}
              title={action} aria-label={action + ' · ' + path} onClick={() => onViewed(file)}>
              <Icon name="prViewed" size={16}/>
            </button>
            <button type="button" className="icon-button" disabled aria-label={'Comment · ' + path} title="Comment">
              <Icon name="prComment" size={16}/>
            </button>
          </>}
        </li>;
      })}
    </ul>
  </section>;
}
