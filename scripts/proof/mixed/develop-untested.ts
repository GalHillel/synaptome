import { packedTasks } from './packed.ts';

export const tasks = packedTasks(new URL('./develop-untested.json', import.meta.url));
