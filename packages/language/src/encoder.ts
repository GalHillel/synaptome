import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Tokenizer } from '@huggingface/tokenizers';
import * as ort from 'onnxruntime-web/wasm';

export const ENCODER_DIMENSIONS = 384;

function unit(vector: Float32Array): Float32Array {
  const length = Math.hypot(...vector);
  return length ? vector.map((x) => x / length) : vector;
}
export const ENCODER_TOKENS = 256;
const ENGINE = 'ort-wasm-simd-threaded.wasm';
const BLOCK = 32;
const PACKED = ENCODER_DIMENSIONS / 2;
export const ROW_BYTES = PACKED + (ENCODER_DIMENSIONS / BLOCK) * 2;

const enginePath = () => {
  const installed = path.join(path.dirname(fileURLToPath(import.meta.url)), 'encoder', ENGINE);
  return fs.existsSync(installed) ? installed : fileURLToPath(import.meta.resolve(`onnxruntime-web/${ENGINE}`));
};

export function readRow(row: DataView, out: Float32Array, at: number): void {
  for (let block = 0; block < ENCODER_DIMENSIONS / BLOCK; block++) {
    const scale = row.getFloat16(PACKED + block * 2, true);
    for (let i = block * BLOCK; i < (block + 1) * BLOCK; i += 2) {
      const pair = row.getUint8(i >> 1);
      out[at + i] = ((pair & 15) - 8) * scale;
      out[at + i + 1] = ((pair >> 4) - 8) * scale;
    }
  }
}

export class Encoder {
  private readonly rows: number;
  private readonly row = Buffer.alloc(ROW_BYTES);
  private readonly view = new DataView(this.row.buffer, this.row.byteOffset, ROW_BYTES);

  private constructor(private readonly tokenizer: Tokenizer, private readonly session: ort.InferenceSession, private readonly table: string) {
    this.rows = fs.statSync(table).size / ROW_BYTES;
  }

  static async open(folder: string): Promise<Encoder> {
    const read = (name: string) => fs.readFileSync(path.join(folder, name));
    const tokenizer = new Tokenizer(JSON.parse(read('tokenizer.json').toString('utf8')), JSON.parse(read('tokenizer_config.json').toString('utf8')));
    ort.env.wasm.numThreads = 1;
    ort.env.wasm.wasmBinary = fs.readFileSync(enginePath());
    return new Encoder(tokenizer, await ort.InferenceSession.create(read('model.onnx')), path.join(folder, 'table.bin'));
  }

  close(): Promise<void> {
    return this.session.release();
  }

  private meaningsOf(ids: number[]): Float32Array {
    const out = new Float32Array(ids.length * ENCODER_DIMENSIONS);
    const table = fs.openSync(this.table, 'r');
    try {
      ids.forEach((id, k) => {
        if (id >= this.rows || fs.readSync(table, this.row, 0, ROW_BYTES, id * ROW_BYTES) !== ROW_BYTES) throw new Error(`The word table of the encoder has no row ${id}; install Synaptome again`);
        readRow(this.view, out, k * ENCODER_DIMENSIONS);
      });
    } finally {
      fs.closeSync(table);
    }
    return out;
  }

  async encode(text: string): Promise<Float32Array> {
    const ids = this.tokenizer.encode(text).ids.slice(0, ENCODER_TOKENS);
    const sum = new Float32Array(ENCODER_DIMENSIONS);
    if (!ids.length) return sum;
    const known: Record<string, ort.Tensor> = {
      input_ids: new ort.Tensor('int64', BigInt64Array.from(ids, BigInt), [1, ids.length]),
      attention_mask: new ort.Tensor('int64', new BigInt64Array(ids.length).fill(1n), [1, ids.length]),
    };
    const feeds = Object.fromEntries(this.session.inputNames.map((name) => [name, known[name] ?? new ort.Tensor('float32', this.meaningsOf(ids), [1, ids.length, ENCODER_DIMENSIONS])]));
    const states = (await this.session.run(feeds))[this.session.outputNames[0]].data as Float32Array;
    for (let i = 0; i < states.length; i++) sum[i % ENCODER_DIMENSIONS] += states[i];
    return unit(sum);
  }
}
