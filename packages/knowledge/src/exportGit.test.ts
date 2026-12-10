import { describe, expect, it } from 'vitest';
import { safeExportPath } from './exportGit.ts';
import { slugOf } from './study.ts';

describe('export path and name sanitising', () => {
  it('allows the plugin tree', () => {
    for (const p of [
      '.claude-plugin/plugin.json',
      'skills/claude-retries/SKILL.md',
      'agents/a.md',
      'SOURCES.md',
    ])
      expect(safeExportPath(p)).toBe(p);
  });
  it('refuses escapes, .git and dotfiles', () => {
    for (const p of [
      '../x',
      'a/../../x',
      '/etc/passwd',
      '.git/config',
      'skills/.git/hooks/pre-commit',
      '.GIT/x',
      '.github/workflows/x.yml',
      'skills/a/.hidden',
      '.gitattributes',
      '',
    ])
      expect(() => safeExportPath(p), p).toThrow();
  });
  it('slugs names into one safe segment', () => {
    expect(slugOf('Claude retries')).toBe('claude-retries');
    expect(slugOf('../../.git')).toBe('git');
    expect(slugOf('.hidden name')).toBe('hidden-name');
    expect(slugOf('a/b\\c')).toBe('abc');
    expect(slugOf('***')).toBe('unnamed');
  });
});
