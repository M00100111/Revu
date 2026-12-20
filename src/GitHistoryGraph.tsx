import {useCallback, useEffect, useMemo, useRef, useState, type MouseEvent, type PointerEvent} from 'react';
import {createPortal} from 'react-dom';
import Icon from './Icon';
import {graphRows, type GitGraphBranch, type GitGraphCommit, type GitGraphPage, type GitGraphQuery, type GraphRow} from '../shared/gitGraph';
import {gitCommitPageSize} from '../shared/gitStatus';
import {gitErrorText} from './GitDialog';
import {usePanelWindow} from './PanelPortal';
import './GitHistoryGraph.css';

const columns = ['Graph', 'Branch', 'Commit message', 'Date', 'Author', 'SHA'];
const widthsKey = 'revu-git-history-columns';
const initialWidths = [58, 160, 120, 123, 96, 75];
const fittedBranchTagMax = 160; // Includes the badge's horizontal padding.
const colors = ['#4988c6', '#c68140', '#48947b', '#a778b2', '#b26478', '#6a8f47', '#5f87a1'];
const x = (lane: number) => 9 + lane * 14;
const rowHeight = 28;
const mid = rowHeight / 2;
const dates = new Intl.DateTimeFormat(undefined, {dateStyle:'short', timeStyle:'short'});
function dateText(iso: string) {
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? iso : dates.format(date);
}
function BranchTag({branch}:{branch:GitGraphBranch}) {
  return <span className="git-history-tag" data-kind={branch.kind} title={branch.name}>{branch.name}</span>;
}

function preferredBranchWidth(branches:GitGraphBranch[], ctx:CanvasRenderingContext2D) {
  const badgeWidth = (text:string) => Math.ceil(ctx.measureText(text).width) + 10;
  const nameWidth = (branch:GitGraphBranch) => Math.min(badgeWidth(branch.name), fittedBranchTagMax);
  const first = 16 + nameWidth(branches[0]);
  if (branches.length === 1) return first;
  const second = branches.length === 2 ? nameWidth(branches[1]) : badgeWidth('+' + (branches.length - 1));
  return first + 4 + second;
}
interface Layout {widths: number[]; fixedMessage: boolean; capBranchTags?: boolean}
function readLayout(): Layout {
  try {
    const saved = JSON.parse(localStorage.getItem(widthsKey) ?? 'null') as Layout | null;
    if (saved && Array.isArray(saved.widths) && saved.widths.length === columns.length &&
      saved.widths.every(width => Number.isFinite(width) && width >= 32) && typeof saved.fixedMessage === 'boolean') return saved;
  } catch { /* Use the initial widths if the saved layout is unavailable. */ }
  return {widths:initialWidths, fixedMessage:false};
}

function Lanes({row, head}: {row: GraphRow; head: boolean}) {
  const node = x(row.lane);
  const paint = (color: number) => colors[color % colors.length];
  return <svg className="git-history-lanes" width={x(row.width - 1) + 9} height={rowHeight}
    role="img" aria-label={head ? 'Current HEAD' : 'Commit'}>
    {row.through.map(line => <path key={line.from} d={`M${x(line.from)} 0V${rowHeight}`} stroke={paint(line.color)}/>)}
    {row.incoming && <path d={`M${node} 0V${mid}`} stroke={paint(row.color)}/>}
    {row.outgoing.map((line, i) => <path key={i} stroke={paint(line.color)}
      d={`M${node} ${mid}C${node} ${mid+7},${x(line.to)} ${rowHeight-7},${x(line.to)} ${rowHeight}`}/>)}
    {head && <circle cx={node} cy={mid} r={6} fill="var(--bg)" stroke={paint(row.color)} strokeWidth="1.6"/>}
    <circle cx={node} cy={mid} r={3.5} fill={paint(row.color)}/>
  </svg>;
}

function ColumnDivider({column, onResize}:{column:number; onResize:(column:number, width:number)=>void}) {
  const drag = useRef<{id:number; start:number; width:number} | null>(null);
  const start = (e: PointerEvent<HTMLSpanElement>) => {
    if (e.button !== 0) return;
    e.preventDefault();
    drag.current = {id:e.pointerId, start:e.clientX, width:e.currentTarget.parentElement!.getBoundingClientRect().width};
    e.currentTarget.setPointerCapture(e.pointerId);
  };
  return <span role="separator" aria-label={'Resize ' + columns[column]} aria-orientation="vertical"
    className="git-history-divider" onPointerDown={start} onPointerMove={e => {
      const current = drag.current;
      if (current?.id === e.pointerId) onResize(column, current.width + e.clientX - current.start);
    }} onLostPointerCapture={() => {drag.current = null;}}/>;
}

interface BranchPopup {anchor: HTMLButtonElement; branches: GitGraphBranch[]; sha: string}
function BranchPopup({popup, close}: {popup:BranchPopup; close:()=>void}) {
  const panel = usePanelWindow();
  const element = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const dismiss = (e: Event) => {
      if (!element.current?.contains(e.target as Node) && !popup.anchor.contains(e.target as Node)) close();
    };
    const escape = (e: KeyboardEvent) => {if (e.key === 'Escape') close();};
    panel.document.addEventListener('pointerdown', dismiss);
    panel.document.addEventListener('keydown', escape);
    panel.document.addEventListener('scroll', dismiss, true);
    panel.addEventListener('resize', close);
    return () => {
      panel.document.removeEventListener('pointerdown', dismiss);
      panel.document.removeEventListener('keydown', escape);
      panel.document.removeEventListener('scroll', dismiss, true);
      panel.removeEventListener('resize', close);
    };
  }, [panel, popup, close]);
  const rect = popup.anchor.getBoundingClientRect();
  return createPortal(<div className="git-history-branch-popup" data-app-scrollbars ref={element} aria-label="Branches at this commit"
    style={{bottom:panel.innerHeight-rect.top+3, left:Math.max(4, Math.min(rect.left, panel.innerWidth - 164)),
      maxWidth:Math.min(panel.innerWidth - 8, Math.max(160,panel.innerWidth-rect.left-4)), maxHeight:Math.max(24, rect.top-8)}}>
    {popup.branches.map((branch,i) => <div key={i}><BranchTag branch={branch}/></div>)}
  </div>, panel.document.body);
}

// Keep each worktree's filters in memory across panel unmounts.
type HistoryFilters = Pick<GitGraphQuery, 'scope' | 'remotes'>;
const filtersByRoot = new Map<string, HistoryFilters>();

interface GraphProps {
  root: string;
  projectId: string;
  refreshKey: number;
  selectedSha?: string | null;
  onSelect: (commit: GitGraphCommit | null) => void;
  onContextMenu: (event: MouseEvent, commit: GitGraphCommit) => void;
}

export default function GitHistoryGraph({projectId, root, refreshKey, selectedSha, onSelect, onContextMenu}: GraphProps) {
  const [{scope,remotes},setFilters] = useState<HistoryFilters>(() =>
    filtersByRoot.get(root) ?? {scope:'current',remotes:false});
  function remember(filters:HistoryFilters) {
    filtersByRoot.set(root,filters);
    setFilters(filters);
  }
  const [retry,setRetry] = useState(0);
  const [error,setError] = useState('');
  const [fetchError,setFetchError] = useState('');
  const [loadingMore,setLoadingMore] = useState(false);
  const [layout,setLayout] = useState(readLayout);
  const [popup,setPopup] = useState<BranchPopup | null>(null);
  const table = useRef<HTMLDivElement>(null);
  const fetchId = useRef(0);
  const loading = useRef(false);
  const queryKey = JSON.stringify([projectId, scope, remotes]);
  const request = queryKey + '/' + refreshKey + '/' + retry;
  const [result,setResult] = useState<{key:string; request:string; page:GitGraphPage} | null>(null);
  const page = result?.key === queryKey ? result.page : null;
  const loadedRange = useRef({key:queryKey,count:gitCommitPageSize});
  const activeQuery = useRef<string | null>(queryKey);
  const rows = useMemo(() => graphRows(page?.items ?? []), [page]);
  const panel = usePanelWindow();
  const branchWidths = useMemo(() => {
    const widths = new Map<string,number>();
    const ctx = panel.document.createElement('canvas').getContext('2d');
    if (ctx && page) {
      ctx.font = '11px ' + panel.getComputedStyle(panel.document.documentElement).fontFamily;
      for (const commit of page.items) {
        if (commit.branches.length) widths.set(commit.sha,preferredBranchWidth(commit.branches,ctx));
      }
    }
    return widths;
  }, [panel,page]);
  const lastSelection = useRef<string | null | undefined>(undefined);
  const closePopup = useCallback(() => setPopup(null), []);

  useEffect(() => {
    if (page) loadedRange.current = {key:queryKey,count:Math.max(gitCommitPageSize,page.items.length)};
  }, [page,queryKey]);
  useEffect(() => {
    activeQuery.current = queryKey;
    return () => {activeQuery.current = null;};
  }, [queryKey]);
  useEffect(() => {
    let active = true;
    setError('');
    const count = loadedRange.current.key === queryKey ? loadedRange.current.count : gitCommitPageSize;
    void window.revu.git.graph(projectId,{scope,remotes,count}).then(first => {
      if (!active) return;
      setResult(existing => ({key:queryKey,request,
        page:existing?.key === queryKey && existing.page.version === first.version && existing.page.items.length > first.items.length
          ? existing.page : first}));
    }).catch(reason => {if (active) setError(gitErrorText(reason));});
    return () => {active = false;};
  }, [projectId,scope,remotes,queryKey,request]);

  useEffect(() => {
    localStorage.setItem(widthsKey, JSON.stringify(layout));
  }, [layout]);
  useEffect(() => () => {fetchId.current++;}, [projectId]);
  useEffect(() => {setPopup(null);}, [queryKey, page?.version, layout.widths]);

  const more = useCallback(async () => {
    if (!page?.more || loading.current) return;
    loading.current = true;
    setLoadingMore(true);
    try {
      const next = await window.revu.git.graph(projectId, {scope,remotes,skip:page.items.length});
      if (activeQuery.current !== queryKey) return;
      if (next.version !== page.version) {setRetry(value => value + 1); return;}
      setResult(existing => existing?.key === queryKey && existing.page.version === next.version && existing.page.items.length === page.items.length
        ? {...existing, page:{...next,items:[...existing.page.items,...next.items]}} : existing);
    } catch (reason) {if (activeQuery.current === queryKey) setError(gitErrorText(reason));}
    finally {loading.current = false; setLoadingMore(false);}
  }, [page,projectId,scope,remotes,queryKey]);

  const selected = page?.items.find(row => row.sha === selectedSha) ?? page?.items[0] ?? null;
  const select = useCallback((commit:GitGraphCommit | null) => {
    const sha = commit?.sha ?? null;
    if (lastSelection.current === sha && sha === (selectedSha ?? null)) return;
    lastSelection.current = sha;
    onSelect(commit);
  }, [selectedSha,onSelect]);
  useEffect(() => {
    if (!page || result?.request !== request) return;
    // In All mode unrelated branch tips can put HEAD beyond the loaded prefix.
    if (selectedSha && selectedSha === page.head && selected?.sha !== selectedSha && page.more) {
      if (!error && !loadingMore) void more();
      return;
    }
    select(selected);
  }, [page,result?.request,request,selected,selectedSha,select,error,loadingMore,more]);
  const visibleSelection = selected?.sha === selectedSha ? selectedSha : null;
  useEffect(() => {
    if (!visibleSelection) return;
    const grid = table.current, scroller = grid?.parentElement;
    const row = grid?.querySelector<HTMLElement>('[aria-selected="true"]');
    if (!scroller || !row) return;
    const {top,bottom} = row.getBoundingClientRect();
    const bounds = scroller.getBoundingClientRect();
    const firstVisible = bounds.top + (grid?.firstElementChild?.getBoundingClientRect().height ?? 0);
    if (top < firstVisible) scroller.scrollTop += top - firstVisible;
    else if (bottom > bounds.bottom) scroller.scrollTop += bottom - bounds.bottom;
  }, [visibleSelection]);

  function fetchRemotes() {
    const id = ++fetchId.current;
    setFetchError('');
    void window.revu.git.fetch(projectId,'auto').then(record => {
      if (id !== fetchId.current) return;
      if (record.status === 'Succeeded') setRetry(value => value + 1);
      else setFetchError(record.output.trim() || 'Fetch failed.');
    }).catch(reason => {if (id === fetchId.current) setFetchError(gitErrorText(reason));});
  }
  function changeRemotes(value:boolean) {
    if (value === remotes) return;
    remember({scope,remotes:value});
    if (value) fetchRemotes();
    else {fetchId.current++; setFetchError('');}
  }
  function resize(column:number, value:number) {
    setLayout(old => ({widths:old.widths.map((width,i) => i === column ? Math.round(Math.max(column === 1 ? 64 : 32,value)) : width),
      fixedMessage:column === 2 || old.fixedMessage, capBranchTags:column !== 1 && old.capBranchTags}));
  }
  function autoFit() {
    const node = table.current;
    const ctx = node?.ownerDocument.createElement('canvas').getContext('2d');
    if (!node || !ctx) return;
    const view = node.ownerDocument.defaultView!;
    const font = (element:Element) => {
      const style = view.getComputedStyle(element);
      return style.fontWeight + ' ' + style.fontSize + ' ' + style.fontFamily;
    };
    ctx.font = font(node.querySelector('[role="columnheader"]')!);
    const widths = columns.map(name => Math.ceil(ctx.measureText(name).width) + 20);
    const normal = font(node), mono = font(node.querySelector('.git-history-sha') ?? node);
    (page?.items ?? []).forEach((commit,i) => {
      widths[0] = Math.max(widths[0], x(rows[i].width - 1) + 23);
      widths[1] = Math.max(widths[1],branchWidths.get(commit.sha) ?? 0);
      for (const [column,value,face,extra] of [[3,dateText(commit.date),normal,16],
        [4,commit.author,normal,16],[5,commit.shortSha,mono,16]] as const) {
        ctx.font = face;
        widths[column] = Math.max(widths[column], Math.ceil(ctx.measureText(value).width) + extra);
      }
    });
    setLayout({widths,fixedMessage:false,capBranchTags:true});
  }
  const template = layout.widths.map((n,i) => i === 2 && !layout.fixedMessage ? `minmax(${n}px,1fr)` : n + 'px').join(' ');
  function switcher(label:string, names:string[], active:string, change:(value:string)=>void) {
    return <div className="git-history-filter"><span>{label}</span><div className="model-setting-switch" role="group" aria-label={label}>
      {names.map(name => <button key={name} aria-pressed={active === name} className={active === name ? 'active' : ''}
        title={label === 'Remotes' && name === 'On' && active !== 'On' ? 'git fetch --all' : undefined}
        onClick={() => change(name)}>{name}</button>)}
    </div></div>;
  }
  return <section className="git-history-graph" aria-label="Commit graph">
    <div className="git-history-filters">
      {switcher('Branch',['Current','All'],scope === 'all' ? 'All' : 'Current',name => remember({scope:name === 'All' ? 'all' : 'current',remotes}))}
      {switcher('Remotes',['Off','On'],remotes ? 'On' : 'Off',name => changeRemotes(name === 'On'))}
      <button className="icon-button git-history-fit" title="Auto Fit" aria-label="Auto Fit" onClick={autoFit}><Icon name="gitAutoFit" size={16}/></button>
    </div>
    {fetchError && <p className="git-error" role="alert">{fetchError} <button onClick={fetchRemotes}>Retry</button></p>}
    {error && <p className="git-error" role="alert">{error} <button onClick={() => setRetry(value => value+1)}>Retry</button></p>}
    <div className="git-history-scroll" data-panel-scroll>
      <div role="grid" aria-label="Commit history" ref={table} className="git-history-grid"
        style={{minWidth:layout.widths.reduce((sum,n)=>sum+n,0), '--git-history-columns':template,
          '--git-history-tag-max':layout.capBranchTags ? fittedBranchTagMax + 'px' : '100%'} as React.CSSProperties}>
        <div role="row" className="git-history-head">{columns.map((name,i) => <div role="columnheader" key={name}>
          {name}<ColumnDivider column={i} onResize={resize}/>
        </div>)}</div>
        {page?.items.map((commit,i) => {
          const showPair = commit.branches.length === 2 && (branchWidths.get(commit.sha) ?? 0) <= layout.widths[1];
          const visible = showPair ? commit.branches : commit.branches.slice(0,1);
          const hidden = commit.branches.length - visible.length;
          return <div key={commit.sha} className="git-commit-row" role="row" tabIndex={0}
          aria-selected={selected?.sha === commit.sha} aria-pressed={selected?.sha === commit.sha}
          data-sha={commit.sha} data-panel-anchor onClick={() => select(commit)}
          onKeyDown={e => {if (e.target === e.currentTarget && (e.key === 'Enter' || e.key === ' ')) {e.preventDefault(); select(commit);}}}
          onContextMenu={e => {e.preventDefault(); select(commit); onContextMenu(e,commit);}}>
          <div role="gridcell"><Lanes row={rows[i]} head={commit.sha === page.head}/></div>
          <div role="gridcell" className="git-history-branches">
            {visible.map((branch,index) => <BranchTag key={index} branch={branch}/>)}
            {hidden > 0 && <button className="git-history-tag git-history-overflow" aria-expanded={popup?.sha === commit.sha}
              aria-label={'Show all ' + commit.branches.length + ' branches'} onClick={e => {
                e.stopPropagation();
                setPopup(popup?.anchor === e.currentTarget ? null : {anchor:e.currentTarget,branches:commit.branches,sha:commit.sha});
              }}>+{hidden}</button>}
          </div>
          <div role="gridcell" className="git-commit-subject" title={commit.subject}>{commit.subject}</div>
          <div role="gridcell" title={commit.date}><time dateTime={commit.date}>{dateText(commit.date)}</time></div>
          <div role="gridcell" title={commit.author}>{commit.author}</div>
          <div role="gridcell" className="git-history-sha" title={commit.sha}>{commit.shortSha}</div>
        </div>;})}
      </div>
      {!error && !page && <p className="git-empty">Loading commits…</p>}
      {!error && page?.items.length === 0 && <p className="git-empty">No commits yet</p>}
      {page?.more && <button disabled={loadingMore} className="git-more-commits" onClick={() => void more()}>
        {loadingMore ? 'Loading commits…' : 'Load more'}</button>}
    </div>
    {popup && <BranchPopup popup={popup} close={closePopup}/>}
  </section>;
}
