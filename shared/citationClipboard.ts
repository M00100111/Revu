import {isCitationSnapshot, references, referenceText, type DraftSelection} from './citations';

export interface CitationClipboard {
  version: 1;
  text: string;
  items: DraftSelection[];
  sourceRoot: string;
}

const citationMime = 'application/x-revu-citations+json';

export function writeCitationTransfer(data: DataTransfer, payload: CitationClipboard) {
  data.setData('text/plain', payload.text);
  if (payload.items.length) data.setData(citationMime, JSON.stringify(payload));
}

export function readCitationTransfer(data: DataTransfer): CitationClipboard | null {
  const encoded = data.getData(citationMime);
  if (!encoded) return null;
  try {
    const payload = JSON.parse(encoded);
    if (payload?.version !== 1 || typeof payload.sourceRoot !== 'string' || !payload.sourceRoot ||
        typeof payload.text !== 'string' || !Array.isArray(payload.items) || !payload.items.length) return null;
    // Windows clipboard consumers may normalize the plain-text flavor to CRLF.
    if (payload.text.replace(/\r\n/g,'\n') !== data.getData('text/plain').replace(/\r\n/g,'\n')) return null;
    const tokens = new Map(references(payload.text).map(ref => [ref.offset, ref]));
    let previousOffset = -1;
    for (const item of payload.items) {
      const offset = item?.offset;
      if (!Number.isSafeInteger(offset) || offset <= previousOffset || !isCitationSnapshot(item)) return null;
      const ref = tokens.get(offset);
      if (!ref || ref.raw !== referenceText(item.path, item)) return null;
      previousOffset = offset;
    }
    return payload;
  } catch {
    return null;
  }
}
