import { Button, Checkbox, Input, Label, TOUCH_TARGET } from '@nrvo/ui';
import { Dialog, DialogActions } from '@nrvo/ui/patterns';
import { useId, useState } from 'react';

/**
 * Name a speaker for the whole session, optionally keeping their voice (an enrolled voiceprint,
 * so later stt transcriptions name them by themselves). Keeping a voice is biometric data: the
 * box is unticked by default and says who is recorded as consenting.
 */
export function SpeakerNameDialog({
  from,
  onSubmit,
  onCancel,
}: {
  /** The speaker label as the transcript shows it now. */
  from: string;
  onSubmit: (name: string, enrollVoice: boolean) => void;
  onCancel: () => void;
}) {
  const [name, setName] = useState(from);
  const [enroll, setEnroll] = useState(false);
  const nameId = useId();
  const enrollId = useId();
  const submit = () => {
    if (name.trim()) onSubmit(name.trim(), enroll);
  };
  return (
    <Dialog
      open
      onOpenChange={(o) => !o && onCancel()}
      title="Rename speaker"
      description={`Renames “${from}” everywhere in this session.`}
    >
      <div className="flex flex-col gap-4">
        <div className="flex flex-col gap-2">
          <Label htmlFor={nameId}>Speaker name</Label>
          <Input
            id={nameId}
            type="text"
            autoComplete="off"
            autoFocus
            value={name}
            onChange={(e) => setName(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault();
                submit();
              }
            }}
          />
        </div>
        <div className="flex items-start gap-2.5">
          <Checkbox
            id={enrollId}
            className="mt-0.5"
            checked={enroll}
            onCheckedChange={(v) => setEnroll(v === true)}
          />
          <div className="flex flex-col gap-1">
            <Label htmlFor={enrollId}>Remember this voice</Label>
            <p className="m-0 text-[0.85rem] text-muted-foreground">
              Later transcripts name this person by themselves. A voiceprint is biometric data: tick
              this only if they agreed (a host may agree for a guest). You are recorded as
              consenting, and the voice can be forgotten under Voices.
            </p>
          </div>
        </div>
      </div>
      <DialogActions>
        <Button type="button" variant="outline" className={TOUCH_TARGET} onClick={onCancel}>
          Cancel
        </Button>
        <Button type="button" className={TOUCH_TARGET} disabled={!name.trim()} onClick={submit}>
          {enroll ? 'Rename and remember' : 'Rename'}
        </Button>
      </DialogActions>
    </Dialog>
  );
}
