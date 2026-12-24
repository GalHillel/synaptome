import fs from 'node:fs';
import path from 'node:path';
import { ENCODER_DIMENSIONS, ROW_BYTES } from '../src/encoder';

const varint = (n: number): number[] => (n < 128 ? [n] : [(n & 127) | 128, ...varint(n >>> 7)]);
const number = (field: number, value: number) => Buffer.from([...varint(field << 3), ...varint(value)]);
const part = (field: number, ...content: (Buffer | string)[]) => {
  const body = Buffer.concat(content.map((x) => Buffer.from(x as string)));
  return Buffer.concat([Buffer.from([...varint((field << 3) | 2), ...varint(body.length)]), body]);
};
const FLOAT = 1;
const INT64 = 7;
const value = (field: number, name: string, type: number, dimensions: (string | number)[]) =>
  part(field, part(1, name), part(2, part(1, number(1, type), part(2, ...dimensions.map((d) => part(1, typeof d === 'number' ? number(1, d) : part(2, d)))))));

const sameAsItsInput = () => part(7,
  part(1, part(1, 'meanings'), part(2, 'states'), part(4, 'Identity')),
  part(2, 'small'),
  value(11, 'input_ids', INT64, ['batch', 'length']),
  value(11, 'attention_mask', INT64, ['batch', 'length']),
  value(11, 'meanings', FLOAT, ['batch', 'length', ENCODER_DIMENSIONS]),
  value(12, 'states', FLOAT, ['batch', 'length', ENCODER_DIMENSIONS]));

export function rowOf(values: (i: number) => number, scale = 1): Buffer {
  const row = Buffer.alloc(ROW_BYTES);
  const view = new DataView(row.buffer, row.byteOffset, ROW_BYTES);
  for (let i = 0; i < ENCODER_DIMENSIONS; i++) row[i >> 1] |= (values(i) + 8) << (i & 1 ? 4 : 0);
  for (let at = ENCODER_DIMENSIONS / 2; at < ROW_BYTES; at += 2) view.setFloat16(at, scale, true);
  return row;
}

export function writeSmallEncoder(folder: string, words: string[]): string {
  fs.mkdirSync(folder, { recursive: true });
  const vocabulary = Object.fromEntries(['[UNK]', ...words].map((word, id) => [word, id]));
  fs.writeFileSync(path.join(folder, 'model.onnx'), Buffer.concat([number(1, 8), part(8, number(2, 17)), sameAsItsInput()]));
  fs.writeFileSync(path.join(folder, 'table.bin'), Buffer.concat(Object.values(vocabulary).map((id) => rowOf((i) => (i === id ? 7 : 0)))));
  fs.writeFileSync(path.join(folder, 'tokenizer.json'), JSON.stringify({ version: '1.0', added_tokens: [], normalizer: { type: 'Lowercase' }, pre_tokenizer: { type: 'Whitespace' }, post_processor: null, decoder: null, model: { type: 'WordPiece', unk_token: '[UNK]', continuing_subword_prefix: '##', max_input_chars_per_word: 100, vocab: vocabulary } }));
  fs.writeFileSync(path.join(folder, 'tokenizer_config.json'), '{}');
  return folder;
}
