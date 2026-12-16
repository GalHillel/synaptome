// Small typed event emitter used by the job runner to report progress.
//
// Example:
//   type JobEvents = { progress: [done: number, total: number]; finished: [] };
//   const events = new Emitter<JobEvents>();
//   const stop = events.on('progress', (done, total) => render(done / total));

export type Listener<A extends unknown[]> = (...args: A) => void;

interface Registration {
  fn: (...args: any[]) => void;
  once: boolean;
  active: boolean;
}

export class Emitter<Events extends Record<string, unknown[]>> {
  #listeners = new Map<keyof Events, Registration[]>();

  on<K extends keyof Events>(event: K, listener: Listener<Events[K]>): () => void {
    return this.#add(event, listener, false);
  }

  once<K extends keyof Events>(event: K, listener: Listener<Events[K]>): () => void {
    return this.#add(event, listener, true);
  }

  off<K extends keyof Events>(event: K, listener: Listener<Events[K]>): void {
    const list = this.#listeners.get(event);
    if (!list) return;
    for (const reg of [...list]) if (reg.fn === listener) this.#remove(event, reg);
  }

  emit<K extends keyof Events>(event: K, ...args: Events[K]): number {
    const snapshot = [...(this.#listeners.get(event) ?? [])];
    const errors: unknown[] = [];
    let called = 0;
    for (const reg of snapshot) {
      if (!reg.active) continue; // removed during this emit
      if (reg.once) this.#remove(event, reg);
      called++;
      try {
        reg.fn(...args);
      } catch (err) {
        errors.push(err);
      }
    }
    if (errors.length === 1) throw errors[0];
    if (errors.length > 1) throw new AggregateError(errors, `${errors.length} listeners for "${String(event)}" failed`);
    return called;
  }

  listenerCount<K extends keyof Events>(event: K): number {
    return this.#listeners.get(event)?.length ?? 0;
  }

  #add(event: keyof Events, fn: (...args: any[]) => void, once: boolean): () => void {
    const reg: Registration = { fn, once, active: true };
    const list = this.#listeners.get(event);
    if (list) list.push(reg);
    else this.#listeners.set(event, [reg]);
    return () => this.#remove(event, reg);
  }

  #remove(event: keyof Events, reg: Registration): void {
    if (!reg.active) return;
    reg.active = false;
    const list = this.#listeners.get(event);
    if (!list) return;
    const i = list.indexOf(reg);
    if (i !== -1) list.splice(i, 1);
    if (list.length === 0) this.#listeners.delete(event);
  }
}
