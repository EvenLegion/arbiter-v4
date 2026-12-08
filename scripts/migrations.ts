const CONTRACT_HEADER = /^--[ \t]*contract:[ \t]*\S/;

type Rule = {
  readonly pattern: RegExp;
  readonly message: string;
};

const RULES: readonly Rule[] = [
  {
    pattern: /\bDROP\s+(TABLE|TYPE|SCHEMA|VIEW|MATERIALIZED\s+VIEW|SEQUENCE)\b/,
    message: "drops a $1",
  },
  {
    pattern:
      /\bALTER\s+TABLE\b[^;]*\bDROP\s+(?!CONSTRAINT\b|DEFAULT\b|NOT\s+NULL\b|IDENTITY\b|EXPRESSION\b)/,
    message: "drops a column",
  },
  { pattern: /\bRENAME\b/, message: "renames something" },
  {
    pattern:
      /\bALTER\s+(?:COLUMN\s+)?(?:"[^"]+"|\w+)\s+(?:SET\s+DATA\s+)?TYPE\b/,
    message: "changes a column's type",
  },
  { pattern: /\bSET\s+NOT\s+NULL\b/, message: "sets NOT NULL" },
  { pattern: /\b(TRUNCATE|DELETE\s+FROM)\b/, message: "deletes rows" },
];

const ADD_ENUM_VALUE =
  /\bALTER\s+TYPE\s+(?:"?\w+"?\s*\.\s*)?"?(\w+)"?[^;]*\bADD\s+VALUE\b/g;

const TRANSACTION_CONTROL =
  /(?:^|;)\s*(?:BEGIN|START\s+TRANSACTION|COMMIT|ROLLBACK|END)(?:\s+(?:TRANSACTION|WORK))?\s*(?:;|$)|\bCONCURRENTLY\b/;

export function controlsItsTransaction(sql: string): boolean {
  return TRANSACTION_CONTROL.test(withoutCommentsAndStrings(sql).toUpperCase());
}

export function hasContractHeader(sql: string): boolean {
  return CONTRACT_HEADER.test(sql.trimStart());
}

const TOKEN =
  /"(?:[^"]|"")*"|(?<![\w$])[Ee]'(?:[^'\\]|\\[\s\S]|'')*'|'(?:[^']|'')*'|(\$\w*\$)([\s\S]*?)\1|\/\*[\s\S]*?\*\/|--[^\n]*/g;

export function withoutCommentsAndStrings(sql: string): string {
  return sql.replaceAll(TOKEN, (token, dollar?: string, body?: string) => {
    if (dollar !== undefined && body !== undefined) {
      return `${dollar}${withoutCommentsAndStrings(body)}${dollar}`;
    }
    if (token.startsWith('"')) return token;
    if (/^[Ee]'/.test(token)) return "''";
    if (token.startsWith("'")) return "''";
    return " ";
  });
}

export function v3Enums(baselineSql: string): string[] {
  return [...baselineSql.matchAll(/CREATE TYPE "(\w+)" AS ENUM/g)].flatMap(
    (match) => match[1] ?? [],
  );
}

export function forbiddenStatements(
  sql: string,
  enums: readonly string[],
): string[] {
  if (hasContractHeader(sql)) return [];
  const code = withoutCommentsAndStrings(sql).toUpperCase();
  const found = RULES.flatMap(({ pattern, message }) => {
    const match = pattern.exec(code);
    return match === null
      ? []
      : [message.replace("$1", (match[1] ?? "").toLowerCase())];
  });
  const upper = enums.map((name) => name.toUpperCase());
  for (const match of code.matchAll(ADD_ENUM_VALUE)) {
    if (upper.includes(match[1] ?? "")) {
      found.push("adds a value to a v3 enum");
    }
  }
  return found;
}
