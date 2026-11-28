import {useEffect, useState} from 'react';
import {gitCommitPageSize, type GitCommit} from '../shared/gitStatus';
import {gitErrorText} from './GitDialog';
import './GitHistory.css';

interface HistoryPage {
  items: GitCommit[];
  more: boolean;
}

const formatDate = new Intl.DateTimeFormat(undefined, {dateStyle: 'short', timeStyle: 'short'});
function commitDate(iso: string) {
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? iso : formatDate.format(date);
}

// Retire history-preview.html when the full History graph replaces this commit list.
export default function GitHistory({projectId, selectedSha, refreshKey}:{
  projectId: string;
  selectedSha?: string | null;
  refreshKey: number;
}) {
  const [page, setPage] = useState<HistoryPage | null>(null);
  const [selection, setSelection] = useState(selectedSha);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState('');
  const [retry, setRetry] = useState(0);

  useEffect(() => setSelection(selectedSha), [selectedSha]);
  useEffect(() => {
    let active = true;
    void window.revu.git.commits(projectId).then(items => {
      if (!active) return;
      setError('');
      setPage(current => {
        // Keep already loaded pages and the scroll position when unrelated files change.
        if (current && current.items.length > items.length && items.length === gitCommitPageSize &&
            items.every((item, i) => current.items[i].sha === item.sha)) return current;
        return {items, more: items.length === gitCommitPageSize};
      });
    }).catch(reason => {if (active) setError(gitErrorText(reason));});
    return () => {active = false;};
  }, [projectId, refreshKey, retry]);

  async function loadMore() {
    if (!page || loadingMore) return;
    setLoadingMore(true);
    try {
      // Include the last visible entry so a concurrent change to HEAD cannot splice two different histories.
      const next = await window.revu.git.commits(projectId, page.items.length - 1);
      if (next[0]?.sha !== page.items.at(-1)?.sha) {
        setRetry(value => value + 1);
        return;
      }
      setPage(current => {
        if (current?.items[0]?.sha !== page.items[0]?.sha || current?.items.length !== page.items.length) return current;
        return {items: [...current.items, ...next.slice(1)], more: next.length === gitCommitPageSize};
      });
      setError('');
    } catch (reason) {
      setError(gitErrorText(reason));
    } finally {
      setLoadingMore(false);
    }
  }

  const selected = page?.items.some(item => item.sha === selection) ? selection : page?.items[0]?.sha;
  return <div className="git-commit-history" aria-label="Commit history" data-panel-scroll>
    {error && <p className="git-error" role="alert">{error} <button onClick={() => setRetry(value => value + 1)}>Retry</button></p>}
    {!error && !page && <p className="git-empty">Loading commits…</p>}
    {!error && page?.items.length === 0 && <p className="git-empty">No commits yet</p>}
    {page?.items.map(commit => <button key={commit.sha} className="git-commit-row"
      data-sha={commit.sha} aria-pressed={commit.sha === selected} onClick={() => setSelection(commit.sha)}>
      <span className="git-commit-subject" title={commit.subject}>{commit.subject}</span>
      <code title={commit.sha}>{commit.shortSha}</code>
      <span className="git-commit-author" title={commit.author}>{commit.author}</span>
      <time dateTime={commit.date} title={commit.date}>{commitDate(commit.date)}</time>
    </button>)}
    {page?.more && <button className="git-more-commits" disabled={loadingMore} onClick={() => void loadMore()}>
      {loadingMore ? 'Loading commits…' : 'Load more'}
    </button>}
  </div>;
}
