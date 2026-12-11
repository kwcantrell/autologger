import type { Session, TranscriptTurn } from '@autologger/contract';
import { Badge, Button, Spinner } from '@nrvo/ui';
import { FeedShell, FeedTable, ToolbarCaption } from '@nrvo/ui/feed';
import { showToast } from '@nrvo/ui/patterns';
import { SEGMENT_COLUMNS, SegmentRow } from '@nrvo/ui/transcript';
import { AudioLinesIcon, FileUpIcon } from 'lucide-react';
import { memo, useCallback, useMemo, useState, useSyncExternalStore } from 'react';
import { useJobs, useMedia, useSuggestedSpeakers, useTranscript } from '@/api/queries';
import { errorMessage } from '@/api/rpc';
import { useSessionWrite } from '@/api/session/writes';
import type { Player } from '../audio/usePlayer';
import { indexAt, useSessionSlice, useWorkspace } from '../context';
import { SpeakerNameDialog } from '../SpeakerNameDialog';
import { SpeakerSuggestions, type SuggestedSpeaker } from '../SpeakerSuggestions';
import { TranscriptImportDialog } from '../TranscriptImportDialog';
import { VoicesDialog } from '../VoicesDialog';

const STATUS: Record<Session['transcriptStatus'], string> = {
  none: 'No transcript',
  pending: 'Transcribing…',
  partial: 'Partly transcribed',
  done: 'Transcribed',
  failed: 'Transcription failed',
};

const noSubscribe = () => () => {};

/**
 * A SegmentRow that reads the playhead itself, and only while it is the active row: the tab and
 * the other rows don't re-render each frame of playback. Memoized on stable props.
 */
const TranscriptRow = memo(function TranscriptRow({
  s,
  position,
  canWrite,
  onSeek,
  onRenameSpeaker,
  onSaveText,
}: {
  s: TranscriptTurn;
  /** The player's position store while this row is under the playhead, else null. */
  position: Player['position'] | null;
  canWrite: boolean;
  onSeek: (sec: number) => void;
  onRenameSpeaker: (speaker: string) => void;
  onSaveText: (turn: TranscriptTurn, text: string) => Promise<unknown>;
}) {
  const playheadSec = useSyncExternalStore(
    position?.subscribe ?? noSubscribe,
    () => position?.get() ?? null,
  );
  return (
    <SegmentRow
      s={s}
      active={position != null}
      playheadSec={playheadSec}
      canWrite={canWrite}
      onSeek={onSeek}
      onRenameSpeaker={() => onRenameSpeaker(s.speaker)}
      onSaveText={(text) => onSaveText(s, text)}
    />
  );
});

export const TranscriptTab = memo(function TranscriptTab() {
  const session = useSessionSlice((s) => ({
    id: s.id,
    title: s.title,
    audioSeconds: s.audioSeconds,
    transcriptStatus: s.transcriptStatus,
  }));

  const { canWrite, seek, player, caps } = useWorkspace();
  const q = useTranscript(session.id);
  const jobs = useJobs(session.id);
  // Same gate as the workspace's: without storage there is no media list to ask for.
  const media = useMedia(session.id, caps?.storage !== false);
  const [importOpen, setImportOpen] = useState(false);
  const [voicesOpen, setVoicesOpen] = useState(false);
  /** The speaker label being named. */
  const [naming, setNaming] = useState<string | null>(null);
  const segs = q.data ?? [];
  const suggestions = useSuggestedSpeakers(session.id, canWrite && segs.length > 0);
  const suggested = (suggestions.data?.speakers ?? []).filter(
    (s): s is SuggestedSpeaker => s.suggested != null,
  );
  const running = (jobs.data ?? []).filter(
    (j) => j.kind.includes('transcri') && (j.status === 'queued' || j.status === 'running'),
  );
  const failed = (jobs.data ?? []).find(
    (j) => j.kind.includes('transcri') && j.status === 'failed',
  );

  // The segment under the playhead while playing; re-renders the tab only when it changes.
  // Segments come sorted by start: a binary search, not a scan of thousands per frame.
  const starts = useMemo(() => segs.map((s) => s.startSec), [segs]);
  const activeId = useSyncExternalStore(player.position.subscribe, () => {
    const sec = player.isPlaying ? player.position.get() : null;
    if (sec == null) return null;
    const i = indexAt(starts, sec);
    // The last segment starting at or before the playhead, or the one before it when they overlap.
    for (const s of [segs[i], segs[i - 1]]) if (s && sec < s.endSec) return s.id;
    return null;
  });
  const seekAndPlay = useCallback((sec: number) => seek(sec, true), [seek]);
  const write = useSessionWrite(session.id);
  const saveSegmentText = useCallback(
    (turn: TranscriptTurn, text: string) =>
      write('transcript.edit', {
        sessionId: session.id,
        edits: [{ fromSec: turn.startSec, toSec: turn.endSec, text, force: true }],
      }).catch((e) => {
        showToast(`Saving the line failed. ${errorMessage(e)}`, true);
        throw e;
      }),
    [session.id, write],
  );

  const renameSpeaker = useCallback(
    async (from: string, to: string, enrollVoice = false) => {
      if (to === from && !enrollVoice) return;
      try {
        const r = await write('transcript.edit', {
          sessionId: session.id,
          edits: [{ speakerLabel: from, speaker: to, ...(enrollVoice ? { enrollVoice } : {}) }],
        });
        const renamed = to === from ? `Named “${to}”` : `Renamed “${from}” to “${to}”`;
        showToast(
          !enrollVoice
            ? `${renamed}.`
            : r.enrolled
              ? `${renamed} and remembered the voice.`
              : `${renamed}. No voice to remember: only the stt transcriber's speakers carry one.`,
        );
      } catch (e) {
        showToast(errorMessage(e), true);
      }
    },
    [session.id, write],
  );
  const openNaming = useCallback((from: string) => setNaming(from), []);

  const words = segs.reduce(
    (n, s) => n + (s.words.length || s.text.split(/\s+/).filter(Boolean).length),
    0,
  );

  const empty =
    caps && !caps.transcription
      ? "Transcription isn't configured on this server (DEEPGRAM_API_KEY), so audio isn't transcribed automatically. Agents can still add transcript segments over MCP."
      : session.transcriptStatus === 'pending' || running.length
        ? 'Transcribing… segments appear here as they finish.'
        : session.audioSeconds > 0
          ? 'No transcript yet for this audio.'
          : 'No transcript yet. Record or import audio and it is transcribed automatically.';
  const emptyHint = canWrite
    ? `${empty} Have a transcript already? Use Import transcript to load an SRT, VTT or JSON file.`
    : empty;

  return (
    <FeedShell
      countLabel={
        <span className="flex flex-wrap items-center gap-2">
          {`${words} word${words === 1 ? '' : 's'}`}
          <Badge variant="outline" title={failed?.error ?? undefined}>
            {running.length ? (
              <>
                <Spinner className="size-3" /> {running[0]?.progress ?? 'Transcribing…'}
              </>
            ) : (
              STATUS[session.transcriptStatus]
            )}
          </Badge>
        </span>
      }
      toolbar={
        <>
          <Button variant="glass" onClick={() => setVoicesOpen(true)}>
            <ToolbarCaption
              label="Voices…"
              icon={<AudioLinesIcon className="block size-[18px]" aria-hidden="true" />}
            />
          </Button>
          {canWrite && (
            <Button variant="glass" onClick={() => setImportOpen(true)}>
              <ToolbarCaption
                label="Import transcript…"
                icon={<FileUpIcon className="block size-[18px]" aria-hidden="true" />}
              />
            </Button>
          )}
        </>
      }
    >
      {failed && session.transcriptStatus === 'failed' && (
        <p className="m-0 mb-2 text-[0.85rem] text-si-danger">
          Last transcription failed: {failed.error ?? 'unknown error'}.
        </p>
      )}
      {canWrite && (
        <SpeakerSuggestions
          items={suggested}
          onPlay={seekAndPlay}
          onConfirm={(s) => void renameSpeaker(s.label, s.suggested.speaker)}
          onRename={(s) => setNaming(s.label)}
        />
      )}
      {q.isError ? (
        <p className="m-0 text-sm text-si-danger">
          Couldn't load the transcript. {errorMessage(q.error)}
        </p>
      ) : (
        <FeedTable
          columns={SEGMENT_COLUMNS}
          loading={q.isPending}
          empty={segs.length === 0}
          emptyMessage={emptyHint}
        >
          {segs.map((s) => (
            <TranscriptRow
              key={s.id}
              s={s}
              position={s.id === activeId ? player.position : null}
              canWrite={canWrite}
              onSeek={seekAndPlay}
              onRenameSpeaker={openNaming}
              onSaveText={saveSegmentText}
            />
          ))}
        </FeedTable>
      )}
      {naming && (
        <SpeakerNameDialog
          from={naming}
          onCancel={() => setNaming(null)}
          onSubmit={(name, enroll) => {
            setNaming(null);
            void renameSpeaker(naming, name, enroll);
          }}
        />
      )}
      {voicesOpen && (
        <VoicesDialog
          sessionId={session.id}
          canWrite={canWrite}
          onClose={() => setVoicesOpen(false)}
        />
      )}
      {importOpen && (
        <TranscriptImportDialog
          session={session}
          segments={media.data}
          onClose={() => setImportOpen(false)}
        />
      )}
    </FeedShell>
  );
});
