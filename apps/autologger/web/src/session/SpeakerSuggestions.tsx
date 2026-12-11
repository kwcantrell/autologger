import type { OpOutputs } from '@autologger/contract';
import { Button } from '@nrvo/ui';
import { Tooltip } from '@nrvo/ui/patterns';
import { PlayIcon } from 'lucide-react';

export type SuggestedSpeaker = NonNullable<OpOutputs['transcript.review']['speakers']>[number] & {
  suggested: { speaker: string; score: number };
};

/** "@123.4" (transcript.review firstRef) → seconds. */
const refSec = (ref: string) => Number(ref.replace(/^@/, '')) || 0;

/**
 * Unnamed speakers whose voice sounds like an enrolled one, below the auto-naming threshold
 * (transcript.review suggestedSpeakers): listen, then confirm the name or name someone else.
 */
export function SpeakerSuggestions({
  items,
  onPlay,
  onConfirm,
  onRename,
}: {
  items: SuggestedSpeaker[];
  onPlay: (sec: number) => void;
  onConfirm: (s: SuggestedSpeaker) => void;
  onRename: (s: SuggestedSpeaker) => void;
}) {
  if (!items.length) return null;
  return (
    <section
      aria-label="Suggested speakers"
      className="mb-3 rounded-card border border-border bg-si-panel px-4 py-3"
    >
      <h3 className="m-0 mb-2 font-label text-[0.6875rem] font-semibold uppercase tracking-[0.12em] text-muted-foreground">
        Sounds like
      </h3>
      <ul className="m-0 flex list-none flex-col gap-2 p-0">
        {items.map((s) => (
          <li key={s.label} className="flex flex-wrap items-center gap-x-3 gap-y-2">
            <Tooltip content={`Play where ${s.label} first speaks`}>
              <Button
                type="button"
                variant="ghost"
                size="icon-sm"
                aria-label={`Play ${s.label}`}
                onClick={() => onPlay(refSec(s.firstRef))}
              >
                <PlayIcon aria-hidden="true" />
              </Button>
            </Tooltip>
            <div className="min-w-0 flex-1">
              <span className="font-semibold">{s.label}</span>
              {' sounds like '}
              <span className="font-semibold">{s.suggested.speaker}</span>
              <span className="text-muted-foreground">
                {` · ${Math.round(s.suggested.score * 100)}% match`}
              </span>
              {s.sample && (
                <div className="truncate text-[0.85rem] text-muted-foreground">“{s.sample}”</div>
              )}
            </div>
            <div className="flex gap-2">
              <Button type="button" size="sm" onClick={() => onConfirm(s)}>
                It’s {s.suggested.speaker}
              </Button>
              <Button type="button" variant="outline" size="sm" onClick={() => onRename(s)}>
                Someone else…
              </Button>
            </div>
          </li>
        ))}
      </ul>
    </section>
  );
}
