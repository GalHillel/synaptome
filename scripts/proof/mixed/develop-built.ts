import { packedTasks } from './packed.ts';

export const tasks = packedTasks(new URL('./develop-built.json', import.meta.url));
