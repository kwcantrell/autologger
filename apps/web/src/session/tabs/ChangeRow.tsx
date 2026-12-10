// One Agents tab change-log row: who changed what, with jump and undo. Presentational: the change
// feed owns the data and the undo, and the landing page mock renders the same row with sample data.

import type { Change, Via } from '@autologger/contract';
import { Undo2 } from 'lucide-react';
import type { ReactNode } from 'react';
import {
  type Column,
  FEED_CELL,
  FEED_CELL_TEXT,
  FEED_ROW,
  FEED_STACK_ROW,
  type FeedStack,
  JUMP_COLUMN,
  JumpButton,
} from '@/session/feed';
import { Badge } from '@/shared/components/ui/badge';
import { Button } from '@/shared/components/ui/button';
import { TableCell, TableRow } from '@/shared/components/ui/table';
import { cn, TOUCH_HIT } from '@/shared/lib/utils';
import { Tooltip } from '@/shared/ui/Tooltip';

const VIA_LABEL: Record<Via, string> = {
  web: 'web',
  mcp: 'agent',
  companion: 'companion',
  worker: 'worker',
  system: 'system',
};
const ENTITY_LABEL: Record<Change['entity'], string> = {
  event: 'event',
  topic: 'topic',
  transcript_segment: 'transcript',
  transcript_edit: 'transcript',
  session_speaker: 'speaker',
  stt_run: 'transcription',
  show_transcription: 'transcription settings',
  dashboard: 'dashboard',
  wiki_page: 'wiki page',
  category: 'category',
  session: 'session clock',
  audio_segment: 'recording',
};

export const CHANGE_COLUMNS: Column[] = [
  JUMP_COLUMN,
  { key: 'time', label: 'Time', className: 'w-24' },
  { key: 'who', label: 'Who', className: 'w-48' },
  { key: 'what', label: 'Change', className: 'w-36' },
  { key: 'summary', label: 'Summary' },
  { key: 'undo', label: 'Undo', className: 'w-28', srOnly: true },
];
/** FeedTable `stack` for ChangeRow: its meta columns need ~30rem, so it stacks below 48rem. */
export const CHANGE_STACK: FeedStack = 'wide';

const RTF = new Intl.RelativeTimeFormat(undefined, { numeric: 'auto', style: 'short' });
export function fmtRelative(iso: string, now: number): string {
  const s = Math.round((new Date(iso).getTime() - now) / 1000);
  const a = Math.abs(s);
  if (a < 45) return 'just now';
  if (a < 3600) return RTF.format(Math.round(s / 60), 'minute');
  if (a < 86_400) return RTF.format(Math.round(s / 3600), 'hour');
  if (a < 30 * 86_400) return RTF.format(Math.round(s / 86_400), 'day');
  return new Date(iso).toLocaleDateString(undefined, { dateStyle: 'medium' });
}

export function ChangeRow({
  change: c,
  now,
  sec,
  onJump,
  canWrite,
  busy,
  error,
  onUndo,
  context,
}: {
  change: Change;
  now: number;
  sec: number | null;
  onJump: (sec: number) => void;
  canWrite: boolean;
  busy: boolean;
  error: string | undefined;
  onUndo: () => void;
  /** Where the change happened (the show change log names the session or wiki page). */
  context?: ReactNode;
}) {
  // The MCP client of an agent's change, or the device name of a Companion one.
  const client = c.via === 'mcp' || c.via === 'companion' ? c.clientName : null;
  return (
    // Stacked: time, change kind and undo on the meta line, then who, then the summary.
    <TableRow
      className={cn(
        FEED_ROW,
        FEED_STACK_ROW.wide,
        '@max-3xl/feed:grid-cols-[2rem_auto_minmax(0,1fr)_auto]',
        c.revertedAt && 'opacity-60',
      )}
    >
      <TableCell
        className={cn(
          FEED_CELL,
          'w-8 @max-3xl/feed:col-start-1 @max-3xl/feed:row-span-3 @max-3xl/feed:row-start-1 @max-3xl/feed:self-start',
        )}
      >
        <JumpButton sec={sec} label={c.summary} onJump={onJump} />
      </TableCell>
      <TableCell
        className={cn(
          FEED_CELL,
          'whitespace-nowrap text-si-muted tabular-nums @max-3xl/feed:col-start-2 @max-3xl/feed:row-start-1',
        )}
      >
        <time dateTime={c.at} title={c.at}>
          {fmtRelative(c.at, now)}
        </time>
      </TableCell>
      <TableCell
        className={cn(
          FEED_CELL,
          FEED_CELL_TEXT,
          '@max-3xl/feed:col-[2/-1] @max-3xl/feed:row-start-2',
        )}
      >
        {/* The client is a name the agent or device chose: plain muted text, not an accent badge
            (the accent is for primary, selection, focus and ignition). In the table it takes its
            own line under the name; stacked, it follows the name on the same line. */}
        <div className="flex min-w-0 flex-wrap items-center gap-x-1.5">
          <span className="min-w-0 truncate font-semibold">{c.actor?.name ?? 'System'}</span>
          <Badge variant="outline" size="sm" className="shrink-0">
            {VIA_LABEL[c.via]}
          </Badge>
          {client && (
            <span
              className="max-w-[12rem] basis-full truncate text-[0.72rem] text-si-muted @max-3xl/feed:max-w-full @max-3xl/feed:basis-auto"
              title={`${c.via === 'mcp' ? 'MCP client' : 'Companion device'}: ${client}`}
            >
              {client}
            </span>
          )}
        </div>
      </TableCell>
      <TableCell
        className={cn(
          FEED_CELL,
          'whitespace-nowrap text-si-muted @max-3xl/feed:col-start-3 @max-3xl/feed:row-start-1 @max-3xl/feed:whitespace-normal',
        )}
      >
        <span className="font-semibold text-si-fg">{c.kind}</span>{' '}
        {ENTITY_LABEL[c.entity] ?? c.entity}
      </TableCell>
      <TableCell
        className={cn(
          FEED_CELL,
          FEED_CELL_TEXT,
          'py-1 @max-3xl/feed:col-[2/-1] @max-3xl/feed:row-start-3 @max-3xl/feed:pt-0',
        )}
      >
        <div className="flex min-w-0 flex-wrap items-center gap-1.5">
          {c.revertOf && (
            <Badge variant="outline" size="sm" title="This change undid an earlier one">
              undo
            </Badge>
          )}
          {c.groupSize && (
            <Badge
              variant="outline"
              size="sm"
              title={`One ${c.op} call: ${c.groupSize} changes here${c.groupTotal ? ` (${c.groupTotal} in all sessions)` : ''}, newest shown${c.groupUndone ? `; ${c.groupUndone} already undone` : ''}`}
            >
              {c.groupTotal ? `${c.groupSize} of ${c.groupTotal}` : c.groupSize} changes
              {c.groupUndone ? ` · ${c.groupUndone} undone` : ''}
            </Badge>
          )}
          <span className="[overflow-wrap:anywhere]">
            {c.summary}
            {(c.groupSize ?? 0) > 1 && (
              <span className="text-si-muted"> and {(c.groupSize ?? 1) - 1} more</span>
            )}
          </span>
        </div>
        {context && <div className="mt-0.5 text-[0.72rem] text-si-muted">{context}</div>}
        {error && (
          <p role="alert" className="m-0 mt-0.5 text-[0.75rem] text-(--si-danger)">
            {error}
          </p>
        )}
      </TableCell>
      <TableCell
        className={cn(
          FEED_CELL,
          'whitespace-nowrap text-right @max-3xl/feed:col-start-4 @max-3xl/feed:row-start-1',
        )}
      >
        {c.revertedAt ? (
          <span className="text-[0.75rem] text-si-dim" title={c.revertedAt}>
            Undone {fmtRelative(c.revertedAt, now)}
          </span>
        ) : c.entity === 'transcript_segment' ? (
          // Edits from before transcripts were stored as edits: history only, nothing to undo.
          <span
            className="text-[0.75rem] text-si-dim"
            title="Made before transcript edits were kept as edits; it can't be undone here"
          >
            History
          </span>
        ) : (
          // The wrapper carries the reason: a disabled button gets no pointer events (no title).
          <span
            className="inline-flex"
            title={canWrite ? undefined : "Read-only: you can't change this show's content"}
          >
            <Tooltip
              shared
              content={c.groupSize ? 'Undo every change of this call' : 'Undo this change'}
              disabled={!canWrite || busy}
            >
              <Button
                variant="ghost"
                size="xs"
                className={cn('relative', TOUCH_HIT)}
                onClick={onUndo}
                disabled={!canWrite || busy}
              >
                <Undo2 aria-hidden="true" />
                {busy ? 'Undoing…' : c.groupSize ? 'Undo all' : 'Undo'}
              </Button>
            </Tooltip>
          </span>
        )}
      </TableCell>
    </TableRow>
  );
}
