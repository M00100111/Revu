import {useMemo, useSyncExternalStore} from 'react';

export type GitView = 'Status' | 'History';
export type GitPanesVisible = Record<GitView,boolean>;

export function onlyGitView(view:GitView):GitPanesVisible {
  return {Status:view==='Status',History:view==='History'};
}

interface GitPreferences {
  autoFetch: boolean;
  commandHistoryLimit: number;
  detail: GitPanesVisible;
}

const storageKey = 'revu-git-preferences';
const changeEvent = 'revu-git-preferences-changed';
const defaults: GitPreferences = {autoFetch: true, commandHistoryLimit: 200, detail: onlyGitView('Status')};

function storedPreferences() {
  return localStorage.getItem(storageKey);
}

function parsePreferences(stored: string | null): GitPreferences {
  if (!stored) return defaults;
  try {
    const value = JSON.parse(stored);
    return {
      autoFetch: typeof value.autoFetch === 'boolean' ? value.autoFetch : defaults.autoFetch,
      commandHistoryLimit: Number.isSafeInteger(value.commandHistoryLimit) && value.commandHistoryLimit > 0
        ? value.commandHistoryLimit : defaults.commandHistoryLimit,
      detail: parseDetail(value.detail),
    };
  } catch {
    return defaults;
  }
}

function parseDetail(detail: Partial<GitPanesVisible> & {view?:GitView;visible?:boolean} | null | undefined):GitPanesVisible {
  if(typeof detail?.Status==='boolean' && typeof detail.History==='boolean')
    return {Status:detail.Status,History:detail.History};
  if((detail?.view==='Status' || detail?.view==='History') && typeof detail.visible==='boolean')
    return detail.visible?onlyGitView(detail.view):{Status:false,History:false};
  return defaults.detail;
}

function subscribe(listener: () => void) {
  window.addEventListener(changeEvent, listener);
  window.addEventListener('storage', listener);
  return () => {
    window.removeEventListener(changeEvent, listener);
    window.removeEventListener('storage', listener);
  };
}

export function useGitPreferences() {
  const stored = useSyncExternalStore(subscribe, storedPreferences);
  return useMemo(() => parsePreferences(stored), [stored]);
}

export function setGitPreference<K extends keyof GitPreferences>(key: K, update: GitPreferences[K] | ((current:GitPreferences[K])=>GitPreferences[K])) {
  const current = parsePreferences(storedPreferences());
  const value = typeof update==='function'?update(current[key]):update;
  if (current[key] === value) return;
  localStorage.setItem(storageKey, JSON.stringify({...current, [key]: value}));
  window.dispatchEvent(new Event(changeEvent));
}
