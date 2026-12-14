import {useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore} from 'react';
import type {ReviewInput, ReviewThread} from '../shared/githubChanges';
import type {PullCommitPage} from '../shared/githubPullRequests';
import {allChanges, selectedSpan, sinceLastReview, threadFile, threadSelections, viewedProgress,
  withViewed, type ChangeSelection} from './githubChangeRanges';
import {ChangesData, comparisonKey, describe, type ChangeNotice} from './githubChangesData';
import type {PullDetailCache} from './githubPullSession';
import GitHubChangedTree, {createTreeMemory, type TreeMemory} from './GitHubChangedTree';
import type {ChunkMemory} from './GitHubChunks';
import useGitHubDiffNavigation from './useGitHubDiffNavigation';
import {loadGitHubDiff, threadsForDiff} from './githubDiff';
import GitHubChangeSelector from './GitHubChangeSelector';
import {ChangeAlert, ConversationsButton, createReviewDraft, ReviewButton, type ReviewDraft} from './GitHubReviewActions';
import {usePanelWindow} from './PanelPortal';
import './GitHubFilesChanged.css';

export interface ChangesMemory {
  remote: ChangesData;
  selection: ChangeSelection;
  trees: Map<string, TreeMemory>;
  draft: ReviewDraft;
  chunks?: ChunkMemory;
}

export function changesMemory(cache: PullDetailCache): ChangesMemory {
  return cache.changes ??= {
    remote: new ChangesData(), selection: allChanges, trees: new Map(), draft: createReviewDraft()
  };
}

interface Props {
  login: string;
  projectId: string;
  repo: string;
  url: string;
  data: PullCommitPage;
  revision: number;
  memory: ChangesMemory;
  openUrl: (url: string) => void;
  onReviewed: () => void;
  manageAccess: () => void;
}

function Progress({total, viewed}: {total: number; viewed: number}) {
  if (!total) return null;
  return <div className="github-view-progress" data-complete={total === viewed}>
    {viewed} / {total} {total === 1 ? 'file' : 'files'} viewed
    <div role="progressbar" aria-label="Files viewed" aria-valuemin={0} aria-valuemax={total} aria-valuenow={viewed}>
      <div style={{width: viewed / total * 100 + '%'}}/>
    </div>
  </div>;
}

export default function GitHubFilesChanged({login, projectId, repo, url, data, revision, memory, openUrl, onReviewed, manageAccess}: Props) {
  const panel = usePanelWindow();
  const api = window.revu.github;
  const {detail, commits} = data;
  const {number, headSha, baseSha} = detail;
  const {remote} = memory;
  useSyncExternalStore(remote.subscribe, remote.snapshot);
  const [selection, setSelection] = useState(memory.selection);
  const [failure, setFailure] = useState<ChangeNotice>();
  const [thread, setThread] = useState<ReviewThread>();
  const toolbar = useRef<HTMLDivElement>(null);
  const active = useRef(false);
  const all = remote.all?.headSha === headSha ? remote.all : undefined;
  const since = useMemo(() => sinceLastReview(commits, all?.lastReviewSha, headSha, !!data.next),
    [commits, all?.lastReviewSha, headSha, data.next]);
  const span = useMemo(() => selectedSpan(commits, selection, baseSha), [commits, selection, baseSha]);
  const comparison = selection.kind === 'since' ? since.comparison : span?.comparison;
  const key = comparisonKey(comparison);
  const list = selection.kind === 'all' ? all : comparison && remote.cached(comparison);
  const files = useMemo(() => comparison && list ? withViewed(list.files, all?.files) : list?.files,
    [list, all, comparison]);
  const progress = useMemo(() => viewedProgress(files ?? []), [files]);
  const diff = useGitHubDiffNavigation({projectId, repo, detail, range: comparison,
    label: selection.kind === 'since' ? 'Since last review' : span?.label ?? 'All changes',
    files, memory, url, openUrl, manageAccess, revision, onJump: setThread});
  const tree = useMemo(() => {
    const saved = memory.trees.get(key) ?? createTreeMemory();
    memory.trees.delete(key);
    if (memory.trees.size >= 10) memory.trees.delete(memory.trees.keys().next().value!);
    memory.trees.set(key, saved);
    return saved;
  }, [memory, key]);

  useLayoutEffect(() => {
    const bar = toolbar.current!;
    const fit = () => {
      for (const mode of ['full', 'no-progress', 'short', 'compact']) {
        bar.dataset.fit = mode;
        if (bar.scrollWidth <= bar.clientWidth) break;
      }
    };
    fit();
    const observer = new panel.ResizeObserver(fit);
    observer.observe(bar);
    return () => observer.disconnect();
  }, [panel, selection, span?.label, progress.total, progress.viewed, remote.pending?.comments.length]);

  useEffect(() => {
    active.current = true;
    return () => { active.current = false; };
  }, []);

  useEffect(() => {
    void remote.refresh(api, repo, number);
  }, [remote, api, repo, number, headSha, baseSha, revision]);

  function select(next: ChangeSelection) {
    setFailure(undefined);
    setThread(undefined);
    const range = next.kind === 'since' ? since.comparison : selectedSpan(commits, next, baseSha)?.comparison;
    if (comparisonKey(range) !== key || next.kind !== selection.kind) {
      tree.filter = '';
      diff.hide();
    }
    memory.selection = next;
    setSelection(next);
  }

  useEffect(() => {
    if (data.next || selection.kind === 'all') return;
    // A force push or a newly submitted review can remove the selected range.
    if (selection.kind === 'range' ? !span : all && !since.comparison) select(allChanges);
  }, [data.next, selection, span, all, since]);

  useEffect(() => {
    setFailure(undefined);
    if (!comparison) return;
    let cancelled = false;
    remote.compare(api, repo, comparison).then(result => {
      if (!cancelled && 'error' in result) setFailure(describe(result));
    });
    return () => { cancelled = true; };
  }, [api, repo, remote, comparison, revision]);

  useEffect(() => {
    if (!thread || (thread.outdated && data.next)) return;
    let cancelled = false;
    async function locate(target: ReviewThread) {
      for (const candidate of threadSelections(target, selection, commits)) {
        const span = selectedSpan(commits, candidate, baseSha);
        const range = candidate.kind === 'since' ? since.comparison : span?.comparison;
        const result = range ? await remote.compare(api, repo, range) : all && {data: all};
        if (cancelled) return;
        if (!result) {
          if (remote.filesError) setThread(undefined);
          return;
        }
        if ('error' in result) {
          setFailure(describe(result));
          setThread(undefined);
          return;
        }
        const file = threadFile(result.data.files, target.path);
        if (!file) continue;
        // A comparison can include this path without including the reviewed lines.
        const doc = await loadGitHubDiff({projectId, repo, detail, remote, url, file, range,
          label: candidate.kind === 'since' ? 'Since last review' : span?.label ?? 'All changes'});
        if (cancelled) return;
        if (doc.snapshot.reason || !threadsForDiff(doc).some(thread => thread.id === target.id)) continue;
        select(candidate);
        diff.jump(file.path, target.id, comparisonKey(range));
        return;
      }
      setThread(undefined);
      openUrl(target.url);
    }
    void locate(thread).catch(error => {
      if (cancelled) return;
      setThread(undefined);
      setFailure({message: error instanceof Error ? error.message : 'Unable to locate conversation.',
        accessDenied: !!error?.accessDenied});
    });
    return () => { cancelled = true; };
  }, [thread, selection, data.next, commits, baseSha, all, since, api, repo, remote, remote.filesError, openUrl,
    projectId, url, detail]);

  async function submit(input: ReviewInput) {
    const error = await remote.submit(api, repo, number, input);
    if (!error && active.current) onReviewed();
    return error;
  }

  const problem = failure || remote.filesError || remote.viewedError ||
    (remote.all && !all ? {message: 'The pull request changed. Refresh to load the latest files.'} : undefined);
  return <>
    <div className="git-toolbar github-changes-tools" ref={toolbar}>
      <GitHubChangeSelector data={data} selection={selection} since={since} onSelect={select}/>
      <ConversationsButton threads={remote.threads} error={remote.threadsError} onJump={setThread} manageAccess={manageAccess}/>
      <div className="github-changes-spacer"/>
      {!list?.truncated && <Progress {...progress}/>}
      <ReviewButton pending={remote.pending} error={remote.pendingError} login={login} detail={detail}
        draft={memory.draft} onSubmit={submit} manageAccess={manageAccess}/>
    </div>
    {problem && <ChangeAlert className="github-code-notice" error={problem} manageAccess={manageAccess}/>}
    {list?.truncated && <div className="github-code-notice">GitHub may not have returned all changed files.{' '}
      <button className="github-pr-access" onClick={() => openUrl(url + '/files')}>Open on GitHub</button>
    </div>}
    {thread && <div className="github-code-notice" role="status">Locating conversation…</div>}
    {files ? <GitHubChangedTree key={key} files={files} memory={tree} reveal={diff.reveal} reanchor={diff.reanchor}
      currentFiles={all?.files} threads={remote.threads}
      onFile={(...args) => { setThread(undefined); diff.onFile(...args); }}
      onComment={(...args) => { setThread(undefined); diff.onComment(...args); }}
      busyPaths={remote.busyPaths} onViewed={file => void remote.toggleViewed(api, repo, file.path)}/>
      : !problem && <p className="sidebar-empty">Loading changed files…</p>}
    {diff.preview}
    {diff.discussion}
  </>;
}
