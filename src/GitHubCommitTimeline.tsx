import {useEffect, useMemo, useState} from 'react';
import type {GitHubCommit} from '../shared/github';
import Icon from './Icon';

interface TimelineProps {
  commits: GitHubCommit[];
  onSelect: (sha: string) => void;
  onBrowse: (sha: string) => void;
}

const dateFormat = new Intl.DateTimeFormat('en-US', {month: 'short', day: 'numeric', year: 'numeric'});
const timeFormat = new Intl.DateTimeFormat('en-GB', {timeStyle: 'medium', hourCycle: 'h23'});

function LocalCommitTime({date}: {date: string}) {
  const value = new Date(date);
  const time = timeFormat.format(value);
  const day = [value.getFullYear(), value.getMonth() + 1, value.getDate()]
    .map(part => String(part).padStart(2, '0')).join('-');
  return <time dateTime={date} title={day + ' ' + time}>{time}</time>;
}

function byDay(commits: GitHubCommit[]) {
  const groups = new Map<string, GitHubCommit[]>();
  for (const commit of [...commits].sort((a, b) => Date.parse(a.date) - Date.parse(b.date))) {
    const date = dateFormat.format(new Date(commit.date));
    const group = groups.get(date);
    if (group) group.push(commit);
    else groups.set(date, [commit]);
  }
  return [...groups];
}

function CommitRow({commit, onSelect, onBrowse}: Omit<TimelineProps, 'commits'> & {commit: GitHubCommit}) {
  const [failed, setFailed] = useState(false);
  const [copy, setCopy] = useState<{ok: boolean}>();
  const {sha, message, author, avatar, date} = commit;
  const open = () => onSelect(sha);
  useEffect(() => {
    if (!copy) return;
    const timer = setTimeout(() => setCopy(undefined), 1500);
    return () => clearTimeout(timer);
  }, [copy]);

  return <div className="github-commit-row" data-panel-anchor>
    <div className="github-commit-body">
      <button className="github-commit-title" title={message} onClick={open}>{message || sha.slice(0, 7)}</button>
      <div className="github-commit-author">
        {avatar && !failed ? <img src={avatar} alt="" width={16} height={16} referrerPolicy="no-referrer"
          onError={() => setFailed(true)}/> : <Icon name="prAssigned" size={15}/>}
        <span className="github-commit-login" title={author}>{author}</span>
        <span className="github-commit-verb">committed at</span>
        <LocalCommitTime date={date}/>
      </div>
    </div>
    <button className="github-commit-sha" title={sha} onClick={open}>{sha.slice(0, 7)}</button>
    <button className="icon-button" title="Copy full SHA" aria-label="Copy full SHA"
      onClick={async () => setCopy({ok: await window.revu.copyText(sha).catch(() => false)})}>
      <Icon name={copy?.ok ? 'check' : 'prCopySha'} size={15}/>
    </button>
    {copy && !copy.ok && <span role="alert">Copy failed</span>}
    <button className="icon-button" title="Browse changed files (Alt+click to browse the repository at this point)"
      aria-label="Browse changed files" onClick={event => event.altKey ? onBrowse(sha) : open()}>
      <Icon name="prBrowse" size={16}/>
    </button>
  </div>;
}

export default function GitHubCommitTimeline({commits, ...props}: TimelineProps) {
  const groups = useMemo(() => byDay(commits), [commits]);
  return <div className="github-timeline">
    {groups.map(([date, items]) => <section key={date}>
      <div className="github-commit-day"><Icon name="prCommitMark" size={15}/>Commits on {date}</div>
      <div className="github-commit-group">
        {items.map(commit => <CommitRow key={commit.sha} {...props} commit={commit}/>)}
      </div>
    </section>)}
  </div>;
}
