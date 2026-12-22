// @vitest-environment node
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { checkRelease, tagMessageToNotes } from '../../../scripts/kalponik-release-check.mjs';

const published = (v: string) => ({ tag_name: `kalponik-v${v}`, draft: false, prerelease: false });
const draft = (v: string) => ({ tag_name: `kalponik-v${v}`, draft: true, prerelease: false });
const check = (tag: string, releases: object[], over: object = {}) =>
  checkRelease({ tag, tagType: 'tag', message: 'A change\n', releases, ...over });

describe('tagMessageToNotes', () => {
  it('reads one change per line, the first line included', () => {
    expect(tagMessageToNotes('First\n- Second\n\nThird\n')).toEqual(['First', 'Second', 'Third']);
  });

  it('leaves out the signature of a signed tag', () => {
    for (const kind of ['PGP', 'SSH']) {
      const signature = `-----BEGIN ${kind} SIGNATURE-----\nabc\n-----END ${kind} SIGNATURE-----\n`;
      expect(tagMessageToNotes(`First\nSecond\n${signature}`)).toEqual(['First', 'Second']);
    }
  });
});

describe('checkRelease', () => {
  it('accepts a version higher than the last one, comparing numbers', () => {
    const releases = [published('0.12.9'), published('0.12.10')];
    expect(check('kalponik-v0.12.11', releases)).toEqual({
      version: '0.12.11',
      notes: ['A change'],
      draft: false,
    });
    expect(check('kalponik-v0.13.0', releases).version).toBe('0.13.0');
    expect(check('kalponik-v0.0.1', []).version).toBe('0.0.1');
  });

  it('refuses a lower version, wherever the last one is in the list', () => {
    const releases = [published('0.12.8'), published('0.12.10'), published('0.12.9')];
    expect(() => check('kalponik-v0.12.7', releases)).toThrow(/not higher than.*0\.12\.10/);
    expect(() => check('kalponik-v0.11.99', releases)).toThrow(/not higher/);
  });

  it('refuses a version already published, also as a prerelease', () => {
    expect(() => check('kalponik-v0.12.10', [published('0.12.10')])).toThrow(/already published/);
    const prerelease = { ...published('0.12.11'), prerelease: true };
    expect(() => check('kalponik-v0.12.11', [prerelease])).toThrow(/already published/);
  });

  it('ignores drafts of other versions, prereleases and other tags', () => {
    const releases = [
      published('0.12.10'),
      draft('0.12.20'),
      { ...published('0.12.21'), prerelease: true },
      { tag_name: 'v9.9.9', draft: false, prerelease: false },
    ];
    expect(check('kalponik-v0.12.11', releases).version).toBe('0.12.11');
  });

  it('reuses the draft of a failed run, but not when there are two', () => {
    const releases = [published('0.12.10'), draft('0.12.11')];
    expect(check('kalponik-v0.12.11', releases).draft).toBe(true);
    expect(() => check('kalponik-v0.12.11', [...releases, draft('0.12.11')])).toThrow(/2 draft/);
  });

  it('refuses tags the phone or Android could not order', () => {
    for (const v of ['0.12', '0.12.11-beta', '0.12.011', '0.12.1000', '', '0.12.11\n']) {
      expect(() => check(`kalponik-v${v}`, [])).toThrow(/must look like/);
    }
  });

  it('refuses a tag without a message or notes', () => {
    expect(() => check('kalponik-v0.12.11', [], { tagType: 'commit' })).toThrow(/no message/);
    expect(() => check('kalponik-v0.12.11', [], { message: '\n# Title\n' })).toThrow(/no release/);
  });
});

describe('CLI', () => {
  const dir = mkdtempSync(join(tmpdir(), 'kalponik-release-check-'));
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  const run = (tag: string) => {
    const file = (name: string) => join(dir, name);
    writeFileSync(file('message.txt'), 'First\nSecond\n');
    writeFileSync(file('releases.ndjson'), JSON.stringify(published('0.12.10')));
    const script = join(__dirname, '../../../scripts/kalponik-release-check.mjs');
    const args = ['--tag', tag, '--tag-type', 'tag', '--message-file', file('message.txt')];
    args.push('--releases', file('releases.ndjson'), '--notes-out', file('notes.md'));
    return spawnSync(process.execPath, [script, ...args], { encoding: 'utf8' });
  };

  it('prints the step outputs and writes the notes', () => {
    const result = run('kalponik-v0.12.11');
    expect(result.status).toBe(0);
    expect(result.stdout).toBe('version=0.12.11\ndraft=false\n');
    expect(readFileSync(join(dir, 'notes.md'), 'utf8')).toBe('- First\n- Second\n');
  });

  it('exits 1 with a GitHub error line and no outputs', () => {
    const result = run('kalponik-v0.12.9');
    expect(result.status).toBe(1);
    expect(result.stdout).toBe('');
    expect(result.stderr).toMatch(/^::error::0\.12\.9 is not higher/);
  });
});
