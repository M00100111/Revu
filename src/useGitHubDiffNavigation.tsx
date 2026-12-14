import {useEffect, useLayoutEffect, useRef, useState} from 'react';
import type {ChangedFile, ReviewThread} from '../shared/githubChanges';
import {comparisonKey, type ChangeNotice} from './githubChangesData';
import type {ChangesMemory} from './GitHubFilesChanged';
import {GitHubChunks, GitHubDiffPreview, type ChunkMemory} from './GitHubChunks';
import {loadGitHubDiff, type GitHubDiffDocument, type GitHubDiffSource} from './githubDiff';
import {useDiscussion, useGitHubDiff} from './GitHubDiffContext';

interface Target {
  pane: ChunkMemory;
  anchor?: HTMLElement;
  editor?: {keep: boolean; threadId?: string; onlyIfActive?: string};
}

interface Result {
  target: Target;
  doc?: GitHubDiffDocument;
  error?: ChangeNotice;
}

interface Options extends Omit<GitHubDiffSource, 'file' | 'remote'> {
  memory: ChangesMemory;
  files?: ChangedFile[];
  revision: number;
  openUrl: (url: string) => void;
  manageAccess: () => void;
  onJump: (thread: ReviewThread) => void;
}

export default function useGitHubDiffNavigation({memory, files, revision, openUrl, manageAccess, onJump, ...context}: Options) {
  const controller = useGitHubDiff();
  const treeComments = useDiscussion(onJump);
  const latest = useRef(controller);
  useLayoutEffect(() => { latest.current = controller; });
  const {active, activeChunk} = controller;
  const {remote} = memory;
  const {range, detail, url} = context;
  const key = comparisonKey(range);
  const scopeFor = (key: string) => JSON.stringify([key, detail.baseSha, detail.headSha]);
  const scope = scopeFor(key);
  const [target, setTarget] = useState<Target | undefined>(() => memory.chunks && {pane: memory.chunks});
  const [result, setResult] = useState<Result>();
  const [reveal, setReveal] = useState<{path: string; fromDiscussion?: boolean}>();
  const path = target?.pane.path;
  const file = path && files?.find(item => item.path === path);
  const ready = !!file && target?.pane.scope === scope;
  const loaded = result && result.target === target && ready ? result : undefined;
  const source = (file: ChangedFile): GitHubDiffSource => ({...context, remote, file});

  function show(path: string, editor?: Target['editor'], scopeKey = key) {
    const scope = scopeFor(scopeKey);
    const pane = memory.chunks;
    memory.chunks = pane?.path === path && pane.scope === scope ? pane : {path, scope, scrollTop: 0};
    setTarget({pane: memory.chunks, editor});
  }

  function hide() {
    memory.chunks = undefined;
    setResult(undefined);
    setReveal(undefined);
    setTarget(undefined);
  }

  function onFile(file: ChangedFile, anchor: HTMLElement, double: boolean) {
    treeComments.closeDiscussion();
    controller.closeDiscussion();
    if (!memory.chunks && !double) {
      setTarget({anchor, pane: {path: file.path, scope, scrollTop: 0}});
      return;
    }
    show(file.path, {keep: !!memory.chunks && double});
  }

  function onComment(file: ChangedFile, anchor: HTMLElement, threads: ReviewThread[]) {
    if (target?.anchor) hide();
    // File comments belong to the PR, including when browsing a historical comparison.
    treeComments.discuss({...source(file), range: undefined, label: 'All changes'}, anchor, {path: file.path}, threads);
  }

  function jump(path: string, threadId: string, scopeKey: string) {
    setReveal({path, fromDiscussion: true});
    show(path, {keep: false, threadId}, scopeKey);
  }

  // Refresh a visible pane when a push changes the PR. User range changes dismiss it.
  useLayoutEffect(() => {
    if (!target) return;
    if (target.anchor && target.pane.scope !== scope) return hide();
    if (!files) return;
    if (!file) return hide();
    if (target.pane.scope !== scope) {
      const editor = active?.remote === remote && active.file.path === file.path
        ? {keep: false, onlyIfActive: active.id} : undefined;
      show(file.path, editor);
      setReveal({path: file.path});
    }
  }, [scope, target, files]);

  // Synchronize only on editor activation. A hidden pane must not reopen itself.
  useEffect(() => {
    if (!memory.chunks || !active || active.remote !== remote || active.file.path === memory.chunks.path ||
        comparisonKey(active.range) !== key || active.detail.headSha !== detail.headSha ||
        active.detail.baseSha !== detail.baseSha || !files?.some(file => file.path === active.file.path)) return;
    show(active.file.path);
    setReveal({path: active.file.path});
  }, [active?.id, !!files]);

  useEffect(() => {
    if (!target || !ready || !file || loaded?.doc) return;
    let cancelled = false;
    loadGitHubDiff(source(file)).then(doc => {
      if (cancelled) return;
      setResult({target, doc});
      const {editor} = target;
      if (!editor || doc.snapshot.reason) return;
      if (editor.onlyIfActive && latest.current.active?.id !== editor.onlyIfActive) return;
      latest.current.open(doc, editor.keep, editor.threadId ? {threadId: editor.threadId} : undefined);
    }).catch(error => {
      if (!cancelled) setResult({target, error: {
        message: error instanceof Error ? error.message : 'Unable to load diff.',
        accessDenied: !!error?.accessDenied
      }});
    });
    return () => { cancelled = true; };
  }, [target, ready, revision]);

  const doc = loaded?.doc;
  const onWeb = () => openUrl(url + '/files');
  const anchor = target?.anchor;
  const preview = target && anchor
    ? <GitHubDiffPreview path={target.pane.path} anchor={anchor} doc={doc} error={loaded?.error}
        onViewFile={() => doc && onFile(doc.file, anchor, true)}
        onWeb={onWeb} onClose={hide} manageAccess={manageAccess}/>
    : target && <GitHubChunks memory={target.pane} doc={doc} error={loaded?.error} onWeb={onWeb}
        onHide={hide} manageAccess={manageAccess} activeChunk={doc && active?.id === doc.id ? activeChunk : undefined}
        onReveal={focus => {
          if (doc && !doc.snapshot.reason) controller.open(doc, false, focus);
          else onWeb();
        }}/>;
  return {preview, discussion: treeComments.popup, reanchor: treeComments.reanchor, reveal, onFile, onComment, jump, hide};
}
