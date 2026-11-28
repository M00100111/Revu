import {useMemo, useSyncExternalStore} from 'react';

interface GitPreferences {
  followActiveProject: boolean;
  autoFetch: boolean;
  commandHistoryLimit: number;
}

const storageKey = 'revu-git-preferences';
const changeEvent = 'revu-git-preferences-changed';
const defaults: GitPreferences = {followActiveProject: true, autoFetch: true, commandHistoryLimit: 200};

function storedPreferences() {
  return localStorage.getItem(storageKey);
}

function parsePreferences(stored: string | null): GitPreferences {
  if (!stored) return defaults;
  try {
    const value = JSON.parse(stored);
    return {
      followActiveProject: typeof value.followActiveProject === 'boolean' ? value.followActiveProject : defaults.followActiveProject,
      autoFetch: typeof value.autoFetch === 'boolean' ? value.autoFetch : defaults.autoFetch,
      commandHistoryLimit: Number.isSafeInteger(value.commandHistoryLimit) && value.commandHistoryLimit > 0
        ? value.commandHistoryLimit : defaults.commandHistoryLimit,
    };
  } catch {
    return defaults;
  }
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

export function setGitPreference<K extends keyof GitPreferences>(key: K, value: GitPreferences[K]) {
  const current = parsePreferences(storedPreferences());
  if (current[key] === value) return;
  localStorage.setItem(storageKey, JSON.stringify({...current, [key]: value}));
  window.dispatchEvent(new Event(changeEvent));
}
