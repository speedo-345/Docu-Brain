'use client';

export type CitationCheckLevel = 'supported' | 'partial' | 'unsupported' | 'unavailable';

export interface CitationCheckResult {
  status: CitationCheckLevel;
  issues: string[];
}

const STATUS_META: Record<
  CitationCheckLevel,
  { label: string; dot: string; text: string; border: string }
> = {
  supported: {
    label: 'Supported',
    dot: 'bg-emerald-400',
    text: 'text-emerald-300',
    border: 'border-emerald-500/25',
  },
  partial: {
    label: 'Partially supported',
    dot: 'bg-amber-400',
    text: 'text-amber-300',
    border: 'border-amber-500/25',
  },
  unsupported: {
    label: 'Unsupported',
    dot: 'bg-rose-400',
    text: 'text-rose-300',
    border: 'border-rose-500/25',
  },
  unavailable: {
    label: 'Check unavailable',
    dot: 'bg-[#8e8e8e]',
    text: 'text-[#b4b4b4]',
    border: 'border-white/10',
  },
};

export default function CitationCheckStatus({
  citationCheck,
}: {
  citationCheck?: CitationCheckResult | null;
}) {
  if (!citationCheck) return null;

  const meta = STATUS_META[citationCheck.status];
  if (!meta) return null;

  const issues = Array.isArray(citationCheck.issues)
    ? citationCheck.issues.filter((issue): issue is string => typeof issue === 'string' && issue.trim().length > 0)
    : [];

  return (
    <div
      role="status"
      aria-label={`Citation check: ${meta.label} (AI assessment, not proof)`}
      className={`mt-2 rounded-lg bg-[#2a2a2a] border ${meta.border} px-2.5 py-2 text-xs`}
    >
      <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
        <span aria-hidden="true" className={`w-1.5 h-1.5 rounded-full shrink-0 ${meta.dot}`} />
        <span className={`font-medium ${meta.text}`}>Citation check: {meta.label}</span>
        <span className="text-[11px] text-[#8e8e8e]">AI assessment, not proof</span>
      </div>
      {issues.length > 0 && (
        <ul className="mt-1.5 list-disc pl-4 space-y-0.5 text-[11px] text-[#b4b4b4]">
          {issues.map((issue, index) => (
            <li key={index} className="break-words">{issue}</li>
          ))}
        </ul>
      )}
    </div>
  );
}
