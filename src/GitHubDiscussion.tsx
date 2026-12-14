import {useEffect, useLayoutEffect, useRef, useState} from 'react';
import {createPortal} from 'react-dom';
import type {CommentAction, CommentMode, CommentTarget, PendingReview, ReviewComment, ReviewThread} from '../shared/githubChanges';
import type {ChangeNotice} from './githubChangesData';
import {discussionTitle, threadLineRange} from './githubDiscussionLayout';
import useGitHubDiscussionPosition from './useGitHubDiscussionPosition';
import {ChangeAlert} from './GitHubReviewActions';
import Icon from './Icon';
import MarkdownContent from './MarkdownContent';
import './GitHubDiscussion.css';

interface Props {
  anchor: HTMLElement;
  placement: 'side' | 'line';
  target: CommentTarget;
  threads: ReviewThread[];
  focusId?: string;
  compose: boolean;
  canCreate: boolean;
  pending?: PendingReview | null;
  pendingError?: ChangeNotice;
  prAuthor: string;
  onAction: (action: CommentAction) => Promise<ChangeNotice | undefined>;
  onClose: () => void;
  onJump?: (thread: ReviewThread) => void;
  manageAccess: () => void;
}

type Editor =
  | {kind: 'new'}
  | {kind: 'reply'; threadId: string}
  | {kind: 'edit' | 'delete'; comment: ReviewComment};

interface Controls {
  busy: boolean;
  editor?: Editor;
  select: (editor?: Editor) => void;
  send: (action: CommentAction) => void;
  menu?: string;
  showMenu: (id?: string) => void;
}

function CommentEditor({editor, busy, send, cancel, pending, unavailable, target, draft}: {
  editor: Editor; busy: boolean; send: Controls['send']; cancel: () => void;
  pending?: PendingReview | null; unavailable: boolean; target: CommentTarget; draft: React.RefObject<string>;
}) {
  const [body, setBody] = useState(draft.current);
  const disabled = busy || !body.trim() || unavailable;
  const reply = editor.kind === 'reply';
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    ref.current?.querySelector('textarea')?.focus({preventScroll: true});
    ref.current?.scrollIntoView({block: 'nearest'});
  }, []);
  const add = (mode: CommentMode) => {
    if (reply) send({kind: 'reply', threadId: editor.threadId, mode, body});
    else if (editor.kind === 'new') send({kind: 'new', target, mode, body});
  };
  const cancelButton = <button type="button" disabled={busy} onClick={cancel}>Cancel</button>;

  if (editor.kind === 'delete') return <div className="github-discussion-controls" ref={ref}>
    <strong>Delete this comment?</strong>{cancelButton}
    <button type="button" className="github-discussion-danger" disabled={busy || unavailable}
      onClick={() => send({kind: 'delete', commentId: editor.comment.id})}>Delete</button>
  </div>;

  return <div className="github-discussion-editor" ref={ref}>
    <textarea aria-label={reply ? 'Reply' : editor.kind === 'edit' ? 'Edit comment' : 'Comment'}
      rows={3} readOnly={busy} placeholder={reply ? 'Reply…' : 'Leave a comment'}
      value={body} onChange={event => { draft.current = event.currentTarget.value; setBody(draft.current); }}/>
    <div className="github-discussion-controls">
      {cancelButton}
      {editor.kind === 'edit'
        ? <button type="button" className="github-review-button" disabled={disabled}
            onClick={() => send({kind: 'edit', commentId: editor.comment.id, body})}>Update comment</button>
        : pending === undefined ? <span>{!unavailable && 'Loading pending review…'}</span>
        : pending ? <button type="button" className="github-review-button" disabled={disabled}
            onClick={() => add('pending')}>Add review comment</button>
        : <>
            <button type="button" disabled={disabled} onClick={() => add('single')}>Add single comment</button>
            <button type="button" className="github-review-button" disabled={disabled}
              onClick={() => add('start')}>Start a review</button>
          </>}
    </div>
  </div>;
}

const localTime = new Intl.DateTimeFormat('sv-SE', {dateStyle: 'short', timeStyle: 'medium'});

function CommentHeader({comment, prAuthor, controls}: {
  comment: ReviewComment;
  prAuthor: string;
  controls: Controls;
}) {
  const {avatar, author, date, association, pending, canEdit, canDelete, id} = comment;
  const [failed, setFailed] = useState(false);
  const visible = controls.menu === id;
  return <header className="github-discussion-byline">
    {avatar && !failed ? <img src={avatar} alt="" width={20} height={20} referrerPolicy="no-referrer"
      onError={() => setFailed(true)}/> : <Icon name="prAssigned" size={18}/>}
    <strong>{author}</strong>
    {association?.toUpperCase() === 'OWNER' && <span className="github-discussion-badge">Owner</span>}
    {author.toLowerCase() === prAuthor.toLowerCase() && <span className="github-discussion-badge">Author</span>}
    {pending && <span className="github-discussion-badge" data-pending>Pending</span>}
    {Number.isFinite(Date.parse(date)) && <time dateTime={date}>{localTime.format(new Date(date))}</time>}
    {(canEdit || canDelete) && <div className="github-discussion-more">
      <button type="button" className="icon-button" aria-label="Comment options" aria-expanded={visible}
        disabled={!!controls.editor || controls.busy} onClick={() => controls.showMenu(visible ? undefined : id)}>
        <Icon name="more" size={16}/>
      </button>
      {visible && <div>
        {canEdit && <button type="button" onClick={() => controls.select({kind: 'edit', comment})}>Edit</button>}
        {canDelete && <button type="button" onClick={() => controls.select({kind: 'delete', comment})}>Delete</button>}
      </div>}
    </div>}
  </header>;
}

function Thread({thread, focus, controls, prAuthor, form, onJump}: {
  thread: ReviewThread;
  focus: boolean;
  controls: Controls;
  prAuthor: string;
  form: React.ReactNode;
  onJump?: Props['onJump'];
}) {
  const {id, resolved, outdated, canReply} = thread;
  const canResolve = resolved ? thread.canUnresolve : thread.canResolve;
  const [expanded, setExpanded] = useState(focus || !(resolved || outdated));
  const ref = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    if (focus && !onJump) ref.current?.scrollIntoView({block: 'start'});
  }, [focus, onJump]);
  const {editor, busy} = controls;
  const locked = !!editor || busy;
  const replying = editor?.kind === 'reply' && editor.threadId === id;
  const range = threadLineRange(thread);
  const jump = onJump && !thread.fileLevel ? () => onJump(thread) : undefined;
  const jumpFromBody = jump && !locked ? (event: React.MouseEvent<HTMLDivElement>) => {
    if (event.defaultPrevented || (event.target as Element).closest('a, button, input, textarea, select, [role="button"]')) return;
    const selection = event.currentTarget.ownerDocument.getSelection();
    if (selection && !selection.isCollapsed && selection.containsNode(event.currentTarget, true)) return;
    jump();
  } : undefined;
  const comments: ReviewComment[] = thread.comments?.length ? thread.comments
    : [{...thread, pending: false, canEdit: false, canDelete: false}];
  return <section className="github-discussion-thread" ref={ref} data-focused={focus}>
    {(resolved || outdated || jump) && <div className="github-discussion-location">
      {jump && <button type="button" className="github-discussion-jump" disabled={locked}
        title="Go to discussion" onClick={jump}>
        {range ? 'L' + range : 'View discussion'}
      </button>}
      {(resolved || outdated) && <button type="button" className="github-discussion-summary" aria-expanded={expanded}
        disabled={locked} onClick={() => setExpanded(!expanded)}>
        {thread.fileLevel && <span className="github-discussion-filename" title={thread.path}>
          {thread.path.split('/').at(-1)}
        </span>}
        {resolved && <span className="github-discussion-resolved">Resolved</span>}
        {outdated && <span className="github-discussion-badge">Outdated</span>}
        <Icon name={expanded ? 'down' : 'right'} size={12}/>
      </button>}
    </div>}
    {(expanded || !(resolved || outdated)) && <>
      {comments.map(comment => {
        const selected = (editor?.kind === 'edit' || editor?.kind === 'delete') && editor.comment.id === comment.id;
        return <article key={comment.id}>
          <CommentHeader comment={comment} prAuthor={prAuthor} controls={controls}/>
          {(!selected || editor.kind !== 'edit') && <div className={jumpFromBody && 'github-discussion-body-link'} onClick={jumpFromBody}>
            <MarkdownContent text={comment.body}/>
          </div>}
          {selected && form}
        </article>;
      })}
      {replying ? form : (canReply || canResolve) && <div className="github-discussion-controls">
        {canReply && <button type="button" className="github-discussion-reply" disabled={locked}
          onClick={() => controls.select({kind: 'reply', threadId: id})}>Reply…</button>}
        {canResolve && <button type="button" disabled={locked}
          onClick={() => controls.send({kind: 'resolve', threadId: id, resolved: !resolved})}>
          {resolved ? 'Unresolve conversation' : 'Resolve conversation'}
        </button>}
      </div>}
    </>}
  </section>;
}

export default function GitHubDiscussion({anchor, placement, target, threads, focusId, compose, canCreate,
  pending, pendingError, prAuthor, onAction, onClose, onJump, manageAccess}: Props) {
  const popup = useRef<HTMLElement>(null);
  const view = anchor.ownerDocument.defaultView ?? window;
  const {dragHandle, resizeHandle, canReset, resetPosition} = useGitHubDiscussionPosition({popup, anchor, placement, draggable: !!onJump});
  const [selectedId, setSelectedId] = useState<string>();
  const [editor, setEditor] = useState<Editor | undefined>(compose ? {kind: 'new'} : undefined);
  const [menu, showMenu] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<ChangeNotice>();
  const draft = useRef('');
  const creating = editor?.kind === 'new';
  const posting = creating || editor?.kind === 'reply';
  // A refresh may remove the discussion while a reply or edit is in progress.
  const missing = !!editor && !creating && !threads.some(thread => editor.kind === 'reply'
    ? thread.id === editor.threadId : thread.comments?.some(comment => comment.id === editor.comment.id));
  const title = discussionTitle(target, creating);
  const error = failure ?? (posting ? pendingError : undefined) ??
    (missing ? {message: 'This conversation is no longer available.'} : undefined);

  useEffect(() => {
    const outside = (event: PointerEvent) => {
      const target = event.target as Element;
      if (!popup.current?.contains(target) || !target.closest?.('.github-discussion-more')) showMenu(undefined);
      if (target.closest?.('.github-discussion, .github-file-comments, .pr-comment-glyph')) return;
      if (!editor && !busy && !event.composedPath().includes(anchor)) onClose();
    };
    const keydown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.isComposing) return;
      const top = (event.target as Element).closest?.('.github-discussion')
        ?? view.document.querySelector('.github-discussion[data-tree="true"]');
      if (top && top !== popup.current) return;
      if (menu) showMenu(undefined);
      else if (!editor && !busy) onClose();
    };
    view.addEventListener('pointerdown', outside);
    view.addEventListener('keydown', keydown);
    return () => {
      view.removeEventListener('pointerdown', outside);
      view.removeEventListener('keydown', keydown);
    };
  }, [anchor, view, busy, editor, menu, onClose]);

  function select(next?: Editor) {
    showMenu(undefined);
    setFailure(undefined);
    draft.current = next?.kind === 'edit' ? next.comment.body : '';
    setEditor(next);
  }

  async function send(action: CommentAction) {
    if (busy) return;
    setBusy(true);
    setFailure(undefined);
    try {
      const result = await onAction(action);
      if (result) setFailure(result);
      else if (action.kind === 'new') {
        if (popup.current) onClose();
      } else select();
    } catch {
      setFailure({message: 'Unable to update the conversation. Please try again.'});
    } finally {
      setBusy(false);
    }
  }

  const controls: Controls = {busy, editor, select, send, menu, showMenu};
  const form = editor && <CommentEditor editor={editor} busy={busy} send={send} target={target}
    pending={pending} draft={draft} unavailable={missing || !!(posting && pendingError) || (creating && !canCreate)}
    cancel={() => creating ? onClose() : select()}/>;

  return createPortal(<section ref={popup} className="github-discussion" role="dialog"
    aria-label={title} aria-busy={busy} data-tree={!!onJump} data-app-scrollbars>
    <header className="github-discussion-heading">
      <strong title={target.path}>{title}</strong>
      {onJump && <div className="github-discussion-drag" {...dragHandle}/>}
      {!creating && canCreate && <button type="button" className="icon-button" title="New comment" aria-label="New comment"
        disabled={busy || !!editor} onClick={() => select({kind: 'new'})}>
        <Icon name="prComment" size={16}/>
      </button>}
      {onJump && <button type="button" className="icon-button" title="Reset position and size" aria-label="Reset position and size"
        disabled={!canReset} onClick={resetPosition}>
        <Icon name="reset" size={14}/>
      </button>}
      <button type="button" className="icon-button" aria-label="Close" disabled={busy} onClick={onClose}>
        <Icon name="close" size={14}/>
      </button>
    </header>
    {error && <ChangeAlert error={error} manageAccess={manageAccess}/>}
    <div className="github-discussion-scroll">
      {creating || missing ? form : threads.length ? threads.map(thread => <Thread key={thread.id} thread={thread}
        focus={thread.id === (onJump ? selectedId : focusId)} controls={controls} prAuthor={prAuthor} form={form}
        onJump={onJump && (item => { setSelectedId(item.id); onJump(item); })}/>)
        : <div role="status">No conversations</div>}
    </div>
    {onJump && <div className="github-discussion-resize" {...resizeHandle}/>}
  </section>, anchor.ownerDocument.body);
}
