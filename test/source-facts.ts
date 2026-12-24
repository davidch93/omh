// Reads a source file for the architecture rules: what it imports, and which globals and members it uses.
import ts from "typescript";

/** Objects whose properties are the globals themselves: `globalThis.Bun` is `Bun`. */
const GLOBAL_OBJECTS: ReadonlySet<string> = new Set(["globalThis", "global"]);

/** Modules whose bindings stand for a global, so `import { spawn } from "bun"` reads as `Bun.spawn`. */
const MODULE_GLOBALS: Readonly<Record<string, string>> = {
  bun: "Bun",
  "node:process": "process",
  process: "process",
  "node:fs": "fs",
  "node:fs/promises": "fs",
};

export interface SourceFile {
  /** Relative to the repo root, with `/` separators. */
  path: string;
  source: string;
}

export interface Use {
  name: string;
  line: number;
}

export interface Facts {
  path: string;
  isTest: boolean;
  imports: Use[];
  globals: Use[];
  members: Use[];
}

export function readFacts(file: SourceFile): Facts {
  const sf = ts.createSourceFile(file.path, file.source, ts.ScriptTarget.Latest, true);
  const facts: Facts = {
    path: file.path,
    isTest: isTestCode(file.path),
    imports: [],
    globals: [],
    members: [],
  };
  const lineOf = (node: ts.Node) => sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1;
  const aliases = new Map<string, string>();
  for (const statement of sf.statements) {
    for (const [local, global] of moduleAliases(statement)) aliases.set(local, global);
  }
  const collectAliases = (node: ts.Node): void => {
    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.initializer) {
      const owner = ownerOf(node.initializer, aliases);
      if (owner) aliases.set(node.name.text, owner);
    }
    ts.forEachChild(node, collectAliases);
  };
  collectAliases(sf);

  const visit = (node: ts.Node, inType: boolean): void => {
    const line = lineOf(node);
    const specifier = moduleSpecifierOf(node);
    if (specifier !== undefined) facts.imports.push({ name: specifier, line });
    for (const name of membersOf(node, aliases)) facts.members.push({ name, line });
    if (ts.isIdentifier(node) && !inType && isReference(node)) {
      facts.globals.push({ name: node.text, line });
    }
    const typeOnly =
      (ts.isTypeNode(node) && !isClassExtends(node)) ||
      ts.isInterfaceDeclaration(node) ||
      ts.isTypeAliasDeclaration(node);
    ts.forEachChild(node, (child) => visit(child, inType || typeOnly));
  };
  visit(sf, false);
  return facts;
}

function moduleSpecifierOf(node: ts.Node): string | undefined {
  let specifier: ts.Node | undefined;
  if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node))
    specifier = node.moduleSpecifier;
  else if (
    ts.isImportEqualsDeclaration(node) &&
    ts.isExternalModuleReference(node.moduleReference)
  ) {
    specifier = node.moduleReference.expression;
  } else if (ts.isImportTypeNode(node) && ts.isLiteralTypeNode(node.argument)) {
    specifier = node.argument.literal;
  } else if (ts.isCallExpression(node) && isImportOrRequire(node.expression)) {
    specifier = node.arguments[0];
  }
  return specifier && ts.isStringLiteralLike(specifier) ? specifier.text : undefined;
}

function isImportOrRequire(callee: ts.Expression): boolean {
  return (
    callee.kind === ts.SyntaxKind.ImportKeyword ||
    (ts.isIdentifier(callee) && callee.text === "require")
  );
}

/** Default and namespace imports of a module in `MODULE_GLOBALS`, as local name → global. */
function moduleAliases(statement: ts.Statement): [string, string][] {
  if (!ts.isImportDeclaration(statement) || !ts.isStringLiteral(statement.moduleSpecifier))
    return [];
  const global = MODULE_GLOBALS[statement.moduleSpecifier.text];
  const clause = statement.importClause;
  if (!global || !clause) return [];
  const aliases: [string, string][] = clause.name ? [[clause.name.text, global]] : [];
  if (clause.namedBindings && ts.isNamespaceImport(clause.namedBindings)) {
    aliases.push([clause.namedBindings.name.text, global]);
  }
  return aliases;
}

/**
 * Members read off a global: `Bun.spawn`, `process["env"]`, `import.meta.env`,
 * `const { env } = process` and `import { env } from "node:process"` all count.
 */
function membersOf(node: ts.Node, aliases: ReadonlyMap<string, string>): string[] {
  const owner = (expression: ts.Node) => ownerOf(expression, aliases);
  const named = (object: string | undefined, names: (string | undefined)[]) =>
    object ? names.filter((name) => name !== undefined).map((name) => `${object}.${name}`) : [];

  if (ts.isPropertyAccessExpression(node)) return named(owner(node.expression), [node.name.text]);
  if (ts.isElementAccessExpression(node) && ts.isStringLiteralLike(node.argumentExpression)) {
    return named(owner(node.expression), [node.argumentExpression.text]);
  }
  if (ts.isVariableDeclaration(node) && ts.isObjectBindingPattern(node.name) && node.initializer) {
    return named(owner(node.initializer), node.name.elements.map(bindingName));
  }
  const isModuleStatement = ts.isImportDeclaration(node) || ts.isExportDeclaration(node);
  if (isModuleStatement && node.moduleSpecifier && ts.isStringLiteral(node.moduleSpecifier)) {
    return named(MODULE_GLOBALS[node.moduleSpecifier.text], importedNames(node));
  }
  return [];
}

/**
 * The global an expression stands for, seen through parentheses, casts and `await`: `Bun`,
 * `globalThis.Bun`, a local alias, or `import("bun")` and `require("bun")`.
 */
function ownerOf(node: ts.Node, aliases: ReadonlyMap<string, string>): string | undefined {
  const expression = unwrap(node);
  if (ts.isMetaProperty(expression)) {
    return `${ts.tokenToString(expression.keywordToken)}.${expression.name.text}`;
  }
  if (ts.isIdentifier(expression)) return aliases.get(expression.text) ?? expression.text;
  if (ts.isPropertyAccessExpression(expression)) {
    const object = ownerOf(expression.expression, aliases);
    return object && GLOBAL_OBJECTS.has(object) ? expression.name.text : undefined;
  }
  const specifier = moduleSpecifierOf(expression);
  return specifier === undefined ? undefined : MODULE_GLOBALS[specifier];
}

function unwrap(node: ts.Node): ts.Node {
  let current = node;
  while (
    ts.isParenthesizedExpression(current) ||
    ts.isAsExpression(current) ||
    ts.isSatisfiesExpression(current) ||
    ts.isNonNullExpression(current) ||
    ts.isTypeAssertionExpression(current) ||
    ts.isAwaitExpression(current)
  ) {
    current = current.expression;
  }
  return current;
}

function isClassExtends(node: ts.Node): boolean {
  const clause = node.parent;
  return (
    ts.isExpressionWithTypeArguments(node) &&
    ts.isHeritageClause(clause) &&
    clause.token === ts.SyntaxKind.ExtendsKeyword &&
    ts.isClassLike(clause.parent)
  );
}

function bindingName(element: ts.BindingElement): string | undefined {
  const key = element.propertyName ?? element.name;
  return ts.isIdentifier(key) || ts.isStringLiteral(key) ? key.text : undefined;
}

function importedNames(node: ts.ImportDeclaration | ts.ExportDeclaration): string[] {
  const bindings = ts.isImportDeclaration(node)
    ? node.importClause?.namedBindings
    : node.exportClause;
  if (!bindings || ts.isNamespaceImport(bindings) || ts.isNamespaceExport(bindings)) return [];
  return bindings.elements.map((element) => (element.propertyName ?? element.name).text);
}

/** False where the identifier names a property or declares a binding, rather than reading one. */
function isReference(id: ts.Identifier): boolean {
  const parent = id.parent as ts.Node & { name?: ts.Node; propertyName?: ts.Node };
  if (ts.isShorthandPropertyAssignment(parent)) return true;
  return parent.name !== id && parent.propertyName !== id;
}

export function isTestCode(path: string): boolean {
  return (
    path.endsWith(".test.ts") ||
    /^packages\/[^/]+\/src\/testing(\.ts$|\/)/.test(path) ||
    path === "packages/core/src/host/fake.ts"
  );
}
