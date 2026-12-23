'use client';

import 'katex/dist/katex.min.css';
import Link from 'next/link';
import { useMemo } from 'react';
import ReactMarkdown, { type Components } from 'react-markdown';
import remarkGfm from 'remark-gfm';
import remarkMath from 'remark-math';
import rehypeKatex from 'rehype-katex';
import type { ChatMessageSource } from '@/lib/chatHistory';
import {
  buildSourceLookup,
  getCrossDocHref,
  normalizeMathDelimiters,
  parseCitationHref,
  sanitizeHref,
  transformCitationNodes,
  type MdastNode,
} from '@/lib/assistantMarkdown';

interface AssistantMarkdownProps {
  content: string;
  sources?: ChatMessageSource[];
  documentFilename?: string | null;
  roomId?: string;
  onCitationClick?: (page: number) => void;
  readOnlyShare?: boolean;
}

export default function AssistantMarkdown({
  content,
  sources,
  documentFilename,
  roomId,
  onCitationClick,
  readOnlyShare = false,
}: AssistantMarkdownProps) {
  const normalizedContent = useMemo(() => normalizeMathDelimiters(content), [content]);
  const sourceLookup = useMemo(() => buildSourceLookup(sources), [sources]);

  const remarkCitationChips = useMemo(() => {
    const knownIds = new Set(sourceLookup.keys());
    return () => (tree: MdastNode) => {
      transformCitationNodes(tree, knownIds);
    };
  }, [sourceLookup]);

  const components = useMemo<Components>(() => ({
    h1: ({ children }) => <h1 className="text-base font-semibold text-[#ececec] mt-3 mb-1.5 first:mt-0">{children}</h1>,
    h2: ({ children }) => <h2 className="text-[15px] font-semibold text-[#ececec] mt-3 mb-1.5 first:mt-0">{children}</h2>,
    h3: ({ children }) => <h3 className="text-sm font-semibold text-[#ececec] mt-2.5 mb-1 first:mt-0">{children}</h3>,
    h4: ({ children }) => <h4 className="text-sm font-medium text-[#ececec] mt-2 mb-1 first:mt-0">{children}</h4>,
    p: ({ children }) => <p className="text-[14px] leading-relaxed text-[#ececec] my-1.5 first:mt-0 last:mb-0">{children}</p>,
    strong: ({ children }) => <strong className="font-semibold text-white">{children}</strong>,
    em: ({ children }) => <em className="italic text-[#ececec]">{children}</em>,
    ul: ({ children }) => <ul className="list-disc pl-5 my-1.5 space-y-1 text-[14px] text-[#ececec]">{children}</ul>,
    ol: ({ children }) => <ol className="list-decimal pl-5 my-1.5 space-y-1 text-[14px] text-[#ececec]">{children}</ol>,
    li: ({ children }) => <li className="leading-relaxed">{children}</li>,
    blockquote: ({ children }) => (
      <blockquote className="border-l-2 border-white/25 pl-3 my-2 text-[#b4b4b4] italic">
        {children}
      </blockquote>
    ),
    hr: () => <hr className="my-3 border-white/10" />,
    table: ({ children }) => (
      <div className="my-2.5 overflow-x-auto rounded-lg border border-white/10">
        <table className="w-full border-collapse text-left text-xs text-[#ececec]">{children}</table>
      </div>
    ),
    thead: ({ children }) => <thead className="bg-[#171717] text-[#b4b4b4]">{children}</thead>,
    tbody: ({ children }) => <tbody className="divide-y divide-white/10 bg-[#262626]">{children}</tbody>,
    tr: ({ children }) => <tr className="divide-x divide-white/10">{children}</tr>,
    th: ({ children }) => <th className="px-3 py-2 font-medium whitespace-nowrap">{children}</th>,
    td: ({ children }) => <td className="px-3 py-2 align-top">{children}</td>,
    pre: ({ children }) => (
      <pre className="my-2.5 overflow-x-auto rounded-xl bg-[#171717] border border-white/10 p-3 text-[12.5px] leading-relaxed font-mono text-[#ececec]">
        {children}
      </pre>
    ),
    code: ({ className, children }) => {
      const isBlock = typeof className === 'string' && /language-/.test(className);
      if (isBlock) {
        return <code className={className}>{children}</code>;
      }
      return (
        <code className="rounded bg-[#2f2f2f] px-1.5 py-0.5 text-[12.5px] font-mono text-[#ececec]">
          {children}
        </code>
      );
    },
    // Block arbitrary raw/external markdown images for safety.
    img: () => null,
    a: ({ href, children }) => {
      const citationId = parseCitationHref(href);
      if (citationId) {
        const source = sourceLookup.get(citationId);
        const page = source?.pageNumber;
        if (!source || !page) {
          return <span className="text-xs text-[#8e8e8e]">[{citationId}]</span>;
        }
        const isOtherFile = !!source.filename && source.filename !== documentFilename;
        const crossDocHref = getCrossDocHref(source, documentFilename, roomId, readOnlyShare);
        const title = isOtherFile
          ? `${source.documentTitle || source.filename} · Page ${page}`
          : `Jump to Page ${page}`;

        if (crossDocHref) {
          return (
            <Link
              href={crossDocHref}
              title={title}
              aria-label={`Citation ${citationId}: ${title}`}
              className="inline-flex items-center align-baseline mx-0.5 px-1.5 py-0 rounded-md bg-[#2f2f2f] hover:bg-[#3a3a3a] border border-white/15 text-[11px] font-medium text-[#93c5fd] hover:text-[#bfdbfe] leading-5 no-underline transition-colors"
            >
              {citationId}
            </Link>
          );
        }

        if (isOtherFile) {
          return (
            <span
              title={`${source.documentTitle || source.filename} · Page ${page}`}
              className="inline-flex items-center align-baseline mx-0.5 px-1.5 py-0 rounded-md bg-[#2f2f2f] border border-white/10 text-[11px] font-medium text-amber-300/90 leading-5"
            >
              {citationId}
            </span>
          );
        }

        if (!onCitationClick) {
          return (
            <span
              title={`Page ${page}`}
              className="inline-flex items-center align-baseline mx-0.5 px-1.5 py-0 rounded-md bg-[#2f2f2f] border border-white/15 text-[11px] font-medium text-[#b4b4b4] leading-5"
            >
              {citationId}
            </span>
          );
        }

        return (
          <button
            type="button"
            onClick={() => onCitationClick(page)}
            title={title}
            aria-label={`Citation ${citationId}: ${title}`}
            className="inline-flex items-center align-baseline mx-0.5 px-1.5 py-0 rounded-md bg-[#2f2f2f] hover:bg-[#3a3a3a] border border-white/15 text-[11px] font-medium text-[#10a37f] hover:text-[#34d399] leading-5 cursor-pointer transition-colors"
          >
            {citationId}
          </button>
        );
      }

      const safeHref = sanitizeHref(href);
      if (!safeHref) {
        return <span>{children}</span>;
      }

      const isExternal = safeHref.startsWith('http://') || safeHref.startsWith('https://');
      return (
        <a
          href={safeHref}
          target={isExternal ? '_blank' : undefined}
          rel={isExternal ? 'noopener noreferrer' : undefined}
          className="text-[#60a5fa] hover:text-[#93c5fd] underline underline-offset-2"
        >
          {children}
        </a>
      );
    },
  }), [sourceLookup, documentFilename, roomId, onCitationClick, readOnlyShare]);

  return (
    <div className="min-w-0 max-w-full break-words [&_.katex-display]:overflow-x-auto [&_.katex-display]:py-1 [&_.katex]:text-[#ececec]">
      <ReactMarkdown
        skipHtml
        remarkPlugins={[remarkGfm, remarkMath, remarkCitationChips]}
        rehypePlugins={[[rehypeKatex, { throwOnError: false, strict: 'ignore' }]]}
        urlTransform={(url) => (parseCitationHref(url) ? url : (sanitizeHref(url) ?? ''))}
        components={components}
      >
        {normalizedContent}
      </ReactMarkdown>
    </div>
  );
}
