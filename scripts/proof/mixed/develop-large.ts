import { packedTasks } from './packed.ts';

export const tasks = packedTasks(new URL('./develop-large.json', import.meta.url));
