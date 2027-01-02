/**
 * What restoring an older version of a track would change (spec 034): a line diff, and for a multitrack
 * one per step. `added` lines are in the version and not in the track now; `removed` ones the reverse.
 */
import { hasSteps, type MultitrackFields } from './multitrack';

export interface DiffLine {
  type: 'same' | 'added' | 'removed';
  text: string;
}

/** Cells in the comparison table: about 2000 changed lines against 2000. More would stall the page. */
export const MAX_DIFF_CELLS = 4_000_000;

const linesOf = (text: string) => (text === '' ? [] : text.split('\n'));

/**
 * From `now` to `version`, every line in order. `coarse`: the part that differs was too long to compare
 * line by line, so all of it is shown as removed and then added.
 */
export function diffLines(now: string, version: string): { lines: DiffLine[]; coarse: boolean } {
  const a = linesOf(now);
  const b = linesOf(version);
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start++;
  let endA = a.length;
  let endB = b.length;
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) {
    endA--;
    endB--;
  }
  const lines: DiffLine[] = a.slice(0, start).map((text) => ({ type: 'same', text }));
  const n = endA - start;
  const m = endB - start;
  const coarse = n * m > MAX_DIFF_CELLS;

  let i = 0;
  let j = 0;
  if (!coarse && n && m) {
    // common[i][j]: the longest common subsequence of what's left of both from there.
    const width = m + 1;
    const common = new Uint32Array((n + 1) * width);
    for (let x = n - 1; x >= 0; x--) {
      for (let y = m - 1; y >= 0; y--) {
        common[x * width + y] =
          a[start + x] === b[start + y]
            ? common[(x + 1) * width + y + 1] + 1
            : Math.max(common[(x + 1) * width + y], common[x * width + y + 1]);
      }
    }
    while (i < n && j < m) {
      if (a[start + i] === b[start + j]) {
        lines.push({ type: 'same', text: a[start + i] });
        i++;
        j++;
      } else if (common[(i + 1) * width + j] >= common[i * width + j + 1]) {
        lines.push({ type: 'removed', text: a[start + i++] });
      } else {
        lines.push({ type: 'added', text: b[start + j++] });
      }
    }
  }
  while (i < n) lines.push({ type: 'removed', text: a[start + i++] });
  while (j < m) lines.push({ type: 'added', text: b[start + j++] });
  for (const text of a.slice(endA)) lines.push({ type: 'same', text });
  return { lines, coarse };
}

export interface DiffSection {
  key: string;
  /** The step's name in the version, or now if the version doesn't have it. Null for a plain track. */
  name: string | null;
  /** Its name now, if the version calls it something else. */
  renamedFrom: string | null;
  status: 'same' | 'changed' | 'added' | 'removed';
  /** The version's code; empty for a step it doesn't have. */
  code: string;
  lines: DiffLine[];
  coarse: boolean;
}

interface Part {
  id: string | null;
  name: string | null;
  code: string;
}

const partsOf = (track: MultitrackFields): Part[] =>
  hasSteps(track)
    ? track.steps!.map((step) => ({ id: step.id ?? null, name: step.name ?? '', code: step.code ?? '' }))
    : [{ id: null, name: null, code: track.code }];

/** The version's steps in its order, then the steps it doesn't have. */
export function diffVersion(now: MultitrackFields, version: MultitrackFields): DiffSection[] {
  const left = partsOf(now);
  const wanted = partsOf(version);
  const pairs = new Map<Part, Part>();
  const pair = (matches: (v: Part, n: Part) => boolean) => {
    for (const v of wanted) {
      const found = pairs.has(v) ? -1 : left.findIndex((n) => matches(v, n));
      if (found >= 0) pairs.set(v, left.splice(found, 1)[0]);
    }
  };
  pair((v, n) => v.id !== null && v.id === n.id);
  pair((v, n) => v.name === n.name);
  // One side is a plain track (it was converted since): its text belongs to a single step.
  pair((v, n) => v.name === null || n.name === null);

  const section = (version: Part | null, now: Part | null, key: string): DiffSection => {
    const renamedFrom = version && now && version.name !== now.name ? now.name : null;
    const same = version?.code === now?.code && !renamedFrom;
    return {
      key,
      name: version ? version.name : now!.name,
      renamedFrom,
      status: !version ? 'removed' : !now ? 'added' : same ? 'same' : 'changed',
      code: version?.code ?? '',
      ...diffLines(now?.code ?? '', version?.code ?? ''),
    };
  };
  return [
    ...wanted.map((v, i) => section(v, pairs.get(v) ?? null, `v${i}`)),
    ...left.map((n, i) => section(null, n, `n${i}`)),
  ];
}
