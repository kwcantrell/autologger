import { describe, expect, it } from 'vitest';
import { buildResolver } from './resolver';

const page = (id: string, title: string, aliases: string[] = []) => ({ id, title, aliases });

describe('buildResolver', () => {
  it('resolves titles before aliases, own pages before the team layer', () => {
    const resolve = buildResolver(
      [page('a', 'Tool use', ['Tools']), page('b', 'Tools guide')],
      [page('t', 'Tool  Use'), page('u', 'Evals')],
    );
    expect(resolve('tool use')?.id).toBe('a');
    expect(resolve(' TOOLS ')?.id).toBe('a');
    expect(resolve('Evals')?.id).toBe('u');
    expect(resolve('Missing')).toBeNull();
  });
  it('links down to a space page only when one space uses the name', () => {
    const resolve = buildResolver(
      [],
      [],
      [[page('x', 'Only here'), page('y', 'Shared')], [page('z', 'Shared')]],
    );
    expect(resolve('Only here')?.id).toBe('x');
    expect(resolve('Shared')).toBeNull();
  });
});
