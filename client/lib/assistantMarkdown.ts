import type { ChatMessageSource, DebateMessageData } from './chatHistory.ts';

export const CITATION_URL_PREFIX = '#docubrain-cite-';
const CITATION_HREF_RE = /^#docubrain-cite-(S[1-9]\d*)$/;
const CITATION_MARKER_RE = /\[(S[1-9]\d*(?:\s*[,;]\s*S[1-9]\d*)*)\]/g;
const SKIP_NODE_TYPES = new Set([
  'code',
  'inlineCode',
  'math',
  'inlineMath',
  'link',
  'linkReference',
  'definition',
  'html',
]);

export interface MdastNode {
  type: string;
  value?: string;
  url?: string;
  children?: MdastNode[];
}

export function parseCitationHref(href: string | undefined): string | null {
  if (!href) return null;
  const match = CITATION_HREF_RE.exec(href);
  return match ? match[1] : null;
}

export function sanitizeHref(rawUrl: string | undefined): string | undefined {
  if (typeof rawUrl !== 'string') return undefined;
  // Strip ASCII control characters and surrounding whitespace before checking scheme.
  const cleaned = rawUrl.replace(/[\u0000-\u001f\u007f]+/g, '').trim();
  if (!cleaned) return undefined;
  if (cleaned.startsWith('#')) return cleaned;
  // Disallow protocol-relative URLs like //evil.example
  if (cleaned.startsWith('//')) return undefined;

  try {
    const parsed = new URL(cleaned);
    if (parsed.protocol === 'http:' || parsed.protocol === 'https:' || parsed.protocol === 'mailto:') {
      return cleaned;
    }
    return undefined;
  } catch {
    return undefined;
  }
}

export function normalizeMathDelimiters(markdown: string): string {
  // Split into fenced code blocks, inline code spans, and plain text segments
  // so code examples containing \( or \[ are left untouched.
  const segments = markdown.split(/(```[\s\S]*?```|~~~[\s\S]*?~~~|`[^`\n]*`)/g);
  return segments
    .map((segment, index) => {
      if (index % 2 === 1) return segment;
      return segment
        .replace(/\\\[([\s\S]+?)\\\]/g, (_match, expr: string) => `\n$$\n${expr.trim()}\n$$\n`)
        .replace(/\\\(([^\n]+?)\\\)/g, (_match, expr: string) => `$${expr.trim()}$`);
    })
    .join('');
}

export function extractReferencedCitationIds(texts: Array<string | undefined>): Set<string> {
  const referenced = new Set<string>();
  for (const text of texts) {
    if (!text) continue;
    for (const match of text.matchAll(CITATION_MARKER_RE)) {
      for (const id of match[1].split(/\s*[,;]\s*/)) referenced.add(id);
    }
  }
  return referenced;
}

export function isValidPageNumber(page: number | undefined): page is number {
  return typeof page === 'number' && Number.isSafeInteger(page) && page >= 1;
}

export function buildSourceLookup(sources?: ChatMessageSource[]): Map<string, ChatMessageSource> {
  const lookup = new Map<string, ChatMessageSource>();
  if (!sources) return lookup;
  for (const source of sources) {
    if (source.citationId && isValidPageNumber(source.pageNumber) && !lookup.has(source.citationId)) {
      lookup.set(source.citationId, source);
    }
  }
  return lookup;
}

export function partitionSources(
  sources: ChatMessageSource[] | undefined,
  content?: string,
  debate?: DebateMessageData,
): { citedSources: ChatMessageSource[]; otherSources: ChatMessageSource[] } {
  const validSources = (sources ?? []).filter(source => isValidPageNumber(source.pageNumber));
  if (validSources.length === 0) {
    return { citedSources: [], otherSources: [] };
  }

  const referencedIds = extractReferencedCitationIds([
    content,
    debate?.advocate,
    debate?.critic,
    debate?.verdict,
  ]);
  const hasCitedFlag = validSources.some(source => typeof source.cited === 'boolean');

  const citedSources: ChatMessageSource[] = [];
  const otherSources: ChatMessageSource[] = [];

  for (const source of validSources) {
    const isExplicitlyCited = source.cited === true;
    const isReferencedInText = !!source.citationId && referencedIds.has(source.citationId);
    const isLegacyDefault = !hasCitedFlag && (!source.citationId || referencedIds.size === 0);

    if (isExplicitlyCited || isReferencedInText || isLegacyDefault) {
      citedSources.push(source);
    } else {
      otherSources.push(source);
    }
  }

  return { citedSources, otherSources };
}

export function transformCitationNodes(node: MdastNode, knownIds: Set<string>): void {
  if (!node.children || knownIds.size === 0 || SKIP_NODE_TYPES.has(node.type)) {
    return;
  }

  const nextChildren: MdastNode[] = [];
  for (const child of node.children) {
    if (child.type === 'text' && typeof child.value === 'string' && child.value.includes('[S')) {
      let lastIndex = 0;
      let changed = false;
      CITATION_MARKER_RE.lastIndex = 0;

      let match: RegExpExecArray | null;
      while ((match = CITATION_MARKER_RE.exec(child.value)) !== null) {
        const ids = match[1].split(/\s*[,;]\s*/);
        if (!ids.some(id => knownIds.has(id))) continue;
        changed = true;
        if (match.index > lastIndex) {
          nextChildren.push({ type: 'text', value: child.value.slice(lastIndex, match.index) });
        }
        ids.forEach((citationId, index) => {
          if (index > 0) nextChildren.push({ type: 'text', value: ' ' });
          nextChildren.push(knownIds.has(citationId) ? {
            type: 'link',
            url: `${CITATION_URL_PREFIX}${citationId}`,
            children: [{ type: 'text', value: citationId }],
          } : { type: 'text', value: `[${citationId}]` });
        });
        lastIndex = match.index + match[0].length;
      }

      if (!changed) {
        nextChildren.push(child);
      } else if (lastIndex < child.value.length) {
        nextChildren.push({ type: 'text', value: child.value.slice(lastIndex) });
      }
    } else {
      transformCitationNodes(child, knownIds);
      nextChildren.push(child);
    }
  }

  node.children = nextChildren;
}

export function getCrossDocHref(
  source: ChatMessageSource,
  documentFilename: string | null | undefined,
  roomId?: string,
  readOnlyShare?: boolean,
): string | null {
  if (readOnlyShare) return null;
  const isOtherFile = !!source.filename && source.filename !== documentFilename;
  if (!isOtherFile || !source.documentId || !source.filename || !isValidPageNumber(source.pageNumber)) {
    return null;
  }
  const params = new URLSearchParams({
    docId: source.documentId,
    file: source.filename,
    page: String(source.pageNumber),
    name: source.documentTitle || source.filename,
    ...(roomId ? { roomId } : {}),
  });
  return `/viewer?${params.toString()}`;
}
