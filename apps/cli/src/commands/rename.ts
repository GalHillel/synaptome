import type { Command } from 'commander';
import type { Spot } from '@synaptome/code/rename';
import { CliError, EXIT, print, printJson } from '../ctx';

const MOST_FILES = 40;
const MOST_LEFT = 30;
const LONGEST_LINE = 140;

const counted = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;
const listed = <T>(all: T[], most: number, line: (each: T) => string) => [...all.slice(0, most).map((each) => `  ${line(each)}`), ...(all.length > most ? [`  and ${all.length - most} more`] : [])];
const shown = ({ file, line, text }: Spot) => `${file}:${line} ${text.length > LONGEST_LINE ? `${text.slice(0, LONGEST_LINE - 1)}…` : text}`;

export function registerRename(program: Command) {
  program
    .command('rename <from> <to>')
    .description('give a function, class, type or constant of a JavaScript or TypeScript project another name, in every file that uses it')
    .option('--at <file>', 'the file that defines it, when several do')
    .option('--project <folder>', 'the folder of the project', '.')
    .option('--write', 'change the files; without it they are only listed')
    .action(async (from: string, to: string, opts: { at?: string; project: string; write?: boolean }, cmd: Command) => {
      const { CannotRename, rename } = await import('@synaptome/code/rename');
      const json = cmd.optsWithGlobals().json;
      try {
        const { at, changed, left, closed, write } = rename(opts.project, from, to, opts.at);
        if (opts.write) write();
        if (json) return printJson({ written: !!opts.write, at, changed, left, closed });
        const times = changed.reduce((sum, each) => sum + each.times, 0);
        print([
          `${from} ${opts.write ? 'is now' : 'would become'} ${to}, ${counted(times, 'time')} in ${counted(changed.length, 'file')}:`,
          ...listed(changed, MOST_FILES, (each) => `${each.file} ${each.times}`),
          ...(left.length ? [`${from} stays in ${counted(left.length, 'place')}, such as comments, texts, documents, keys and other things of that name. Change those that are meant:`, ...listed(left, MOST_LEFT, shown)] : [`${from} is nowhere else in the project.`]),
          ...(closed ? [`${counted(closed, 'file')} that an agent may not read here: not looked at.`] : []),
          ...(opts.write ? [] : ['Nothing was written. Add --write to do it.']),
        ].join('\n'));
      } catch (error) {
        if (!(error instanceof CannotRename)) throw error;
        throw new CliError(error.message, EXIT.usage, listed(error.spots, MOST_LEFT, shown).join('\n').trim() || undefined);
      }
    });
}
