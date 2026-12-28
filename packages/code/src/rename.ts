import fs from 'node:fs';
import path from 'node:path';
import ts from 'typescript';
import { isProjectFolder, projectFiles } from './project-files';

const SCRIPT = /\.[cm]?[jt]sx?$/;
const MOST_FILES = 5000;
const LONGEST_FILE = 1 << 20;
const LIBRARY = 'lib.late-imports.d.ts';
const LATE_IMPORTS = `
interface Array<T> { [n: number]: T; length: number }
interface PromiseLike<T> { then<A = T, B = never>(done?: ((value: T) => A | PromiseLike<A>) | null, failed?: ((reason: any) => B | PromiseLike<B>) | null): PromiseLike<A | B> }
interface Promise<T> {
  then<A = T, B = never>(done?: ((value: T) => A | PromiseLike<A>) | null, failed?: ((reason: any) => B | PromiseLike<B>) | null): Promise<A | B>;
  catch<A = never>(failed?: ((reason: any) => A | PromiseLike<A>) | null): Promise<T | A>;
  finally(done?: (() => void) | null): Promise<T>;
}
interface PromiseConstructor { all<T extends readonly unknown[] | []>(values: T): Promise<{ -readonly [P in keyof T]: Awaited<T[P]> }> }
declare var Promise: PromiseConstructor;
type Awaited<T> = T extends object & { then(done: infer F, ...rest: infer _): any } ? F extends (value: infer V, ...rest: infer _) => any ? Awaited<V> : never : T;
`;

export interface Spot { file: string; line: number; text: string }
export interface Renamed { at: Spot; changed: { file: string; times: number }[]; left: Spot[]; closed: number; write: () => void }

export class CannotRename extends Error {
  constructor(message: string, readonly spots: Spot[] = []) {
    super(message);
  }
}

type Texts = Map<string, string>;

function textsWith(root: string): { texts: Texts; all: boolean; closed: number } {
  const { files, all, closed } = projectFiles(root, MOST_FILES);
  const texts: Texts = new Map();
  for (const file of files) {
    const bytes = fs.readFileSync(path.join(root, file));
    if (bytes.length > LONGEST_FILE || bytes.includes(0)) continue;
    const text = bytes.toString('utf8');
    if (Buffer.from(text).equals(bytes)) texts.set(file, text);
  }
  return { texts, all, closed };
}

function spotAt(file: string, text: string, position: number): Spot {
  const from = text.lastIndexOf('\n', position - 1) + 1;
  const to = text.indexOf('\n', position);
  return { file, line: text.slice(0, from).split('\n').length, text: text.slice(from, to < 0 ? undefined : to).trim() };
}

function occurrences(texts: Texts, name: string): { file: string; position: number }[] {
  const word = new RegExp(`(?<![\\p{L}\\p{N}_$])${name.replaceAll('$', '\\$')}(?![\\p{L}\\p{N}_$])`, 'gu');
  return [...texts].flatMap(([file, text]) => Array.from(text.matchAll(word), ({ index }) => ({ file, position: index })));
}

function settingsOf(root: string): ts.CompilerOptions {
  const file = ['tsconfig.json', 'jsconfig.json'].map((name) => path.join(root, name)).find((name) => fs.existsSync(name));
  const read = file ? ts.parseJsonConfigFileContent(ts.readConfigFile(file, ts.sys.readFile).config ?? {}, { ...ts.sys, readDirectory: () => [] }, root).options : {};
  const found = { target: ts.ScriptTarget.ESNext, module: ts.ModuleKind.ESNext, moduleResolution: ts.ModuleResolutionKind.Bundler, jsx: ts.JsxEmit.Preserve, ...read };
  return { ...found, allowJs: true, checkJs: false, noLib: false, lib: undefined, types: [], allowNonTsExtensions: true };
}

function serviceFor(root: string, texts: Texts): ts.LanguageService {
  const place = (file: string) => path.relative(root, file).replaceAll(path.sep, '/');
  const real = (file: string) => {
    try {
      return fs.realpathSync.native(file);
    } catch {
      return file;
    }
  };
  const has = (file: string) => path.basename(file) === LIBRARY || texts.has(place(file)) || (file.includes('node_modules') && fs.existsSync(file) && (path.basename(file) === 'package.json' || texts.has(place(real(file)))));
  const read = (file: string) => (path.basename(file) === LIBRARY ? LATE_IMPORTS : texts.get(place(file))) ?? (has(file) ? fs.readFileSync(file, 'utf8') : undefined);
  const settings = settingsOf(root);
  return ts.createLanguageService({
    getScriptFileNames: () => [...texts.keys()].filter((file) => SCRIPT.test(file)).map((file) => path.join(root, file)),
    getScriptVersion: () => '1',
    getScriptSnapshot: (file) => {
      const text = read(file);
      return text === undefined ? undefined : ts.ScriptSnapshot.fromString(text);
    },
    getCurrentDirectory: () => root,
    getCompilationSettings: () => settings,
    getDefaultLibFileName: () => path.join(root, LIBRARY),
    fileExists: has,
    readFile: read,
    directoryExists: ts.sys.directoryExists,
    getDirectories: () => [],
    realpath: real,
  });
}

function declaredNames(source: ts.SourceFile, name: string): ts.Identifier[] {
  const found: ts.Identifier[] = [];
  const add = (node: ts.BindingName | undefined) => {
    if (!node) return;
    if (ts.isIdentifier(node)) {
      if (node.text === name) found.push(node);
    } else for (const part of node.elements) if (ts.isBindingElement(part) && (part.propertyName || ts.isArrayBindingPattern(node))) add(part.name);
  };
  for (const statement of source.statements) {
    if (ts.isVariableStatement(statement)) for (const each of statement.declarationList.declarations) add(each.name);
    else if (ts.isFunctionDeclaration(statement) || ts.isClassDeclaration(statement) || ts.isInterfaceDeclaration(statement) || ts.isTypeAliasDeclaration(statement) || ts.isEnumDeclaration(statement)) add(statement.name);
  }
  return found;
}

function identifiers(source: ts.SourceFile, name: string): number[] {
  const found: number[] = [];
  const visit = (node: ts.Node) => {
    if (ts.isIdentifier(node) && node.text === name) found.push(node.getStart(source));
    ts.forEachChild(node, visit);
  };
  visit(source);
  return found;
}

function nodeAt(source: ts.SourceFile, position: number): ts.Node {
  let node: ts.Node = source;
  for (let inside: ts.Node | undefined = source; inside; inside = ts.forEachChild(node, (each) => (each.getStart(source) <= position && position < each.end ? each : undefined))) node = inside;
  return node;
}

const WORD = /^[\p{ID_Start}$_][\p{ID_Continue}$]*$/u;

function isFreeName(text: string): boolean {
  const scanner = ts.createScanner(ts.ScriptTarget.ESNext, true, ts.LanguageVariant.Standard, text);
  return scanner.scan() === ts.SyntaxKind.Identifier && scanner.getTokenEnd() === text.length;
}

function isTag(source: ts.SourceFile, position: number): boolean {
  const node = nodeAt(source, position);
  return node !== source && (ts.isJsxOpeningLikeElement(node.parent) || ts.isJsxClosingElement(node.parent)) && node.parent.tagName === node;
}

function replacement(source: ts.SourceFile, position: number, from: string, to: string): string {
  const node = nodeAt(source, position);
  return node !== source && ts.isShorthandPropertyAssignment(node.parent) ? `${from}: ${to}` : to;
}

function putAll(root: string, before: Texts, after: Texts): void {
  for (const file of after.keys()) if (fs.readFileSync(path.join(root, file), 'utf8') !== before.get(file)) throw new CannotRename(`${file} changed in the meantime, so nothing was written`);
  const put = (file: string, text: string) => {
    const target = path.join(root, file);
    const part = `${target}.${process.pid}.part`;
    fs.writeFileSync(part, text, { mode: fs.statSync(target).mode });
    fs.renameSync(part, target);
  };
  const written: string[] = [];
  try {
    for (const [file, text] of after) {
      put(file, text);
      written.push(file);
    }
  } catch (error) {
    for (const file of written) put(file, before.get(file)!);
    throw error;
  }
}

interface Code { texts: Texts; service: ts.LanguageService; sourceOf: (file: string) => ts.SourceFile | undefined }

function codeOf(root: string, texts: Texts): Code {
  const service = serviceFor(root, texts);
  const program = service.getProgram()!;
  return { texts, service, sourceOf: (file) => (SCRIPT.test(file) ? program.getSourceFile(path.join(root, file).replaceAll(path.sep, '/')) : undefined) };
}

interface Place { file: string; position: number }

const definitions = ({ texts, sourceOf }: Code, name: string): Place[] => [...texts].flatMap(([file, text]) => {
  const source = text.includes(name) ? sourceOf(file) : undefined;
  return source ? declaredNames(source, name).map((node) => ({ file, position: node.getStart(source) })) : [];
});

function begun(root: string, code: Code, from: string, to: string): { code: Code; done: Map<string, Set<number>> } {
  const done = new Map<string, Set<number>>();
  if (definitions(code, from).length || definitions(code, to).length !== 1) return { code, done };
  const texts: Texts = new Map(code.texts);
  for (const [file, text] of code.texts) {
    const source = text.includes(to) ? code.sourceOf(file) : undefined;
    const positions = source ? identifiers(source, to) : [];
    if (!positions.length) continue;
    let back = text;
    for (const position of positions.toReversed()) back = back.slice(0, position) + from + back.slice(position + to.length);
    texts.set(file, back);
    done.set(file, new Set(positions.map((position, i) => position + i * (from.length - to.length))));
  }
  return { code: codeOf(root, texts), done };
}

function onlySymbol({ service, sourceOf }: Code, root: string, places: Place[]): Place[][] {
  const seen = new Set<string>();
  return places.flatMap(({ file, position }) => {
    if (seen.has(`${file}:${position}`)) return [];
    const spans = (service.findRenameLocations(sourceOf(file)!.fileName, position, false, false, { providePrefixAndSuffixTextForRename: false }) ?? [])
      .map(({ fileName, textSpan }) => ({ file: path.relative(root, fileName).replaceAll(path.sep, '/'), position: textSpan.start }));
    for (const span of spans) seen.add(`${span.file}:${span.position}`);
    return [[{ file, position }, ...spans]];
  });
}

function inShort({ service }: Code, source: ts.SourceFile, name: string, renamed: Set<number>): number[] {
  const checker = service.getProgram()!.getTypeChecker();
  return identifiers(source, name).filter((position) => {
    const { parent } = nodeAt(source, position);
    if (renamed.has(position) || !ts.isShorthandPropertyAssignment(parent)) return false;
    return !!checker.getShorthandAssignmentValueSymbol(parent)?.declarations?.some((node) => node.getSourceFile() === source && renamed.has(ts.getNameOfDeclaration(node)?.getStart(source) ?? -1));
  });
}

export function rename(folder: string, from: string, to: string, at?: string): Renamed {
  const root = fs.realpathSync.native(folder);
  if (!isProjectFolder(root)) throw new CannotRename(`${folder} is not the folder of a project`);
  const unusable = [from].filter((name) => !WORD.test(name)).concat([to].filter((name) => !isFreeName(name)));
  if (unusable.length) throw new CannotRename(`"${unusable[0]}" cannot be the name of something in the code`);
  if (from === to) throw new CannotRename('both names are the same');
  const { texts, all, closed } = textsWith(root);
  if (!all) throw new CannotRename(`the project has more than ${MOST_FILES} files`);
  const spots = (list: Place[], inTexts = texts) => list.map(({ file, position }) => spotAt(file, inTexts.get(file)!, position));
  const found = occurrences(texts, from);
  if (!found.length) throw new CannotRename(`"${from}" is nowhere in the project`);

  const { code, done } = begun(root, codeOf(root, texts), from, to);
  const defined = definitions(code, from);
  if (!defined.length) throw new CannotRename(`"${from}" is not defined at the top level of a JavaScript or TypeScript file`, spots(found));
  const symbols = onlySymbol(code, root, at ? defined.filter(({ file }) => file === at) : defined);
  if (symbols.length !== 1) throw new CannotRename(`"${from}" is defined in ${defined.length} places; choose one with --at FILE`, spots(defined, code.texts));

  const [[{ file: home }, ...uses]] = symbols;
  const after: Texts = new Map();
  const changed: Renamed['changed'] = [];
  for (const [file, places] of Map.groupBy(uses, (use) => use.file)) {
    const text = code.texts.get(file);
    const source = code.sourceOf(file);
    if (!text || !source || places.some(({ position }) => !text.startsWith(from, position))) throw new CannotRename(`"${from}" is used in ${file} in a way that cannot be changed safely`, spots(found));
    const taken = identifiers(source, to);
    if (taken.length) throw new CannotRename(`"${to}" is already used in ${file}`, spots(taken.map((position) => ({ file, position }))));
    const tags = /^[a-z]/.test(to) ? places.filter(({ position }) => isTag(source, position)) : [];
    if (tags.length) throw new CannotRename(`"${to}" begins with a small letter, so it cannot be the name of a component in ${file}`, spots(tags, code.texts));
    const before = done.get(file) ?? new Set<number>();
    places.push(...inShort(code, source, from, new Set(places.map(({ position }) => position))).map((position) => ({ file, position })));
    const positions = [...new Set([...places.map(({ position }) => position), ...before])].sort((a, b) => b - a);
    let next = text;
    for (const position of positions) next = next.slice(0, position) + (before.has(position) ? to : replacement(source, position, from, to)) + next.slice(position + from.length);
    const times = places.filter(({ position }) => !before.has(position)).length;
    if (!times) continue;
    after.set(file, next);
    changed.push({ file, times });
  }
  const now: Texts = new Map([...texts, ...after]);
  return {
    at: spots(definitions(codeOf(root, new Map([[home, now.get(home)!]])), to), now)[0],
    changed: changed.sort((a, b) => (a.file < b.file ? -1 : 1)),
    left: spots(occurrences(now, from), now),
    closed,
    write: () => putAll(root, texts, after),
  };
}
