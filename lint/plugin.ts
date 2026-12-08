import { existsSync } from "node:fs";
import { dirname, join, relative, sep } from "node:path";
import type { RuleTester } from "oxlint/plugins-dev";

type Rule = Extract<
  Parameters<RuleTester["run"]>[1],
  { create: (context: never) => unknown }
>;

type Comment = ReturnType<
  Parameters<Rule["create"]>[0]["sourceCode"]["getAllComments"]
>[number];

const TOOL_DIRECTIVE =
  /^(?:\s*(?:oxlint|eslint)-(?:disable|enable)(?:-next-line|-line)?\b|\s*@ts-(?:expect-error|ignore|nocheck)\b|\/\s*<reference\b)/;

const isToolDirective = (comment: Comment): boolean =>
  comment.type === "Shebang" || TOOL_DIRECTIVE.test(comment.value);

const removalRange = (
  text: string,
  comment: Comment,
): [start: number, end: number] => {
  const lineStart = text.lastIndexOf("\n", comment.start - 1) + 1;
  const newline = text.indexOf("\n", comment.end);
  const lineEnd = newline === -1 ? text.length : newline;
  const aloneOnItsLines =
    text.slice(lineStart, comment.start).trim() === "" &&
    text.slice(comment.end, lineEnd).trim() === "";
  if (aloneOnItsLines) {
    return [lineStart, newline === -1 ? text.length : newline + 1];
  }
  let start = comment.start;
  while (start > lineStart && /[ \t]/.test(text.charAt(start - 1))) start--;
  return [start, comment.end];
};

const noComments: Rule = {
  meta: {
    type: "suggestion",
    fixable: "code",
    messages: {
      noComment:
        "Comments aren't allowed. Make the code say it, or record the reason in an ADR or the README next to the code.",
    },
  },
  create(context) {
    return {
      Program() {
        for (const comment of context.sourceCode.getAllComments()) {
          if (isToolDirective(comment)) continue;
          context.report({
            messageId: "noComment",
            loc: comment.loc,
            fix: (fixer) =>
              fixer.removeRange(removalRange(context.sourceCode.text, comment)),
          });
        }
      },
    };
  },
};

type Context = Parameters<Rule["create"]>[0];

type Visitor = ReturnType<Rule["create"]>;

type NodeOf<Type extends keyof Visitor> = Parameters<
  NonNullable<Visitor[Type]>
>[0];

type Expression = NodeOf<"MemberExpression">["object"];

type Named = { type: string; name?: unknown; value?: unknown };

const ENV_READERS = [/^src\/config\.ts$/, /^scripts\//];

const DISCORD_JS_HOME = [/^src\/discord\/live\//];

const PROCESS_MODULES = new Set(["process", "node:process"]);

const repoRoots = new Map<string, string | undefined>();

const repoRootAbove = (directory: string): string | undefined => {
  if (repoRoots.has(directory)) return repoRoots.get(directory);
  const parent = dirname(directory);
  const root = existsSync(join(directory, "pnpm-workspace.yaml"))
    ? directory
    : parent === directory
      ? undefined
      : repoRootAbove(parent);
  repoRoots.set(directory, root);
  return root;
};

const inRepo = (context: Context, patterns: RegExp[]): boolean => {
  const root = repoRootAbove(dirname(context.filename)) ?? context.cwd;
  const path = relative(root, context.filename).split(sep).join("/");
  return patterns.some((pattern) => pattern.test(path));
};

const nameOf = (node: Named | null | undefined): string | undefined => {
  if (node?.type === "Identifier" && typeof node.name === "string") {
    return node.name;
  }
  if (node?.type === "Literal" && typeof node.value === "string") {
    return node.value;
  }
  return undefined;
};

const propertyOf = (member: NodeOf<"MemberExpression">): string | undefined =>
  member.computed && member.property.type === "Identifier"
    ? undefined
    : nameOf(member.property);

const isProcess = (node: Expression): boolean =>
  node.type === "MemberExpression"
    ? nameOf(node.object) === "globalThis" && propertyOf(node) === "process"
    : nameOf(node) === "process";

const isImportMeta = (node: Expression): boolean =>
  node.type === "MetaProperty" && nameOf(node.meta) === "import";

const noDirectEnv: Rule = {
  meta: {
    type: "problem",
    messages: {
      directEnv:
        "Read config from app.config (ADR 0009). Only src/config.ts and scripts read process.env.",
    },
  },
  create(context) {
    if (inRepo(context, ENV_READERS)) return {};
    return {
      MemberExpression(node) {
        if (propertyOf(node) !== "env") return;
        if (isProcess(node.object) || isImportMeta(node.object)) {
          context.report({ messageId: "directEnv", node });
        }
      },
      VariableDeclarator(node) {
        if (node.init === null || !isProcess(node.init)) return;
        if (node.id.type !== "ObjectPattern") return;
        for (const property of node.id.properties) {
          if (property.type === "Property" && nameOf(property.key) === "env") {
            context.report({ messageId: "directEnv", node: property });
          }
        }
      },
      ImportDeclaration(node) {
        if (!PROCESS_MODULES.has(node.source.value)) return;
        for (const specifier of node.specifiers) {
          if (
            specifier.type === "ImportSpecifier" &&
            nameOf(specifier.imported) === "env"
          ) {
            context.report({ messageId: "directEnv", node: specifier });
          }
        }
      },
    };
  },
};

const isDiscordJs = (source: Named | null): boolean => {
  const name = nameOf(source);
  return (
    name !== undefined &&
    (name === "discord.js" ||
      name.startsWith("discord.js/") ||
      name.startsWith("@discordjs/"))
  );
};

const discordJsOnlyInLive: Rule = {
  meta: {
    type: "problem",
    messages: {
      discordJs:
        "Only src/discord/live/ imports discord.js. Use the Discord port (ADR 0002).",
    },
  },
  create(context) {
    if (inRepo(context, DISCORD_JS_HOME)) return {};
    const check = (
      node:
        | NodeOf<"ImportDeclaration">
        | NodeOf<"ExportNamedDeclaration">
        | NodeOf<"ExportAllDeclaration">
        | NodeOf<"ImportExpression">,
    ) => {
      if (isDiscordJs(node.source)) {
        context.report({ messageId: "discordJs", node });
      }
    };
    return {
      ImportDeclaration: check,
      ExportNamedDeclaration: check,
      ExportAllDeclaration: check,
      ImportExpression: check,
    };
  },
};

export default {
  meta: { name: "arbiter" },
  rules: {
    "discord-js-only-in-live": discordJsOnlyInLive,
    "no-comments": noComments,
    "no-direct-env": noDirectEnv,
  },
};
