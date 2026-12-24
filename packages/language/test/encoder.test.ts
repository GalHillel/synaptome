import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ENCODER_DIMENSIONS, ENCODER_TOKENS, Encoder, ROW_BYTES, readRow } from '../src/encoder';
import { ENCODER_FILES } from '../src/index';
import { rowOf, writeSmallEncoder } from './small-encoder';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'synaptome-encoder-'));
afterAll(() => fs.rmSync(root, { recursive: true, force: true }));
const dot = (a: Float32Array, b: Float32Array) => a.reduce((n, x, i) => n + x * b[i], 0);

describe('a row of the word table', () => {
  it('holds sixteen steps for each value and one scale for each block', () => {
    const row = rowOf((i) => (i % 16) - 8, 0.5);
    const view = new DataView(row.buffer, row.byteOffset, ROW_BYTES);
    view.setFloat16(ENCODER_DIMENSIONS / 2 + 2, 2, true);
    const out = new Float32Array(ENCODER_DIMENSIONS + 3);
    readRow(view, out, 3);
    expect([...out.slice(0, 6)]).toEqual([0, 0, 0, -4, -3.5, -3]);
    expect(out[3 + 31]).toBe(3.5);
    expect([out[3 + 32], out[3 + 63], out[3 + 64]]).toEqual([-16, 14, -4]);
  });
});

describe('the encoder', () => {
  let encoder: Encoder;
  beforeAll(async () => { encoder = await Encoder.open(writeSmallEncoder(path.join(root, 'small'), ['write', 'notes', 'test'])); });
  afterAll(() => encoder.close());

  it('gives the mean of its words with the length one', async () => {
    const both = await encoder.encode('Write notes');
    expect(both).toHaveLength(ENCODER_DIMENSIONS);
    expect(dot(both, both)).toBeCloseTo(1, 5);
    expect([both[0], both[1], both[2], both[3]].map((x) => Number(x.toFixed(4)))).toEqual([0, 0.7071, 0.7071, 0]);
    expect(dot(both, await encoder.encode('notes'))).toBeCloseTo(Math.SQRT1_2, 5);
    expect(dot(both, await encoder.encode('test'))).toBeCloseTo(0, 5);
  });

  it('reads only the beginning of a long text', async () => {
    const start = await encoder.encode('write '.repeat(ENCODER_TOKENS));
    expect(await encoder.encode(`${'write '.repeat(ENCODER_TOKENS)}test test`)).toEqual(start);
  });

  it('gives a vector without a direction for an empty text', async () => {
    const none = await encoder.encode('');
    expect(none.every((x) => x === 0)).toBe(true);
  });

  it('says so when the table does not belong to the tokenizer', async () => {
    const folder = writeSmallEncoder(path.join(root, 'short'), ['write', 'notes']);
    fs.truncateSync(path.join(folder, 'table.bin'), ROW_BYTES * 2);
    const short = await Encoder.open(folder);
    await expect(short.encode('write')).resolves.toBeDefined();
    await expect(short.encode('notes')).rejects.toThrow('The word table of the encoder has no row 2; install Synaptome again');
    await short.close();
  });

  it.each(ENCODER_FILES)('does not open without %s', async (name) => {
    const folder = writeSmallEncoder(path.join(root, `without-${name}`), ['write']);
    fs.rmSync(path.join(folder, name));
    await expect(Encoder.open(folder)).rejects.toThrow(/ENOENT/);
  });
});
