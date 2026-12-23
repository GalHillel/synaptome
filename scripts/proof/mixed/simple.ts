import { type MixedTask, js } from './kit.ts';

const task = (id: string, language: string, files: Record<string, string>, prompt: string, solution: Record<string, string>, check?: string): MixedTask =>
  ({ id: `simple-${id}`, type: 'simple', language, files, prompt, solution, check: check ?? js(`const w=${JSON.stringify({ ...files, ...solution })};for(const [f,t] of Object.entries(w))eq(read(f).trim(),t.trim());`) });

export const simpleTasks: MixedTask[] = [
  task('typo', 'markdown', { 'README.md': '# Clock\n\nThe clock shows the curent time.\n' }, 'Correct the spelling mistake in README.md.', { 'README.md': '# Clock\n\nThe clock shows the current time.\n' }),
  task('port', 'json', { 'config.json': '{\n  "host": "localhost",\n  "port": 3000\n}\n' }, 'Change the port in config.json to 8080.', { 'config.json': '{\n  "host": "localhost",\n  "port": 8080\n}\n' }),
  task('ignore', 'text', { '.gitignore': 'node_modules\ndist\n' }, 'Add coverage as a last line to .gitignore.', { '.gitignore': 'node_modules\ndist\ncoverage\n' }),
  task('question', 'text', { 'package.json': '{ "name": "lamp", "version": "3.4.1" }\n' }, 'Which version does package.json have? Write only the version to answer.txt.', { 'answer.txt': '3.4.1' }),
  task('hebrew', 'text', { 'names.txt': 'dana\nomer\nyael\n' }, 'תוסיף את השם noam בסוף names.txt, בשורה משלו.', { 'names.txt': 'dana\nomer\nyael\nnoam\n' }),
  task('constant', 'javascript', { 'limits.js': 'export const MAX_FILES = 10;\nexport const MAX_SIZE = 500;\n' }, 'Set MAX_FILES in limits.js to 25.', { 'limits.js': 'export const MAX_FILES = 25;\nexport const MAX_SIZE = 500;\n' }),
  task('remove', 'python', { 'app.py': "def run():\n    print('debug')\n    return 1\n" }, 'Remove the print line from app.py.', { 'app.py': 'def run():\n    return 1\n' }),
  task('count', 'csv', { 'people.csv': 'name,city\nana,porto\nluis,lima\nmei,osaka\n' }, 'How many people are in people.csv? Write only the number to answer.txt.', { 'answer.txt': '3' }),
  task('spanish', 'html', { 'index.html': '<!doctype html>\n<title>Inicio</title>\n<h1>Hola</h1>\n' }, 'Cambia el título (title) de index.html a Tienda.', { 'index.html': '<!doctype html>\n<title>Tienda</title>\n<h1>Hola</h1>\n' }),
  task('create', 'text', { 'README.md': 'Notes\n' }, 'Create the file hello.txt with the text: good morning', { 'hello.txt': 'good morning' }),
  task('sum', 'text', { 'numbers.txt': '12\n30\n8\n' }, 'Add up the numbers in numbers.txt and write only the sum to sum.txt.', { 'sum.txt': '50' }),
  task('flag', 'yaml', { 'service.yaml': 'name: mail\nenabled: false\nretries: 2\n' }, 'Enable the service in service.yaml.', { 'service.yaml': 'name: mail\nenabled: true\nretries: 2\n' }),
];
