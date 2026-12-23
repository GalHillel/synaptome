import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DIMENSIONS, WordVectors, encodeEnglish, tokenTable } from '../packages/language/src/vectors';

const MODEL = {
  'model.safetensors': '728507cfe6788644c6186c18d883c3804468cd14fa317d938a596c12b34df88d',
  'tokenizer.json': 'ef35c27d219591f17dede1e0c14f4c5b9ccf5240faad4b1bb24bcbf51470b97d',
};

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const [source, target = path.join(root, 'packages', 'language', 'pack')] = process.argv.slice(2);
if (!source) throw new Error('usage: language-pack.ts <folder with the model files> [target folder]');

const files = Object.entries(MODEL).map(([name, sha256]) => {
  const content = fs.readFileSync(path.join(source, name));
  if (crypto.createHash('sha256').update(content).digest('hex') !== sha256) throw new Error(`${name} does not match its pinned checksum`);
  return content;
});
const [weights, tokenizer] = files;
const header = JSON.parse(weights.toString('utf8', 8, 8 + Number(weights.readBigUInt64LE(0)))).embeddings;
const rows = weights.subarray(8 + Number(weights.readBigUInt64LE(0)));
if (header.dtype !== 'I8' || header.shape[1] !== DIMENSIONS || rows.length !== header.shape[0] * DIMENSIONS) throw new Error(`Unexpected table: ${JSON.stringify(header)}`);

const parsed = JSON.parse(tokenizer.toString('utf8'));
const entries: [string, number][] = [...Object.entries<number>(parsed.model.vocab), ...parsed.added_tokens.filter((t: any) => !t.special).map((t: any): [string, number] => [t.content, t.id])].filter(([token]) => !/^\[\w+\]$/.test(token));

fs.mkdirSync(target, { recursive: true });
fs.writeFileSync(path.join(target, 'tokens.bin'), Buffer.from(tokenTable(entries).buffer));
fs.writeFileSync(path.join(target, 'vectors.bin'), rows);
fs.writeFileSync(path.join(target, 'english.bin'), encodeEnglish([]));
const model = new WordVectors(target);
const words = fs.readFileSync(path.join(root, 'packages', 'language', 'data', 'english.txt'), 'utf8').split('\n').filter(Boolean);
fs.writeFileSync(path.join(target, 'english.bin'), encodeEnglish(words.map((word) => ({ word, vector: model.vector(word)! }))));
model.close();
process.stdout.write(`${entries.length} tokens, ${words.length} English words: ${fs.readdirSync(target).map((f) => `${f} ${fs.statSync(path.join(target, f)).size}`).join(', ')}\n`);
