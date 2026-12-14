import {useCallback, useLayoutEffect, useRef, useState, type PointerEvent, type RefObject} from 'react';
import {clampDiscussionPosition, clampDiscussionSize, discussionPosition, parseDiscussionPosition, type DiscussionLayout} from './githubDiscussionLayout';

interface Options {
  popup: RefObject<HTMLElement | null>;
  anchor: HTMLElement;
  placement: 'side' | 'line';
  draggable: boolean;
}

interface Drag {
  pointerId: number;
  x: number;
  y: number;
  origin: DOMRect;
  resize: boolean;
  previous?: DiscussionLayout;
  moved: boolean;
}

const storageKey = 'revu-github-discussion-position';

function remember(view: Window, point?: DiscussionLayout) {
  try {
    if (point) view.localStorage.setItem(storageKey, JSON.stringify(point));
    else view.localStorage.removeItem(storageKey);
  } catch {
    // The current popup still works when storage is unavailable.
  }
}

export default function useGitHubDiscussionPosition({popup, anchor, placement, draggable}: Options) {
  const view = anchor.ownerDocument.defaultView ?? window;
  const enabled = draggable && placement === 'side';
  const pinned = useRef<DiscussionLayout | undefined>(undefined);
  const [canReset, setCanReset] = useState(false);
  const lastAnchor = useRef<DOMRect | undefined>(undefined);
  const drag = useRef<Drag | undefined>(undefined);

  const place = useCallback(() => {
    const element = popup.current;
    if (!element) return;
    // A comparison change can temporarily remove the tree row while the popup stays open.
    if (anchor.isConnected) lastAnchor.current = anchor.getBoundingClientRect();
    const row = lastAnchor.current;
    if (!row) return;
    const {innerWidth: width, innerHeight: height} = view;
    const room = placement === 'line' ? Math.max(row.top, height - row.bottom) - 16 : height - 16;
    const size = pinned.current?.size;
    const boxSize = size && clampDiscussionSize(size, width, height, drag.current?.resize ? drag.current.origin : undefined);
    element.style.width = boxSize ? boxSize.width + 'px' : '';
    element.style.height = boxSize ? boxSize.height + 'px' : '';
    element.style.maxHeight = boxSize ? 'none' : Math.max(0, Math.min(480, height - 16, room)) + 'px';
    const box = element.getBoundingClientRect();
    // A smaller window or a growing reply should not overwrite the preferred position.
    const point = pinned.current ? clampDiscussionPosition(pinned.current, box, width, height)
      : discussionPosition(row, box, placement, width, height);
    element.style.left = point.left + 'px';
    element.style.top = point.top + 'px';
    return {...point, size: drag.current?.resize ? boxSize : size};
  }, [popup, anchor, placement, view]);

  useLayoutEffect(() => {
    try {
      pinned.current = enabled ? parseDiscussionPosition(view.localStorage.getItem(storageKey)) : undefined;
    } catch {
      pinned.current = undefined;
    }
    setCanReset(!!pinned.current);
    place();
    const follow = () => { if (!pinned.current) place(); };
    const observer = new view.ResizeObserver(place);
    observer.observe(popup.current!);
    observer.observe(anchor);
    anchor.addEventListener('github-diff-scroll', follow);
    view.addEventListener('resize', place);
    view.addEventListener('scroll', follow, true);
    return () => {
      drag.current = undefined;
      observer.disconnect();
      anchor.removeEventListener('github-diff-scroll', follow);
      view.removeEventListener('resize', place);
      view.removeEventListener('scroll', follow, true);
    };
  }, [anchor, popup, enabled, place, view]);

  function onPointerDown(event: PointerEvent<HTMLDivElement>, resize: boolean) {
    if (event.button !== 0 || drag.current || !popup.current) return;
    event.preventDefault();
    event.currentTarget.setPointerCapture(event.pointerId);
    drag.current = {pointerId: event.pointerId, x: event.clientX, y: event.clientY,
      origin: popup.current.getBoundingClientRect(), resize, previous: pinned.current, moved: false};
  }

  function onPointerMove(event: PointerEvent<HTMLDivElement>) {
    const start = drag.current;
    if (start?.pointerId !== event.pointerId) return;
    const dx = event.clientX - start.x;
    const dy = event.clientY - start.y;
    if (!start.moved && Math.max(Math.abs(dx), Math.abs(dy)) < 3) return;
    start.moved = true;
    const {left, top, width, height} = start.origin;
    pinned.current = start.resize
      ? {left, top, size: {width: width + dx, height: height + dy}}
      : {left: left + dx, top: top + dy, size: start.previous?.size};
    place();
  }

  function finish(event: PointerEvent<HTMLDivElement>) {
    const start = drag.current;
    if (start?.pointerId !== event.pointerId) return;
    const placed = start.moved && event.type === 'pointerup' ? place() : undefined;
    drag.current = undefined;
    if (!start.moved) return;
    if (placed) {
      pinned.current = placed;
      setCanReset(true);
      remember(view, placed);
    } else {
      pinned.current = start.previous;
      place();
    }
  }

  function resetPosition() {
    drag.current = undefined;
    pinned.current = undefined;
    setCanReset(false);
    remember(view);
    place();
  }

  const handle = (resize: boolean) => enabled ? {
    onPointerDown: (event: PointerEvent<HTMLDivElement>) => onPointerDown(event, resize),
    onPointerMove, onPointerUp: finish, onPointerCancel: finish, onLostPointerCapture: finish
  } : {};
  return {dragHandle: handle(false), resizeHandle: handle(true), canReset, resetPosition};
}
