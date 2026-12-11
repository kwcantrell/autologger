import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { transcriptionOptionsFor } from '../worker/handlers.ts';
import { asAgent, call, failsWith, makeUser, resetDb, setupDb, studio } from './harness.ts';

beforeAll(setupDb);
beforeEach(resetDb);

describe('show setup over MCP', () => {
  it('an owner’s agent creates a show and its buttons; changes are logged and undoable', async () => {
    const owner = await makeUser('owner@example.com');
    const team = await call(owner, 'teams.create', { name: 'Studio' });
    const agent = asAgent(owner);

    const show = await call(agent, 'shows.create', { teamId: team.id, name: 'Math Videos' });
    expect(show.access).toBe('manage');
    const defaults = await call(agent, 'categories.list', { showId: show.id });
    expect(defaults.map((c) => c.name)).toEqual(['Scene', 'Audio issue', 'Note']);

    await call(agent, 'shows.update', { showId: show.id, titleSuffix: 'episode' });

    const saved = await call(agent, 'categories.save', {
      showId: show.id,
      categories: [
        { id: defaults[0]!.id, name: 'Chapter', color: '#3B82F6', kind: 'button' },
        { name: 'Proof', color: '#22c55e', kind: 'dropdown', options: ['Start', 'End'] },
        { name: 'On screen', color: '#eab308', kind: 'toggle', onLabel: 'Show', offLabel: 'Hide' },
      ],
    });
    expect(saved.map((c) => [c.position, c.name, c.kind])).toEqual([
      [0, 'Chapter', 'button'],
      [1, 'Proof', 'dropdown'],
      [2, 'On screen', 'toggle'],
    ]);

    const all = await call(agent, 'changes.list', { showId: show.id });
    expect(all.every((c) => c.via === 'mcp')).toBe(true);
    expect(all.find((c) => c.entity === 'show_settings')?.summary).toBe('Changed title suffix');
    const log = all.filter((c) => c.entity === 'category');
    const summaries = (kind: string) =>
      log
        .filter((c) => c.kind === kind)
        .map((c) => c.summary)
        .sort();
    expect(summaries('create')).toEqual(
      [
        'Added default button “Scene”',
        'Added default button “Audio issue”',
        'Added default button “Note”',
        'Added button “Proof”',
        'Added button “On screen”',
      ].sort(),
    );
    expect(summaries('update')).toEqual(['Edited button “Chapter”']);
    expect(summaries('delete')).toEqual(
      ['Removed button “Audio issue”', 'Removed button “Note”'].sort(),
    );

    const rename = log.find((c) => c.kind === 'update')!;
    await call(agent, 'changes.revert', { changeId: rename.id });
    expect((await call(agent, 'categories.list', { showId: show.id }))[0]!.name).toBe('Scene');
  });

  it('members and outsiders cannot create shows or change buttons', async () => {
    const owner = await makeUser('owner@example.com');
    const team = await call(owner, 'teams.create', { name: 'Studio' });
    const show = await call(owner, 'shows.create', { teamId: team.id, name: 'Math Videos' });
    const member = asAgent(await makeUser('member@example.com'));
    await call(owner, 'teams.invite', { teamId: team.id, email: 'member@example.com' });
    const outsider = asAgent(await makeUser('outsider@example.com'));

    await failsWith(call(member, 'shows.create', { teamId: team.id, name: 'X' }), 'forbidden');
    await failsWith(call(outsider, 'shows.create', { teamId: team.id, name: 'X' }), 'not_found');
    // Without a grant the member cannot see the show at all.
    await failsWith(
      call(member, 'categories.save', { showId: show.id, categories: [] }),
      'not_found',
    );
    await call(owner, 'teams.setGrant', {
      teamId: team.id,
      userId: member.user.id,
      showId: show.id,
      access: 'write',
    });
    await failsWith(
      call(member, 'categories.save', { showId: show.id, categories: [] }),
      'forbidden',
    );
    await failsWith(call(member, 'shows.update', { showId: show.id, name: 'Y' }), 'forbidden');
    await failsWith(call(asAgent(owner), 'shows.delete', { showId: show.id }), 'not_found');
  });
});

describe('show transcription settings', () => {
  it('default to smart formatting with no key terms, and shows.update persists them', async () => {
    const { owner, show, session } = await studio();
    expect(show).toMatchObject({ smartFormat: true, keyTerms: [] });
    expect(await transcriptionOptionsFor(session.id)).toEqual({ smartFormat: true, keyTerms: [] });

    const updated = await call(owner, 'shows.update', {
      showId: show.id,
      smartFormat: false,
      keyTerms: [' dx ', 'L’Hôpital', 'dx'],
    });
    expect(updated).toMatchObject({ smartFormat: false, keyTerms: ['dx', 'L’Hôpital'] });
    expect(await call(owner, 'shows.get', { showId: show.id })).toMatchObject({
      smartFormat: false,
      keyTerms: ['dx', 'L’Hôpital'],
    });
    // The transcribe job reads them when it runs, so a retranscribe uses the new settings.
    expect(await transcriptionOptionsFor(session.id)).toEqual({
      smartFormat: false,
      keyTerms: ['dx', 'L’Hôpital'],
    });

    // Other fields leave them alone; [] clears the list.
    await call(owner, 'shows.update', { showId: show.id, name: 'Calculus' });
    expect(await call(owner, 'shows.get', { showId: show.id })).toMatchObject({
      smartFormat: false,
      keyTerms: ['dx', 'L’Hôpital'],
    });
    await call(owner, 'shows.update', { showId: show.id, keyTerms: [] });
    expect((await call(owner, 'shows.get', { showId: show.id })).keyTerms).toEqual([]);

    await failsWith(
      call(owner, 'shows.update', {
        showId: show.id,
        keyTerms: Array.from({ length: 51 }, (_, i) => `t${i}`),
      }),
      'bad_request',
    );
  });

  it('only owners and admins can change them', async () => {
    const { owner, team, show } = await studio();
    const member = await makeUser('member@example.com');
    await call(owner, 'teams.invite', { teamId: team.id, email: 'member@example.com' });
    await failsWith(
      call(member, 'shows.update', { showId: show.id, smartFormat: false }),
      'not_found',
    );
    await call(owner, 'teams.setGrant', {
      teamId: team.id,
      userId: member.user.id,
      showId: show.id,
      access: 'write',
    });
    await failsWith(
      call(member, 'shows.update', { showId: show.id, keyTerms: ['dx'] }),
      'forbidden',
    );
    expect(await call(owner, 'shows.get', { showId: show.id })).toMatchObject({
      smartFormat: true,
      keyTerms: [],
    });
  });
});

describe('show settings in the change log', () => {
  it('records what shows.update changed and undoes it, per entity, until it moves on', async () => {
    const { owner, show } = await studio();
    const rules = [{ find: 'doctor', replace: 'dr', wholeWord: true }];
    await call(owner, 'shows.update', {
      showId: show.id,
      name: show.name,
      keyTerms: ['dx'],
      transcriptRules: rules,
    });
    const log = await call(owner, 'changes.list', { showId: show.id, sessionId: null });
    const tx = log.find((c) => c.entity === 'show_transcription')!;
    // The unchanged name records nothing; the call's two settings are one change.
    expect(log.filter((c) => c.entity.startsWith('show_'))).toHaveLength(1);
    expect(tx.summary).toBe('Changed key terms, transcript rules');

    await call(owner, 'shows.update', { showId: show.id, name: 'Calculus', smartFormat: false });
    const later = await call(owner, 'changes.list', { showId: show.id, sessionId: null });
    const renamed = later.find((c) => c.entity === 'show_settings')!;
    expect(renamed.summary).toBe('Changed name');
    // smartFormat is now the latest show_transcription change, so the key terms wait for it.
    await failsWith(call(owner, 'changes.revert', { changeId: tx.id }), 'conflict');

    // Undoing the rename leaves the transcription settings alone.
    await call(owner, 'changes.revert', { changeId: renamed.id });
    expect(await call(owner, 'shows.get', { showId: show.id })).toMatchObject({
      name: show.name,
      smartFormat: false,
      keyTerms: ['dx'],
    });
    const flip = later.find((c) => c.entity === 'show_transcription' && c.id !== tx.id)!;
    await call(owner, 'changes.revert', { changeId: flip.id });
    await call(owner, 'changes.revert', { changeId: tx.id });
    expect(await call(owner, 'shows.get', { showId: show.id })).toMatchObject({
      smartFormat: true,
      keyTerms: [],
      transcriptRules: [],
    });

    // nextEpisode moves on with every new session: its change is no longer undoable then.
    await call(owner, 'shows.update', { showId: show.id, nextEpisode: 7 });
    const [bump] = await call(owner, 'changes.list', { showId: show.id, entity: 'show_settings' });
    await call(owner, 'sessions.create', { showId: show.id });
    await failsWith(call(owner, 'changes.revert', { changeId: bump!.id }), 'conflict');
  });

  it('redoes, needs show management, and keeps transcript.promote undoable', async () => {
    const { owner, team, show, session } = await studio();
    await call(owner, 'transcript.promote', { sessionId: session.id, keyTerms: ['Kreischer'] });
    await call(owner, 'shows.update', { showId: show.id, keyTerms: ['Kreischer', 'dx'] });
    const [update, promote] = await call(owner, 'changes.list', {
      showId: show.id,
      entity: 'show_transcription',
    });
    // The promote is no longer the latest change to the show's transcription settings.
    await failsWith(call(owner, 'changes.revert', { changeId: promote!.id }), 'conflict');

    const member = await makeUser('member@example.com');
    await call(owner, 'teams.invite', { teamId: team.id, email: member.user.email });
    await call(owner, 'teams.setGrant', {
      teamId: team.id,
      userId: member.user.id,
      showId: show.id,
      access: 'write',
    });
    await failsWith(call(member, 'changes.revert', { changeId: update!.id }), 'forbidden');

    const undo = await call(owner, 'changes.revert', { changeId: update!.id });
    expect((await call(owner, 'shows.get', { showId: show.id })).keyTerms).toEqual(['Kreischer']);
    await call(owner, 'changes.revert', { changeId: undo.id });
    expect((await call(owner, 'shows.get', { showId: show.id })).keyTerms).toEqual([
      'Kreischer',
      'dx',
    ]);
    // Undo the redo, then the promote: back to no key terms.
    const [redo] = await call(owner, 'changes.list', {
      showId: show.id,
      entity: 'show_transcription',
    });
    await call(owner, 'changes.revert', { changeId: redo!.id });
    await call(owner, 'changes.revert', { changeId: promote!.id });
    expect((await call(owner, 'shows.get', { showId: show.id })).keyTerms).toEqual([]);
  });
});
