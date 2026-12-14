export interface ContextRange {
  start: number;
  end: number;
  kind: 'local' | 'patch' | 'outside';
}

// Only unchanged lines between chunks come through here. The preview slices
// zero-based arrays, while the remote patch indexes lines starting at one.
export function previewContextRanges(start: number, end: number, patchLines?: ReadonlyMap<number, unknown>): ContextRange[] {
  if (start >= end) return [];
  if (!patchLines) return [{start, end, kind: 'local'}];

  const ranges: ContextRange[] = [];
  let from = start;
  while (from < end) {
    const included = patchLines.has(from + 1);
    let to = from + 1;
    while (to < end && patchLines.has(to + 1) === included) to++;
    ranges.push({start: from, end: to, kind: included ? 'patch' : 'outside'});
    from = to;
  }
  return ranges;
}
