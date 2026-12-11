// Name extraction for the space's stt profile (pure; no database).
import { describe, expect, it } from 'vitest';
import { namesIn, wordUsage } from './sttProfile.ts';

describe('namesIn', () => {
  const claims = [
    'Because Claude reads the whole file, give Claude the data it needs.',
    'Build evals before you build the agent; data beats intuition.',
    'Define success criteria first. Review the code that Claude Code writes.',
    'Host it on Managed Agents or the Agent SDK; run `claude -p` in CI with Datadog traces.',
    'Researchers at Anthropic found that agents need clear tools.',
    'Teams building effective agents keep tools small.',
    'Merged results go to Datadog.',
  ];
  const usage = wordUsage(claims);

  it('skips sentence starts and ordinary words, keeps names', () => {
    const names = claims.flatMap((c) => namesIn(c, usage));
    expect(names).toEqual(
      expect.arrayContaining([
        'Claude',
        'Claude Code',
        'Managed Agents',
        'Agent SDK',
        'CI',
        'Datadog',
      ]),
    );
    for (const w of ['Because', 'Build', 'Define', 'Review', 'Merged', 'Host', 'Researchers'])
      expect(names).not.toContain(w);
  });

  it('reads Title Case titles by naming words only, without possessives', () => {
    expect(namesIn('Building Effective Agents With Claude Code', usage)).toEqual(['Claude Code']);
    // a new space knows no ordinary words yet: a run of capitals in a title stays a name
    expect(namesIn('Talk 1 on the Model Context Protocol', wordUsage([]))).toEqual([
      'Model Context Protocol',
    ]);
    expect(namesIn("What Anthropic's Researchers Found", usage)).toEqual(['Anthropic']);
  });
});
