/** @spec: 034-track-history-and-trash (functional 2.2) */
import { describe, expect, it } from 'vitest';
import { diffLines, diffVersion } from '../lineDiff';

const show = (now: string, version: string) =>
  diffLines(now, version).lines.map((l) => ({ same: ' ', added: '+', removed: '-' })[l.type] + l.text);
const multi = (...steps: Array<[id: string, name: string, code: string]>) => ({
  code: steps[0][2],
  isMultitrack: true,
  steps: steps.map(([id, name, code]) => ({ id, name, code })),
});

describe('diffLines', () => {
  it.each([
    ['equal', 'a\nb', 'a\nb', [' a', ' b']],
    ['both empty', '', '', []],
    ['from nothing', '', 'a', ['+a']],
    ['to nothing', 'a', '', ['-a']],
    ['a changed line in the middle', 'a\nb\nc', 'a\nx\nc', [' a', '-b', '+x', ' c']],
    ['lines around a kept one', 'x\nkeep\ny', 'keep\nz', ['-x', ' keep', '-y', '+z']],
    ['a repeated line removed', 'a\na\nb', 'a\nb', [' a', '-a', ' b']],
    ['a final newline', 'a', 'a\n', [' a', '+']],
  ])('%s', (_name, now, version, expected) => {
    expect(show(now, version)).toEqual(expected);
  });

  it('always rebuilds both texts', () => {
    const now = 'a\nb\nc\na\nb\nd\n';
    const version = 'b\na\nc\nd\nb\n';
    const { lines } = diffLines(now, version);
    const side = (drop: string) =>
      lines
        .filter((l) => l.type !== drop)
        .map((l) => l.text)
        .join('\n');
    expect(side('added')).toBe(now);
    expect(side('removed')).toBe(version);
  });

  it('gives up on line by line for a long change, and still loses nothing', () => {
    const text = (prefix: string) => Array.from({ length: 3000 }, (_, i) => `${prefix}${i}`).join('\n');
    const { lines, coarse } = diffLines(`same\n${text('a')}`, `same\n${text('b')}`);
    expect(coarse).toBe(true);
    expect(lines).toHaveLength(6001);
    expect(lines[0]).toEqual({ type: 'same', text: 'same' });
  });

  it('a small change in a long file is still line by line', () => {
    const long = Array.from({ length: 20000 }, (_, i) => `${i}`);
    const { lines, coarse } = diffLines(long.join('\n'), [...long.slice(0, 9000), 'x', ...long.slice(9000)].join('\n'));
    expect(coarse).toBe(false);
    expect(lines.filter((l) => l.type !== 'same')).toEqual([{ type: 'added', text: 'x' }]);
  });
});

describe('diffVersion', () => {
  it('a plain track is one section with no name', () => {
    expect(diffVersion({ code: 'a' }, { code: 'b' })).toMatchObject([{ name: null, status: 'changed', code: 'b' }]);
  });

  it('pairs steps by id through a rename and a move, and shows the ones only one side has', () => {
    const now = multi(['1', 'Intro', 'i'], ['2', 'Drop', 'd'], ['4', 'New', 'n']);
    const version = multi(['2', 'Chorus', 'd'], ['1', 'Intro', 'i'], ['3', 'Old', 'o']);
    expect(diffVersion(now, version).map((s) => [s.name, s.status, s.renamedFrom])).toEqual([
      ['Chorus', 'changed', 'Drop'],
      ['Intro', 'same', null],
      ['Old', 'added', null],
      ['New', 'removed', null],
    ]);
  });

  it('compares a track converted to a multitrack since with its first step', () => {
    const [first, ...rest] = diffVersion(multi(['1', 'A', 'x'], ['2', 'B', 'y']), { code: 'x' });
    expect(first.lines).toEqual([{ type: 'same', text: 'x' }]);
    expect(rest.map((s) => s.status)).toEqual(['removed']);
  });
});
