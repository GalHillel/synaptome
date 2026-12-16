#!/usr/bin/env node
// Tiny todo list CLI.
//   node todo.mjs [--file <path>] add <text...>
//   node todo.mjs [--file <path>] done <id>
//   node todo.mjs [--file <path>] remove <id>
//   node todo.mjs [--file <path>] list [--all]
// The data file defaults to $TODO_FILE, then ./todo.json.
import fs from 'node:fs';
import { emptyState, addTodo, completeTodo, removeTodo, formatList } from './lib/todos.mjs';

const USAGE = 'Usage: todo [--file <path>] <add|done|remove|list> ...';

function load(file) {
  return fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : emptyState();
}

function save(file, state) {
  fs.writeFileSync(file, JSON.stringify(state, null, 2) + '\n');
}

function main(argv, env) {
  const args = [...argv];
  let file = env.TODO_FILE || 'todo.json';
  const fileFlag = args.indexOf('--file');
  if (fileFlag !== -1) {
    file = args[fileFlag + 1];
    args.splice(fileFlag, 2);
  }
  const state = load(file);
  const [command, ...rest] = args;

  switch (command) {
    case 'add': {
      const text = rest.join(' ').trim();
      if (!text) {
        console.error('Usage: todo add <text>');
        return 2;
      }
      const result = addTodo(state, text, new Date());
      save(file, result.state);
      console.log(`Added #${result.item.id}: ${result.item.text}`);
      return 0;
    }
    case 'done': {
      let result;
      try {
        result = completeTodo(state, Number(rest[0]));
      } catch {
        console.error(`No todo with id ${rest[0]}`);
        return 1;
      }
      if (result.alreadyDone) {
        console.log(`Todo #${result.item.id} is already done`);
      } else {
        save(file, result.state);
        console.log(`Completed #${result.item.id}: ${result.item.text}`);
      }
      return 0;
    }
    case 'remove': {
      let result;
      try {
        result = removeTodo(state, Number(rest[0]));
      } catch {
        console.error(`No todo with id ${rest[0]}`);
        return 1;
      }
      save(file, result.state);
      console.log(`Removed #${result.item.id}: ${result.item.text}`);
      return 0;
    }
    case 'list':
      for (const line of formatList(state, { all: rest.includes('--all') })) console.log(line);
      return 0;
    default:
      console.error(USAGE);
      return 2;
  }
}

process.exitCode = main(process.argv.slice(2), process.env);
