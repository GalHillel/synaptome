import { packedTasks } from './packed.ts';

export const tasks = packedTasks(new URL('./develop-open.json', import.meta.url));
