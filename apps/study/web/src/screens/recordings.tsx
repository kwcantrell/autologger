// The space's recordings (talks, lectures): import a YouTube video or playlist, the list with
// trust and transcription status (proposed ones wait for a manager), and a recording's page with
// an audio player and its transcript (the shared SegmentRow), opened at a cited moment (?t=).

import type { RecordingSummary, Space } from '@autologger/study-server/contract';
import type { TranscriptTurn } from '@autologger/transcripts/contract';
import { Badge, Button, Input, Spinner } from '@autologger/ui';
import { FeedShell, FeedTable } from '@autologger/ui/feed';
import { showToast, useTextPrompt } from '@autologger/ui/patterns';
import { SEGMENT_COLUMNS, SegmentRow } from '@autologger/ui/transcript';
import { useQueryClient } from '@tanstack/react-query';
import { type FormEvent, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useSearchParams } from 'wouter';
import { errorMessage, type OpOutput, qk, rpc, useOp, useWrite } from '../api.ts';
import {
  ErrorText,
  LabeledField,
  LoadError,
  Loading,
  Muted,
  QueryState,
  Section,
} from '../parts.tsx';

const STATUS_LABEL: Record<RecordingSummary['transcriptStatus'], string> = {
  none: 'Not transcribed',
  pending: 'Transcribing…',
  partial: 'Partly transcribed',
  done: 'Transcribed',
  failed: 'Transcription failed',
};

const clock = (sec: number | null) => {
  if (sec === null) return '';
  const s = Math.round(sec);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const pad = (n: number) => String(n).padStart(2, '0');
  return h ? `${h}:${pad(m)}:${pad(s % 60)}` : `${m}:${pad(s % 60)}`;
};

const busy = (r: RecordingSummary) => r.job !== null;

export const useRecordings = (spaceId: string) =>
  useOp(
    qk.recordings(spaceId),
    'recordings.list',
    { spaceId },
    // Downloads and transcriptions run in the worker: poll while one is going.
    { refetchInterval: (q) => (q.state.data?.some(busy) ? 4000 : false) },
  );

function ImportForm({ spaceId }: { spaceId: string }) {
  const invalidate = () => [qk.recordings(spaceId), qk.changes(spaceId)];
  const video = useWrite('recordings.importYoutube', invalidate);
  const playlist = useWrite('recordings.importPlaylist', invalidate);
  const [url, setUrl] = useState('');
  const [preview, setPreview] = useState<OpOutput<'recordings.importPlaylist'> | null>(null);
  const isPlaylist = /[?&]list=/.test(url) && !/[?&]v=|youtu\.be\//.test(url);
  const pending = video.isPending || playlist.isPending;
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (!url.trim()) return;
    if (isPlaylist)
      playlist.mutate({ spaceId, url, dryRun: true }, { onSuccess: (r) => setPreview(r) });
    else video.mutate({ spaceId, url }, { onSuccess: () => setUrl('') });
  };
  return (
    <div className="flex flex-col gap-2">
      <form onSubmit={submit} className="flex max-w-2xl flex-wrap items-end gap-2">
        <LabeledField
          id="import-url"
          label="YouTube video or playlist URL"
          className="min-w-0 flex-1"
        >
          <Input
            id="import-url"
            type="url"
            placeholder="https://www.youtube.com/watch?v=…"
            value={url}
            onChange={(e) => {
              setUrl(e.target.value);
              setPreview(null);
            }}
          />
        </LabeledField>
        <Button type="submit" disabled={pending}>
          {pending ? 'Reading…' : isPlaylist ? 'Preview playlist' : 'Import'}
        </Button>
      </form>
      <ErrorText error={video.error ?? playlist.error} />
      {preview && (
        <div className="flex max-w-2xl flex-col gap-2 rounded-md border border-si-line bg-si-panel p-3 text-sm">
          <div className="font-medium">
            {preview.playlistTitle ?? 'Playlist'}: {preview.created.length} to import,{' '}
            {preview.skipped.length} skipped
          </div>
          <ul className="flex flex-col gap-1">
            {preview.created.map((c) => (
              <li key={c.videoId} className="flex gap-2">
                <span className="min-w-0 flex-1 truncate">{c.title}</span>
                <span className="text-si-muted">{clock(c.durationSec)}</span>
              </li>
            ))}
          </ul>
          <div className="flex gap-2">
            <Button
              size="sm"
              disabled={pending || !preview.created.length}
              onClick={() =>
                playlist.mutate(
                  { spaceId, url },
                  {
                    onSuccess: () => {
                      setPreview(null);
                      setUrl('');
                    },
                  },
                )
              }
            >
              Import {preview.created.length} video{preview.created.length === 1 ? '' : 's'}
            </Button>
            <Button size="sm" variant="ghost" onClick={() => setPreview(null)}>
              Cancel
            </Button>
          </div>
        </div>
      )}
    </div>
  );
}

function RecordingItem({ r, space }: { r: RecordingSummary; space: Space }) {
  const invalidate = () => [qk.recordings(space.id), qk.changes(space.id)];
  const approve = useWrite('recordings.approve', invalidate);
  const reject = useWrite('recordings.reject', invalidate);
  const manage = space.access === 'manage';
  return (
    <li className="flex flex-col gap-1 rounded-md border border-si-line bg-si-panel p-3 text-sm">
      <div className="flex flex-wrap items-center gap-2">
        <Link
          href={`/recordings/${r.id}`}
          className="min-w-0 flex-1 font-medium text-si-fg hover:text-primary"
        >
          {r.title}
        </Link>
        {r.status !== 'approved' && (
          <Badge variant={r.status === 'proposed' ? 'secondary' : 'outline'}>{r.status}</Badge>
        )}
        {r.status === 'approved' && (
          <Badge variant="outline">
            {r.job ? (
              <>
                <Spinner className="size-3" aria-hidden />{' '}
                {r.job.progress ?? (r.job.kind === 'youtube_import' ? 'Downloading…' : 'Queued')}
              </>
            ) : (
              STATUS_LABEL[r.transcriptStatus]
            )}
          </Badge>
        )}
      </div>
      <div className="text-xs text-si-muted">
        {[
          r.channel?.name ?? r.channel?.handle,
          clock(r.durationSec),
          r.publishedOn,
          r.trust && `${r.trust} channel`,
          r.proposedVia === 'mcp' && 'imported by an agent',
        ]
          .filter(Boolean)
          .join(' · ')}
      </div>
      {r.status === 'proposed' && r.note && <div className="text-xs text-si-muted">{r.note}</div>}
      {r.status === 'proposed' && manage && (
        <div className="flex gap-2">
          <Button
            size="sm"
            disabled={approve.isPending}
            aria-label={`Approve ${r.title}`}
            onClick={() => approve.mutate({ recordingId: r.id })}
          >
            Approve
          </Button>
          <Button
            size="sm"
            variant="ghost"
            disabled={reject.isPending}
            aria-label={`Reject ${r.title}`}
            onClick={() => reject.mutate({ recordingId: r.id })}
          >
            Reject
          </Button>
        </div>
      )}
      <ErrorText error={approve.error ?? reject.error} />
    </li>
  );
}

export function RecordingsScreen({ space }: { space: Space }) {
  const list = useRecordings(space.id);
  const proposed = list.data?.filter((r) => r.status === 'proposed') ?? [];
  const others = list.data?.filter((r) => r.status !== 'proposed') ?? [];
  return (
    <div className="flex flex-col gap-8">
      <Section title="Import a talk or lecture">
        <Muted>
          The worker downloads the audio and transcribes it. Agents' imports from channels that are
          not on the space's allowlist (a YouTube channel source, primary or reputable) wait here
          for a manager.
        </Muted>
        <ImportForm spaceId={space.id} />
      </Section>
      {list.error ? (
        <LoadError what="recordings" query={list} />
      ) : !list.data ? (
        <Loading />
      ) : (
        <>
          {proposed.length > 0 && (
            <Section title={`Waiting for a decision (${proposed.length})`}>
              <ul className="flex flex-col gap-2">
                {proposed.map((r) => (
                  <RecordingItem key={r.id} r={r} space={space} />
                ))}
              </ul>
            </Section>
          )}
          <Section title={`Recordings (${others.length})`}>
            {others.length ? (
              <ul className="flex flex-col gap-2">
                {others.map((r) => (
                  <RecordingItem key={r.id} r={r} space={space} />
                ))}
              </ul>
            ) : (
              <Muted>No recordings yet.</Muted>
            )}
          </Section>
        </>
      )}
    </div>
  );
}

const COLUMNS = SEGMENT_COLUMNS.map((c) => (c.key === 'time' ? { ...c, label: 'Time' } : c));

export function RecordingPage({ space, recordingId }: { space: Space; recordingId: string }) {
  const rec = useOp(
    qk.recording(recordingId),
    'recordings.get',
    { recordingId },
    { refetchInterval: (q) => (q.state.data?.job ? 4000 : false) },
  );
  const transcriptPending = rec.data?.transcriptStatus === 'pending';
  const turns = useOp(
    qk.transcript(recordingId),
    'recordings.transcriptTurns',
    { recordingId },
    { refetchInterval: transcriptPending ? 5000 : false },
  );
  const playback = useOp(
    qk.playback(recordingId),
    'recordings.playbackUrl',
    { recordingId },
    {
      staleTime: 30 * 60_000,
      enabled: Boolean(rec.data?.audio.some((a) => a.status !== 'uploading')),
    },
  );
  const audio = useRef<HTMLAudioElement>(null);
  const [position, setPosition] = useState<number | null>(null);
  const [params] = useSearchParams();
  const startAt = Number(params.get('t'));
  const endAt = params.get('to') === null ? null : Number(params.get('to'));
  const qc = useQueryClient();
  const { requestText, promptElement } = useTextPrompt();
  const canWrite = space.access !== 'read';

  // Open at the cited moment.
  useEffect(() => {
    const el = audio.current;
    if (!el || !playback.data || !Number.isFinite(startAt)) return;
    const seekNow = () => {
      el.currentTime = startAt;
    };
    if (el.readyState >= 1) seekNow();
    else el.addEventListener('loadedmetadata', seekNow, { once: true });
  }, [playback.data, startAt]);

  const seek = useCallback((sec: number) => {
    const el = audio.current;
    if (!el) return;
    el.currentTime = sec;
    void el.play().catch(() => {});
  }, []);

  const write = useCallback(
    async (input: Omit<Parameters<typeof rpc<'recordings.editTranscript'>>[1], 'recordingId'>) => {
      await rpc('recordings.editTranscript', { recordingId, ...input });
      await qc.invalidateQueries({ queryKey: qk.transcript(recordingId) });
    },
    [qc, recordingId],
  );
  const saveText = useCallback(
    (turn: TranscriptTurn, text: string) =>
      write({ edits: [{ fromSec: turn.startSec, toSec: turn.endSec, text, force: true }] }).catch(
        (e) => {
          showToast(`Saving the line failed. ${errorMessage(e)}`, true);
          throw e;
        },
      ),
    [write],
  );
  const renameSpeaker = useCallback(
    async (from: string) => {
      const to = await requestText({
        title: 'Rename speaker',
        label: 'Speaker name',
        description: `Renames “${from}” everywhere in this recording.`,
        initialValue: from,
        submitLabel: 'Rename',
      });
      if (!to || to.trim() === from) return;
      await write({ edits: [{ speakerLabel: from, speaker: to.trim() }] }).catch((e) =>
        showToast(errorMessage(e), true),
      );
    },
    [requestText, write],
  );

  const rows = turns.data ?? [];
  const cited = useMemo(
    () =>
      Number.isFinite(startAt) && params.get('t') !== null
        ? rows.find((t) => t.endSec > startAt)?.id
        : undefined,
    [rows, startAt, params],
  );
  const activeId =
    position === null
      ? cited
      : [...rows].reverse().find((t) => t.startSec <= position && position < t.endSec)?.id;

  return (
    <QueryState what="this recording" query={rec}>
      {(r) => (
        <div className="flex flex-col gap-4">
          <div className="flex flex-col gap-1">
            <Link href="/recordings" className="text-sm text-si-muted hover:text-si-fg">
              ← Recordings
            </Link>
            <h2 className="text-xl font-semibold text-balance">{r.title}</h2>
            <div className="flex flex-wrap items-center gap-2 text-sm text-si-muted">
              {r.channel?.name && <span>{r.channel.name}</span>}
              {r.durationSec !== null && <span>{clock(r.durationSec)}</span>}
              {r.publishedOn && <span>{r.publishedOn}</span>}
              {r.url && (
                <a href={r.url} target="_blank" rel="noreferrer" className="text-primary">
                  On YouTube
                </a>
              )}
              <Badge variant="outline">
                {r.status === 'approved' ? STATUS_LABEL[r.transcriptStatus] : r.status}
              </Badge>
            </div>
            {Number.isFinite(startAt) && params.get('t') !== null && (
              <p className="text-sm">
                Cited moment: {clock(startAt)}
                {endAt !== null && Number.isFinite(endAt) ? `–${clock(endAt)}` : ''}
              </p>
            )}
          </div>
          {playback.data ? (
            // biome-ignore lint/a11y/useMediaCaption: the transcript below is the caption
            <audio
              ref={audio}
              controls
              preload="metadata"
              src={playback.data.url}
              className="w-full max-w-3xl"
              onTimeUpdate={(e) => setPosition(e.currentTarget.currentTime)}
            />
          ) : (
            <Muted>
              {r.status !== 'approved'
                ? 'This recording waits for a manager’s approval; nothing is downloaded yet.'
                : 'No audio yet: the download runs in the background.'}
            </Muted>
          )}
          {r.audio.find((a) => a.status === 'failed')?.error && (
            <ErrorText error={r.audio.find((a) => a.status === 'failed')!.error} />
          )}
          <FeedShell
            className="mx-0 max-md:mx-0"
            countLabel={`Transcript · ${rows.length} turn${rows.length === 1 ? '' : 's'}`}
          >
            {turns.error ? (
              <LoadError what="the transcript" query={turns} />
            ) : (
              <FeedTable
                columns={COLUMNS}
                loading={turns.isPending}
                empty={rows.length === 0}
                emptyMessage={
                  r.transcriptStatus === 'pending'
                    ? 'Transcribing… the transcript appears here when it is done.'
                    : 'No transcript yet.'
                }
              >
                {rows.map((t) => (
                  <SegmentRow
                    key={t.id}
                    s={t}
                    active={t.id === activeId}
                    playheadSec={t.id === activeId ? position : null}
                    canWrite={canWrite}
                    onSeek={seek}
                    onRenameSpeaker={() => renameSpeaker(t.speaker)}
                    onSaveText={(text) => saveText(t, text)}
                  />
                ))}
              </FeedTable>
            )}
          </FeedShell>
          {promptElement}
        </div>
      )}
    </QueryState>
  );
}

/** Recording titles for citation chips in wiki pages (null: no such recording). */
export function useRecordingTitles(spaceId: string) {
  const list = useOp(qk.recordings(spaceId), 'recordings.list', { spaceId });
  return useMemo(() => {
    if (!list.data) return (_id: string) => (list.isError ? null : undefined);
    const titles = new Map(list.data.map((r) => [r.id, r.title]));
    return (id: string) => titles.get(id) ?? null;
  }, [list.data, list.isError]);
}
