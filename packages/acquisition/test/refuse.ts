import fs from 'node:fs';
import { vi } from 'vitest';

export function refuseAt(n: number, work: () => unknown) {
  let calls = 0;
  const spies = (['writeFileSync', 'renameSync', 'mkdirSync', 'rmSync', 'cpSync'] as const).map((name) => {
    const inner = fs[name] as (...a: any[]) => unknown;
    return vi.spyOn(fs, name).mockImplementation(((...a: any[]) => {
      if (++calls === n) throw Object.assign(new Error('ENOSPC: the disk refused'), { code: 'ENOSPC' });
      return inner(...a);
    }) as never);
  });
  try {
    work();
    return { calls, failed: null };
  } catch (e) {
    return { calls, failed: String(e) };
  } finally {
    for (const s of spies) s.mockRestore();
  }
}
