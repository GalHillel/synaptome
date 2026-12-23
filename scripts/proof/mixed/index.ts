import { buildTasks } from './build.ts';
import { fixTasks } from './fix.ts';
import type { MixedTask } from './kit.ts';
import { operateTasks } from './operate.ts';
import { repeatTasks } from './repeat.ts';
import { simpleTasks } from './simple.ts';
import { understandTasks } from './understand.ts';

export const mixedTasks: MixedTask[] = [...understandTasks, ...fixTasks, ...buildTasks, ...operateTasks, ...repeatTasks];
export const tasks: MixedTask[] = [...mixedTasks, ...simpleTasks];
