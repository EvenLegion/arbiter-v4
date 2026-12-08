export interface ExampleProblem {
  readonly name: string;
  readonly message: string;
}

const VAR_LINE = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=/;

export function checkEnvExample(
  declared: readonly string[],
  example: string,
): ExampleProblem[] {
  const listed = example
    .split(/\r?\n/)
    .flatMap((line) => VAR_LINE.exec(line)?.[1] ?? []);
  const problems: ExampleProblem[] = [];
  for (const name of declared) {
    if (!listed.includes(name)) {
      problems.push({
        name,
        message: "is declared in src/config.ts but missing from .env.example",
      });
    }
  }
  for (const name of new Set(listed)) {
    if (!declared.includes(name)) {
      problems.push({
        name,
        message: "is in .env.example but src/config.ts does not declare it",
      });
    }
  }
  return problems;
}
