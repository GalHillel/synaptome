// Pure todo-list logic. No function mutates its arguments or performs I/O.

export function emptyState() {
  return { nextId: 1, items: [] };
}

function notFound(id) {
  return new Error(`No todo with id ${id}`);
}

export function addTodo(state, text, now) {
  const trimmed = String(text ?? '').trim();
  if (!trimmed) throw new Error('todo text must not be empty');
  const item = { id: state.nextId, text: trimmed, done: false, createdAt: now.toISOString() };
  return {
    state: { ...state, nextId: state.nextId + 1, items: [...state.items, item] },
    item,
  };
}

export function completeTodo(state, id) {
  const existing = state.items.find((i) => i.id === id);
  if (!existing) throw notFound(id);
  if (existing.done) return { state, item: existing, alreadyDone: true };
  const item = { ...existing, done: true };
  return {
    state: { ...state, items: state.items.map((i) => (i === existing ? item : i)) },
    item,
    alreadyDone: false,
  };
}

export function removeTodo(state, id) {
  const item = state.items.find((i) => i.id === id);
  if (!item) throw notFound(id);
  return { state: { ...state, items: state.items.filter((i) => i !== item) }, item };
}

export function formatList(state, { all = false } = {}) {
  const shown = state.items.filter((i) => all || !i.done);
  const lines = shown.length === 0
    ? ['Nothing to do.']
    : shown.map((i) => `[${i.done ? 'x' : ' '}] #${i.id} ${i.text}`);
  const open = state.items.filter((i) => !i.done).length;
  lines.push(`${open} open, ${state.items.length - open} done`);
  return lines;
}
