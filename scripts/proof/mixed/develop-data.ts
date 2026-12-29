import { packedTasks } from './packed.ts';

export const tasks = packedTasks(new URL('./develop-data.json', import.meta.url));
