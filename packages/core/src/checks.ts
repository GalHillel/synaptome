export type CheckKind = 'tests' | 'types' | 'lint' | 'build';

const RUNNERS = /^(?:(?:\w+=\S*|env|time|npx|bunx|uvx|(?:npm|pnpm|yarn|bun) (?:exec|dlx|x)|(?:uv|poetry|pdm|pipenv|hatch) run|bundle exec|(?:python3?|py) -m|--|\.\/node_modules\/\.bin\/)\s*)+(?=\S)/;
const SCRIPT = String.raw`(?:npm|pnpm|yarn|bun|deno task)(?: run)? (?:-\S+ )*`;
const KINDS: [CheckKind, RegExp][] = [
  ['types', new RegExp(String.raw`^(?:tsc|vue-tsc|mypy|pyright|cargo check|${SCRIPT}(?:check[:-])?(?:type-?check|types)\b)`)],
  ['lint', new RegExp(String.raw`^(?:eslint|oxlint|biome (?:check|lint|ci)|ruff check|flake8|pylint|golangci-lint run|go vet|cargo clippy|rubocop|shellcheck|prettier (?:.* )?--check|${SCRIPT}lint\b)`)],
  ['tests', new RegExp(String.raw`^(?:vitest|jest|mocha|ava|pytest|unittest|tox|nox|rspec|phpunit|ctest|playwright test|cypress run|node (?:.* )?--test\b|(?:deno|go|cargo|dotnet|mix|swift|flutter|rails) test|cargo nextest|rake (?:test|spec)|make (?:test|check)\b|(?:\./)?(?:mvnw?|gradlew?) (?:.*[ :])?(?:test|verify|check)\b|${SCRIPT}t(?:est)?\b)`)],
  ['build', new RegExp(String.raw`^(?:(?:cargo|go|dotnet|swift|flutter|vite|next) build|cmake --build|make(?: all| build)?$|(?:\./)?(?:mvnw?|gradlew?) (?:.*[ :])?(?:package|install|assemble|build)\b|${SCRIPT}build\b)`)],
];
const SETS_UP = /^(?:cd|pushd|export|source|\.)\s/;
const NOT_A_RESULT = new Set([126, 127, 130, 137, 143]);

export function checksIn(command: string, exitCode: number): CheckKind[] {
  if (command.length > 4000 || NOT_A_RESULT.has(exitCode)) return [];
  const plain = command.replace(/'[^']*'|"(?:\\.|[^"\\])*"/g, 'Q').replace(/\d?>&\d|&?\d?>>?\s*[^\s&|;<>]+/g, ' ').trim();
  const steps = plain.split('&&').map((step) => step.replace(/\s+/g, ' ').trim());
  if (steps.includes('') || /[;|`<>\n]|\$\(|(?<!&)&(?!&)/.test(plain)) return [];
  const kinds: CheckKind[] = [];
  for (const step of steps.filter((s) => !SETS_UP.test(s))) {
    const kind = KINDS.find(([, pattern]) => pattern.test(step.replace(RUNNERS, '')))?.[0];
    if (kind) kinds.push(kind);
    else if (exitCode !== 0) return [];
  }
  return [...new Set(kinds)];
}
