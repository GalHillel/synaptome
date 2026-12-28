import { packedTasks } from './packed.ts';

export const tasks = packedTasks(new URL('./develop-renames.json', import.meta.url));
