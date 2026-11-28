import {writeCitationTransfer, type CitationClipboard} from '../shared/citationClipboard';

// Use the same native copy event as Ctrl+C. Chromium publishes both flavors
// in one clipboard write and exposes the private flavor on a subsequent paste.
export function copyCitationClipboard(owner: Document, payload: CitationClipboard): boolean {
  let copied = false;
  function copy(event: ClipboardEvent) {
    if (!event.clipboardData) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    writeCitationTransfer(event.clipboardData, payload);
    copied = true;
  }
  owner.addEventListener('copy', copy, true);
  try {
    return owner.execCommand('copy') && copied;
  } finally {
    owner.removeEventListener('copy', copy, true);
  }
}
