// The topic map editor (space managers): add, rename, reorder and remove the space's topics,
// saved with spaces.update (change-logged, undoable). Beside it, the groups of wiki pages no topic
// covers (wiki.communities uncovered), which agents propose as new topics.

import type { Space } from '@nrvo/study-server/contract';
import { Button, Input } from '@nrvo/ui';
import { Dialog, DialogActions } from '@nrvo/ui/patterns';
import { ArrowDown, ArrowUp, X } from 'lucide-react';
import { type FormEvent, useId, useState } from 'react';
import { qk, useOp, useWrite } from '../api.ts';
import { ErrorText, LoadError, Loading, Muted, plural } from '../parts.tsx';

/** spaces.update's limits on topicMap. */
const MAX_TOPICS = 50;
const MAX_NAME = 120;

interface Row {
  key: number;
  name: string;
}

/** The "Edit topics" button and its dialog; renders nothing for readers and writers. */
export function EditTopicMap({ space }: { space: Space }) {
  const [open, setOpen] = useState(false);
  if (space.access !== 'manage') return null;
  return (
    <>
      <Button size="sm" variant="outline" onClick={() => setOpen(true)}>
        Edit topics
      </Button>
      <Dialog
        open={open}
        onOpenChange={setOpen}
        title="Topic map"
        description="The topics the wiki is organised by. Agents write a hub page for each new topic on their next run."
        className="md:max-w-2xl"
      >
        {open && <TopicMapForm space={space} onDone={() => setOpen(false)} />}
      </Dialog>
    </>
  );
}

function TopicMapForm({ space, onDone }: { space: Space; onDone: () => void }) {
  const [rows, setRows] = useState<Row[]>(() => space.topicMap.map((name, key) => ({ key, name })));
  const [nextKey, setNextKey] = useState(space.topicMap.length);
  const [draft, setDraft] = useState('');
  const save = useWrite('spaces.update', () => [
    qk.space(space.id),
    qk.spaces,
    qk.changes(space.id),
  ]);
  const newId = useId();

  const names = rows.map((r) => r.name.trim());
  const seen = new Map<string, number>();
  for (const n of names) seen.set(n.toLowerCase(), (seen.get(n.toLowerCase()) ?? 0) + 1);
  const problem = (n: string) =>
    !n ? 'A topic needs a name.' : (seen.get(n.toLowerCase()) ?? 0) > 1 ? 'Listed twice.' : null;
  const valid = names.every((n) => !problem(n));
  const changed =
    names.length !== space.topicMap.length || names.some((n, i) => n !== space.topicMap[i]);
  const renamed = rows.some(
    (r) => r.key < space.topicMap.length && r.name.trim() !== space.topicMap[r.key],
  );
  const pick = draft.trim();
  const canAdd =
    !!pick && rows.length < MAX_TOPICS && !seen.has(pick.toLowerCase()) && !save.isPending;

  const update = (next: Row[]) => {
    setRows(next);
    save.reset();
  };
  const move = (i: number, by: -1 | 1) => {
    const next = [...rows];
    [next[i], next[i + by]] = [next[i + by]!, next[i]!];
    update(next);
  };
  const add = (e: FormEvent) => {
    e.preventDefault();
    if (!canAdd) return;
    update([...rows, { key: nextKey, name: pick }]);
    setNextKey(nextKey + 1);
    setDraft('');
  };
  const submit = () => {
    if (!valid || !changed) return;
    save.mutate({ spaceId: space.id, topicMap: names }, { onSuccess: onDone });
  };

  return (
    <div className="flex flex-col gap-5">
      {rows.length ? (
        <ol className="m-0 flex list-none flex-col gap-2 p-0">
          {rows.map((r, i) => {
            const err = problem(r.name.trim());
            const label = r.name.trim() || `topic ${i + 1}`;
            return (
              <li key={r.key} className="flex flex-col gap-1">
                <div className="flex items-center gap-1">
                  <Input
                    aria-label={`Topic ${i + 1}`}
                    aria-invalid={!!err || undefined}
                    aria-describedby={err ? `${newId}-err-${r.key}` : undefined}
                    maxLength={MAX_NAME}
                    value={r.name}
                    disabled={save.isPending}
                    onChange={(e) =>
                      update(
                        rows.map((x) => (x.key === r.key ? { ...x, name: e.target.value } : x)),
                      )
                    }
                    className="min-w-0 flex-1"
                  />
                  <Button
                    size="icon-sm"
                    variant="ghost"
                    aria-label={`Move ${label} up`}
                    disabled={i === 0 || save.isPending}
                    onClick={() => move(i, -1)}
                  >
                    <ArrowUp aria-hidden />
                  </Button>
                  <Button
                    size="icon-sm"
                    variant="ghost"
                    aria-label={`Move ${label} down`}
                    disabled={i === rows.length - 1 || save.isPending}
                    onClick={() => move(i, 1)}
                  >
                    <ArrowDown aria-hidden />
                  </Button>
                  <Button
                    size="icon-sm"
                    variant="ghost"
                    aria-label={`Remove ${label}`}
                    disabled={save.isPending}
                    onClick={() => update(rows.filter((x) => x.key !== r.key))}
                  >
                    <X aria-hidden />
                  </Button>
                </div>
                {err && (
                  <span id={`${newId}-err-${r.key}`} className="text-sm text-destructive">
                    {err}
                  </span>
                )}
              </li>
            );
          })}
        </ol>
      ) : (
        <Muted>No topics. Add the first one below.</Muted>
      )}

      <form className="flex flex-col gap-1" onSubmit={add}>
        <label htmlFor={newId} className="text-sm font-medium">
          Add a topic
        </label>
        <div className="flex gap-2">
          <Input
            id={newId}
            maxLength={MAX_NAME}
            placeholder="e.g. Evaluation"
            autoComplete="off"
            value={draft}
            disabled={save.isPending}
            onChange={(e) => setDraft(e.target.value)}
            className="min-w-0 flex-1"
          />
          <Button type="submit" variant="outline" disabled={!canAdd}>
            Add
          </Button>
        </div>
        {rows.length >= MAX_TOPICS ? (
          <span className="text-sm text-si-muted">A space has at most {MAX_TOPICS} topics.</span>
        ) : pick && seen.has(pick.toLowerCase()) ? (
          <span className="text-sm text-si-muted">That topic is already listed.</span>
        ) : null}
      </form>

      <Uncovered spaceId={space.id} />

      {renamed && (
        <Muted>
          Renaming a topic here does not rename its hub page: until an agent moves the page, the
          topic shows no page.
        </Muted>
      )}
      {save.error && <ErrorText error={save.error} />}
      <DialogActions>
        <Button variant="ghost" onClick={onDone} disabled={save.isPending}>
          Cancel
        </Button>
        <Button onClick={submit} disabled={!valid || !changed || save.isPending}>
          {save.isPending ? 'Saving…' : 'Save topics'}
        </Button>
      </DialogActions>
    </div>
  );
}

/** Groups of pages no topic covers, as wiki.communities finds them: candidates for a topic. */
function Uncovered({ spaceId }: { spaceId: string }) {
  const headingId = useId();
  const groups = useOp(qk.uncoveredCommunities(spaceId), 'wiki.communities', {
    showId: spaceId,
    uncovered: true,
    pagesPerCommunity: 4,
    limit: 5,
  });
  return (
    <section aria-labelledby={headingId} className="flex flex-col gap-2">
      <h3 id={headingId} className="m-0 text-sm font-medium">
        Pages no topic covers
      </h3>
      {groups.error ? (
        <LoadError what="the uncovered pages" query={groups} />
      ) : !groups.data ? (
        <Loading />
      ) : groups.data.communities.length === 0 ? (
        <Muted>Every group of related pages sits mostly under one topic.</Muted>
      ) : (
        <>
          <Muted>
            Related pages that no single topic holds. If one of these is a theme of its own, add it
            as a topic.
          </Muted>
          <ul className="m-0 flex list-none flex-col gap-2 p-0 text-sm">
            {groups.data.communities.map((c) => {
              const more = c.size - c.pages.length;
              return (
                <li key={c.id} className="rounded-card border border-si-line px-3 py-2">
                  <span className="break-words">{c.pages.map((p) => p.title).join(' · ')}</span>
                  {more > 0 && (
                    <span className="text-si-muted"> and {plural(more, 'more page')}</span>
                  )}
                  {c.mainHub && (
                    <div className="text-si-dim">
                      Most under {c.mainHub.title} ({Math.round(c.mainHub.share * 100)}%)
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
          {groups.data.total > groups.data.communities.length && (
            <Muted>
              {plural(groups.data.total - groups.data.communities.length, 'more group')} not shown.
            </Muted>
          )}
        </>
      )}
    </section>
  );
}
