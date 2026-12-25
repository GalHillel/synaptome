import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { env } from '@synaptome/core';

export const ENCODER = 'encoder-1';
export const ENCODER_FILES = ['model.onnx', 'table.bin', 'tokenizer.json', 'tokenizer_config.json'] as const;

const here = path.dirname(fileURLToPath(import.meta.url));

function folderWith(files: readonly string[], chosen: string | undefined): string | null {
  const places = chosen ? [chosen] : [path.join(here, 'encoder'), path.join(here, '..', 'encoder')];
  return places.find((place) => files.every((file) => fs.existsSync(path.join(place, file)))) ?? null;
}

export const HEBREW_WORDS = 'hebrew-words.txt';
export const ENGLISH_WORDS = 'english.txt';

export function wordsIn(name: string): string[] {
  const file = [path.join(here, 'language', name), path.join(here, '..', 'language', name), path.join(here, '..', 'data', name)].find((place) => fs.existsSync(place));
  return file ? fs.readFileSync(file, 'utf8').trim().split('\n') : [];
}

export const encoderFolder = () => folderWith(ENCODER_FILES, env('ENCODER'));
