import type { OpOutputs } from '@autologger/contract';
import { Button, Spinner, TOUCH_TARGET } from '@nrvo/ui';
import { Dialog, DialogActions, LoadErrorAlert, showToast, useConfirm } from '@nrvo/ui/patterns';
import { useState } from 'react';
import { useVoices } from '@/api/queries';
import { errorMessage } from '@/api/rpc';
import { useSessionWrite } from '@/api/session/writes';

type Voice = OpOutputs['transcript.voices']['voices'][number];

const DATE = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium' });
const day = (iso: string) => (iso ? DATE.format(new Date(iso)) : '');

function consentLine(v: Voice) {
  const people = v.consents.map((c) => `${c.by ?? 'a former member'} (${day(c.at)})`);
  return `Consent recorded by ${people.join(', ')}`;
}

/**
 * The team's enrolled voices (transcript.voices): who is recognised by voice, who consented and
 * when, with Forget voice (transcript.forgetVoice, which cannot be undone).
 */
export function VoicesDialog({
  sessionId,
  canWrite,
  onClose,
}: {
  sessionId: string;
  canWrite: boolean;
  onClose: () => void;
}) {
  const q = useVoices(sessionId);
  const write = useSessionWrite(sessionId);
  const { confirm, confirmElement } = useConfirm();
  const [forgetting, setForgetting] = useState<string | null>(null);

  const forget = async (speaker: string) => {
    const ok = await confirm({
      title: `Forget ${speaker}’s voice?`,
      message:
        'Deletes every voiceprint of this person and erases their voice from stored transcriptions. Names already in transcripts stay; later transcripts no longer recognise them. This cannot be undone.',
      confirmLabel: 'Forget voice',
      danger: true,
    });
    if (!ok) return;
    setForgetting(speaker);
    try {
      const r = await write('transcript.forgetVoice', { sessionId, speaker });
      showToast(`Forgot ${r.speaker}’s voice.`);
    } catch (e) {
      showToast(errorMessage(e), true);
    } finally {
      setForgetting(null);
    }
  };

  const voices = q.data?.voices ?? [];
  return (
    <>
      <Dialog
        open
        onOpenChange={(o) => !o && onClose()}
        title="Voices"
        description="People this team’s transcripts recognise by voice. Remember a voice when you name a speaker."
      >
        {q.isPending ? (
          <div className="flex items-center gap-2 py-4 text-sm text-muted-foreground">
            <Spinner className="size-4" /> Loading voices…
          </div>
        ) : q.isError ? (
          <LoadErrorAlert title="Couldn’t load the voices." onRetry={() => void q.refetch()}>
            {errorMessage(q.error)}
          </LoadErrorAlert>
        ) : voices.length === 0 ? (
          <p className="m-0 py-2 text-sm text-muted-foreground">
            No voices are remembered yet. When you name a speaker, tick “Remember this voice” (with
            the person’s agreement) and later transcripts name them by themselves.
          </p>
        ) : (
          <ul className="m-0 flex list-none flex-col divide-y divide-border p-0">
            {voices.map((v) => (
              <li key={v.speaker} className="flex flex-wrap items-center gap-x-4 gap-y-2 py-3">
                <div className="min-w-0 flex-1">
                  <div className="font-semibold">{v.speaker}</div>
                  <div className="text-[0.85rem] text-muted-foreground">
                    {v.prints} voiceprint{v.prints === 1 ? '' : 's'} from {v.sessions} session
                    {v.sessions === 1 ? '' : 's'} · last added {day(v.lastEnrolledAt)}
                  </div>
                  <div className="text-[0.85rem] text-muted-foreground">{consentLine(v)}</div>
                </div>
                {canWrite && (
                  <Button
                    type="button"
                    variant="destructive"
                    size="sm"
                    className={TOUCH_TARGET}
                    disabled={forgetting !== null}
                    onClick={() => void forget(v.speaker)}
                  >
                    {forgetting === v.speaker ? 'Forgetting…' : 'Forget voice'}
                  </Button>
                )}
              </li>
            ))}
          </ul>
        )}
        <DialogActions>
          <Button type="button" variant="outline" className={TOUCH_TARGET} onClick={onClose}>
            Close
          </Button>
        </DialogActions>
      </Dialog>
      {confirmElement}
    </>
  );
}
