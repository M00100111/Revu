import {useEffect, useState} from 'react';
import type {PullCommitPage} from '../shared/githubPullRequests';
import {allChanges, commitCountLabel, commitSelection, selectedSpan, sinceLastReview, type ChangeSelection} from './githubChangeRanges';
import {useReviewPopover} from './GitHubReviewActions';
import Icon from './Icon';
import {usePanelWindow} from './PanelPortal';

interface Props {
  data: PullCommitPage;
  selection: ChangeSelection;
  since: ReturnType<typeof sinceLastReview>;
  onSelect: (selection: ChangeSelection) => void;
}

const dateFormat = new Intl.DateTimeFormat('sv-SE', {dateStyle: 'short', timeStyle: 'medium'});

export default function GitHubChangeSelector({data, selection, since, onSelect}: Props) {
  const {trigger, popover, open, setOpen} = useReviewPopover();
  const panel = usePanelWindow();
  const [hover, setHover] = useState<number>();
  const [shift, setShift] = useState(false);
  const [origin, setOrigin] = useState<string>();
  const {commits, detail} = data;
  const span = selectedSpan(commits, selection, detail.baseSha);
  const anchor = selection.kind === 'range' ? selection.anchor : origin;
  const start = commits.findIndex(commit => commit.sha === anchor);
  const preview = shift && start >= 0 && hover !== undefined;
  const label = selection.kind === 'since' ? <>Since <span>last </span>review</> : span?.label ?? 'All changes';

  useEffect(() => {
    if (!open) return;
    const reset = () => { setShift(false); setOrigin(undefined); };
    const key = (event: KeyboardEvent) => {
      if (!event.shiftKey) return reset();
      setShift(true);
      if (hover !== undefined && !anchor) setOrigin(commits[hover]?.sha);
    };
    panel.addEventListener('keydown', key);
    panel.addEventListener('keyup', key);
    panel.addEventListener('blur', reset);
    return () => {
      panel.removeEventListener('keydown', key);
      panel.removeEventListener('keyup', key);
      panel.removeEventListener('blur', reset);
    };
  }, [panel, open, hover, anchor, commits]);

  function select(next: ChangeSelection) {
    setOpen(false);
    onSelect(next);
    trigger.current?.focus();
  }

  return <>
    <button type="button" ref={trigger} className="github-range-toggle" aria-haspopup="dialog" aria-expanded={open}
      onClick={event => { setHover(undefined); setOrigin(undefined); setShift(event.shiftKey); setOpen(!open); }}>
      <span>{label}</span><Icon name="down" size={11}/>
    </button>
    {open && <div ref={popover} className="github-review-popover github-range-menu" role="dialog" aria-label="Commits"
      data-panel-scroll>
      <header>Commits</header>
      <button type="button" aria-pressed={selection.kind === 'all'} onClick={() => select(allChanges)}>
        <strong>Show all changes</strong>
        <small>{commitCountLabel(detail.commitCount)}</small>
      </button>
      <button type="button" aria-pressed={selection.kind === 'since'} disabled={!since.comparison}
        onClick={() => select({kind: 'since'})}>
        <strong>Show changes since your last review</strong>
        <small>{since.label}</small>
      </button>
      <header>Select commit<small>Hold Shift + click to select a range</small></header>
      {commits.map(({sha, message, author, date}, index) => {
        const selected = !!span && index >= span.first && index <= span.last;
        const highlight = preview && index >= Math.min(start, hover) && index <= Math.max(start, hover);
        return <button type="button" key={sha} className="github-range-commit" aria-pressed={selected}
          data-anchor={selected && sha === anchor} data-preview={highlight}
          onMouseEnter={event => {
            setShift(event.shiftKey);
            if (event.shiftKey && !anchor) setOrigin(sha);
            setHover(index);
          }} onMouseLeave={() => setHover(undefined)}
          onClick={event => select(commitSelection(event.shiftKey && anchor ? anchor : sha, sha))}>
          <span><strong title={message}>{message || sha.slice(0, 7)}</strong><code>{sha.slice(0, 7)}</code></span>
          <small><span>{author}</span><time dateTime={date}>{dateFormat.format(new Date(date))}</time></small>
        </button>;
      })}
      {data.next && <div role="status">Loading commits…</div>}
    </div>}
  </>;
}
