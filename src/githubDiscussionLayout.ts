import type {CommentTarget, ReviewThread} from '../shared/githubChanges';

export function discussionTitle(target: CommentTarget, compose: boolean) {
  const {path, startLine, line} = target;
  const file = path.split('/').at(-1) || path;
  const subject = !line ? file : startLine && startLine !== line ? 'lines ' + startLine + '–' + line : 'line ' + line;
  if (compose) return 'Comment on ' + subject;
  return line ? subject[0].toUpperCase() + subject.slice(1) : file;
}

export function threadLineRange(thread: ReviewThread) {
  const original = !thread.line || (thread.outdated && !!thread.originalLine);
  const line = original ? thread.originalLine : thread.line;
  const start = original ? thread.originalStartLine : thread.startLine;
  if (thread.fileLevel || !line) return;
  return (start && start !== line ? start + '–' : '') + line;
}

export function threadLocation(thread: ReviewThread) {
  const range = threadLineRange(thread);
  return range ? thread.path + ':' + range : thread.path;
}

export interface DiscussionPoint {
  left: number;
  top: number;
}

export type DiscussionSize = Pick<DOMRect, 'width' | 'height'>;
export interface DiscussionLayout extends DiscussionPoint {
  size?: DiscussionSize;
}

export function parseDiscussionPosition(raw: string | null): DiscussionLayout | undefined {
  if (!raw) return;
  try {
    const value = JSON.parse(raw);
    if (Number.isFinite(value?.left) && Number.isFinite(value?.top)) {
      const layout: DiscussionLayout = {left: value.left, top: value.top};
      const size = value.size;
      if (Number.isFinite(size?.width) && size.width > 0 && Number.isFinite(size?.height) && size.height > 0) {
        layout.size = {width: size.width, height: size.height};
      }
      return layout;
    }
  } catch {
    // An invalid saved position falls back to the anchor.
  }
}

const gap = 8;

// While dragging, only the space to the right and below the fixed corner is available.
// When restoring, use the whole viewport and let the position adjust independently.
export function clampDiscussionSize(size: DiscussionSize, width: number, height: number, origin?: DiscussionPoint): DiscussionSize {
  return {
    width: Math.max(0, Math.min(Math.max(360, size.width), width - (origin?.left ?? gap) - gap)),
    height: Math.max(0, Math.min(Math.max(180, size.height), height - (origin?.top ?? gap) - gap))
  };
}

export function clampDiscussionPosition(point: DiscussionPoint, box: Pick<DOMRect, 'width' | 'height'>,
  width: number, height: number): DiscussionPoint {
  const clamp = (value: number, max: number) => Math.max(gap, Math.min(value, max - gap));
  return {left: clamp(point.left, width - box.width), top: clamp(point.top, height - box.height)};
}

export function discussionPosition(anchor: Pick<DOMRect, 'top' | 'right' | 'bottom' | 'left'>,
  box: Pick<DOMRect, 'width' | 'height'>, placement: 'side' | 'line', width: number, height: number) {
  let left = anchor.left;
  let top = anchor.top;
  if (placement === 'side') {
    left = anchor.right + gap;
    const other = anchor.left - box.width - gap;
    if (left + box.width > width - gap && other >= gap) left = other;
  } else {
    top = anchor.bottom + gap;
    if (top + box.height > height - gap && anchor.top > height - anchor.bottom) {
      top = anchor.top - box.height - gap;
    }
  }
  return clampDiscussionPosition({left, top}, box, width, height);
}
