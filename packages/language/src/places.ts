import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { env } from '@synaptome/core';
import { PACK_FILES } from './vectors';

export const ENCODER = 'encoder-1';
export const ENCODER_FILES = ['model.onnx', 'table.bin', 'tokenizer.json', 'tokenizer_config.json'] as const;

const here = path.dirname(fileURLToPath(import.meta.url));

function folderWith(files: readonly string[], chosen: string | undefined, installed: string, source: string): string | null {
  const places = chosen ? [chosen] : [path.join(here, installed), path.join(here, '..', installed), path.join(here, '..', source)];
  return places.find((place) => files.every((file) => fs.existsSync(path.join(place, file)))) ?? null;
}

export const HEBREW_WORDS = 'hebrew-words.txt';
export const hebrewWordsFile = () => [path.join(here, 'language', HEBREW_WORDS), path.join(here, '..', 'language', HEBREW_WORDS), path.join(here, '..', 'data', HEBREW_WORDS)].find((file) => fs.existsSync(file)) ?? null;
export const packFolder = () => folderWith(PACK_FILES, env('LANGUAGE_PACK'), 'language', 'pack');
export const encoderFolder = () => folderWith(ENCODER_FILES, env('ENCODER'), 'encoder', 'encoder');
