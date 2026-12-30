/*
repl-overlap.test.mjs - fork addition (issue #3): of overlapping evaluates, the newest one wins
*/

import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest';
import { repl } from '../repl.mjs';
import { evalScope } from '../evaluate.mjs';
import * as core from '../index.mjs';

const noop = () => {};
let gates;

beforeAll(async () => {
  await evalScope(core);
  // `await until("x")` in the code waits for open("x"), as `await samples(…)` waits for the network
  globalThis.until = (name) => new Promise((resolve) => (gates[name] = resolve));
});
afterAll(() => delete globalThis.until);
beforeEach(() => (gates = {}));

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));
const open = async (name) => {
  gates[name]();
  await settle();
};

const setup = () => {
  const landed = [];
  const errors = [];
  const r = repl({
    getTime: () => 0,
    defaultOutput: noop,
    setInterval: () => 0,
    clearInterval: noop,
    transpiler: (code) => ({ output: code }), // so the code may await; it returns its pattern
    afterEval: ({ code }) => landed.push(code),
    onEvalError: (error) => errors.push(error.message),
  });
  return { r, landed, errors };
};
const sounds = (r) =>
  r.scheduler.pattern
    .queryArc(0, 1)
    .map((h) => h.value.s)
    .sort();

describe('overlapping evaluates: the newest wins', () => {
  it('a slow older run that finishes later does not replace the newer code, and resolves as it did', async () => {
    const { r, landed } = setup();
    const old = r.evaluate('await until("old"); return s("old")');
    await settle();
    const pattern = await r.evaluate('return s("new")');
    await open('old');
    expect(sounds(r)).toEqual(['new']);
    expect(await old).toBe(pattern);
    expect(landed).toEqual(['return s("new")']);
    expect(r.state.pending).toBe(false);
  });

  it('an older run never changes the tempo once a newer one began', async () => {
    const { r } = setup();
    r.evaluate('await until("old"); setcps(2); return s("old")');
    await settle();
    await r.evaluate('setcps(1); return s("new")');
    await open('old');
    expect(r.scheduler.cps).toBe(1);
  });

  it('an older run that fails later shows no error', async () => {
    const { r, errors } = setup();
    r.evaluate('await until("old"); throw new Error("stale")');
    await settle();
    await r.evaluate('return s("new")');
    await open('old');
    expect(errors).toEqual([]);
    expect(r.state.evalError).toBeUndefined();
  });

  it('$: patterns of an older run waiting for the same samples are not mixed into the newer code', async () => {
    const { r } = setup();
    let load;
    const loading = new Promise((resolve) => (load = resolve));
    globalThis.until = () => loading;
    try {
      const old = r.evaluate(`await until(); s("old").p('$')`);
      await settle();
      const newer = r.evaluate(`await until(); s("new").p('$')`);
      await settle();
      load();
      await Promise.all([old, newer]);
      expect(sounds(r)).toEqual(['new']);
      expect(r.state.layers.map((layer) => layer.id)).toEqual(['$0']);
    } finally {
      globalThis.until = (name) => new Promise((resolve) => (gates[name] = resolve));
    }
  });

  it('an overtaken run that never finishes resolves as the newest does', async () => {
    const { r } = setup();
    const hung = r.evaluate('await until("ever"); return s("hung")');
    await settle();
    const pattern = await r.evaluate('return s("new")');
    expect(await hung).toBe(pattern);
  });

  it('negative: functions of code that landed keep their setcps, whatever is evaluated later', async () => {
    const { r } = setup();
    vi.spyOn(console, 'error').mockImplementation(noop);
    await r.evaluate('globalThis.bump = () => setcps(2); return s("a")');
    await r.evaluate('throw new Error("typo")');
    globalThis.bump();
    expect(r.scheduler.cps).toBe(2);
    delete globalThis.bump;
    console.error.mockRestore();
  });

  it('negative: runs that do not overlap each land', async () => {
    const { r, landed } = setup();
    await r.evaluate('return s("a")');
    await r.evaluate('return s("b")');
    expect(landed).toHaveLength(2);
    expect(sounds(r)).toEqual(['b']);
  });

  it('negative: when the newest fails, its error shows and what played before stays', async () => {
    const { r, errors } = setup();
    vi.spyOn(console, 'error').mockImplementation(noop);
    await r.evaluate('return s("playing")');
    const old = r.evaluate('await until("old"); return s("old")');
    await settle();
    await r.evaluate('throw new Error("broken")');
    await open('old');
    expect(await old).toBeUndefined();
    expect(errors).toEqual(['broken']);
    expect(sounds(r)).toEqual(['playing']);
    console.error.mockRestore();
  });
});
