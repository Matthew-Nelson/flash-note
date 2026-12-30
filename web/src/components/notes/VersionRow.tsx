'use client';

import { useState } from 'react';

import type { NoteVersionWithSection } from '@/lib/types';

interface VersionRowProps {
  version: NoteVersionWithSection;
  isCurrent: boolean;
}

const SOURCE_LABEL: Record<NoteVersionWithSection['source'], string> = {
  generated: 'GENERATED',
  manual: 'MANUAL EDIT',
  magic_edit: 'MAGIC EDIT',
};

function formatRelativeTime(date: Date): string {
  const now = Date.now();
  const then = new Date(date).getTime();
  const diffSec = Math.round((now - then) / 1000);
  if (diffSec < 60) return 'just now';
  const mins = Math.round(diffSec / 60);
  if (mins < 60) return `${mins}m ago`;
  const hours = Math.round(mins / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.round(hours / 24);
  if (days < 30) return `${days}d ago`;
  return new Date(date).toLocaleDateString();
}

/**
 * VersionRow — single row in the VersionHistory disclosure.
 *
 * Renders version number + source badge (GENERATED / MANUAL EDIT) + relative
 * timestamp (absolute on hover via `title`) + second-level disclosure button
 * to reveal the full content text.
 */
export function VersionRow({ version, isCurrent }: VersionRowProps) {
  const [expanded, setExpanded] = useState(false);

  const createdAt = new Date(version.createdAt);
  const absolute = createdAt.toLocaleString();

  return (
    <li className="text-fn-sm">
      <div className="flex flex-wrap items-center gap-x-2 sm:grid sm:grid-cols-[9rem_8rem_minmax(0,1fr)_auto]">
        <span className="font-medium">
          Version {version.version}
          {isCurrent && (
            <span className="text-fn-text-secondary ml-1">(current)</span>
          )}
        </span>
        <span
          className={`justify-self-start rounded-fn-sm px-1.5 text-fn-2xs font-semibold uppercase tracking-wider ${
            version.source === 'generated'
              ? 'bg-fn-bg-secondary text-fn-text-secondary border border-fn-border'
              : 'bg-fn-primary-light text-fn-primary border border-fn-border'
          }`}
          aria-label={`Source: ${SOURCE_LABEL[version.source]}`}
        >
          {SOURCE_LABEL[version.source]}
        </span>
        <span className="text-fn-text-secondary" title={absolute}>
          {formatRelativeTime(createdAt)}
        </span>
        <button
          type="button"
          onClick={() => setExpanded((v) => !v)}
          aria-expanded={expanded}
          className="ml-auto min-h-fn-control [--fn-control-h:var(--fn-control-h-sm)] text-fn-primary hover:underline"
        >
          {expanded ? 'Hide content' : 'Show content'}
        </button>
      </div>
      {expanded && (
        <pre className="mb-2 whitespace-pre-wrap break-words font-sans text-fn-sm leading-relaxed bg-fn-bg-secondary p-2 rounded-fn-sm border border-fn-border">
          {version.content}
        </pre>
      )}
    </li>
  );
}
