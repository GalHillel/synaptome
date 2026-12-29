import { packedTasks } from './packed.ts';

export const tasks = packedTasks(new URL('./develop-wishes.json', import.meta.url));
