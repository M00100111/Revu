import {useEffect, useLayoutEffect, useRef, useState} from 'react';
import {githubCompareUrl, githubPushWindow, type GitHubBranch, type GitHubPush, type GitHubRepository} from '../shared/github';
import CommitTime from './GitHubCommitTime';
import Icon from './Icon';
import {usePanelWindow} from './PanelPortal';

const storageKey = 'revu-github-dismissed-pushes';
const segments = new Intl.Segmenter(undefined, {granularity: 'grapheme'});

function dismissedPushes() {
  const dismissed = new Map<string, number>();
  try {
    for (const [key, until] of Object.entries(JSON.parse(localStorage.getItem(storageKey) ?? '{}'))) {
      if (typeof until === 'number' && until > Date.now()) dismissed.set(key, until);
    }
  } catch { /* Ignore invalid or unavailable storage. */ }
  return dismissed;
}

function PushNotice({push, now, compare, dismiss}: {
  push: GitHubPush;
  now: number;
  compare: () => void;
  dismiss: () => void;
}) {
  const panel = usePanelWindow();
  const row = useRef<HTMLDivElement>(null);
  const [compact, setCompact] = useState(false);
  const {branch} = push;

  useLayoutEffect(() => {
    const card = row.current!;
    const name = card.querySelector('strong')!;
    const action = card.querySelector<HTMLButtonElement>('.github-review-button')!;
    const chars = Array.from(segments.segment(branch), part => part.segment);
    const shorten = (count: number) => chars.slice(0, Math.floor(count / 2)).join('') + '…' +
      chars.slice(chars.length - Math.ceil(count / 2)).join('');

    function fit() {
      // Always measure the full row first, even when expanding a previously narrow panel.
      action.hidden = false;
      name.textContent = branch;
      action.hidden = name.scrollWidth > name.clientWidth;
      setCompact(action.hidden);
      if (!action.hidden || name.scrollWidth <= name.clientWidth) return;

      // Keep both ends of the branch, measuring the actual rendered glyphs.
      let low = 0, high = chars.length - 1;
      while (low < high) {
        const count = Math.ceil((low + high) / 2);
        name.textContent = shorten(count);
        if (name.scrollWidth <= name.clientWidth) low = count;
        else high = count - 1;
      }
      name.textContent = shorten(low);
    }
    fit();
    const observer = new panel.ResizeObserver(fit);
    observer.observe(card);
    observer.observe(card.querySelector('.github-push-time')!);
    return () => observer.disconnect();
  }, [panel, branch]);

  return <div className="github-push-notice" ref={row}>
    <button type="button" className="github-push-body" disabled={!compact} onClick={compare}
      title={compact ? 'Compare & pull request' : undefined}
      aria-label={compact ? 'Compare & pull request for ' + branch : undefined}>
      <Icon name="githubBranch" size={14}/>
      <strong title={branch} aria-label={branch}/>
      <span className="github-push-time">Pushed <CommitTime date={push.pushedAt} now={now}/></span>
    </button>
    <button type="button" className="github-review-button" onClick={compare}>Compare &amp; pull request</button>
    <button type="button" className="icon-button" title="Dismiss" aria-label={'Dismiss ' + branch}
      onClick={dismiss}><Icon name="close" size={13}/></button>
  </div>;
}

export default function GitHubPushNotices({repository, branches, openUrl}: {
  repository: GitHubRepository;
  branches: GitHubBranch[];
  openUrl: (url: string) => void;
}) {
  const {fullName, defaultBranch, id} = repository;
  const [pushes, setPushes] = useState<GitHubPush[]>([]);
  const [now, setNow] = useState(Date.now);
  const [dismissed, setDismissed] = useState(dismissedPushes);

  // Code supplies a fresh branch list on entry and on manual and scheduled refreshes.
  useEffect(() => {
    let active = true;
    void window.revu.github.recentPushes(fullName, defaultBranch, branches).then(result => {
      if (!active) return;
      setNow(Date.now());
      setPushes('data' in result ? result.data : []);
    }).catch(() => { if (active) setPushes([]); });
    return () => { active = false; };
  }, [fullName, defaultBranch, branches]);

  const visible = pushes.filter(push => !dismissed.has(id + ':' + push.id) && Date.parse(push.pushedAt) + githubPushWindow > now);
  const expires = Math.min(...visible.map(push => Date.parse(push.pushedAt) + githubPushWindow));
  useEffect(() => {
    if (!Number.isFinite(expires)) return;
    const timer = setTimeout(() => setNow(Date.now()), Math.min(60000, expires - Date.now()));
    return () => clearTimeout(timer);
  }, [now, expires]);

  function dismiss(push: GitHubPush) {
    const updated = new Map([...dismissed, ...dismissedPushes()]);
    for (const [key, until] of updated) if (until <= Date.now()) updated.delete(key);
    updated.set(id + ':' + push.id, Date.parse(push.pushedAt) + githubPushWindow);
    setDismissed(updated);
    try { localStorage.setItem(storageKey, JSON.stringify(Object.fromEntries(updated))); } catch { /* Session only. */ }
  }

  if (!visible.length) return null;
  return <div className="github-push-notices" aria-live="polite">
    {visible.map(push => <PushNotice key={push.id} push={push} now={now} dismiss={() => dismiss(push)}
      compare={() => openUrl(githubCompareUrl(repository, push.branch))}/>)}
  </div>;
}
