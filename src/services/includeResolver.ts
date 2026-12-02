import { readTextFile } from '@tauri-apps/plugin-fs';
import { dirnameOf, resolveWithinRoot } from './pathSafety';
import { mapAsciiDocProse } from './asciidocProse';

const MAX_INCLUDE_DEPTH = 5;
const INCLUDE_RE = /^include::([^[]+)\[(.*?)\]$/gm;

interface IncludeDirective {
  fullMatch: string;
  relativePath: string;
  rawAttributes: string;
}

interface IncludeAttributes {
  leveloffset?: string;
  lines?: string;
  tags?: string[];
}

function applyIncludeAttribute(result: IncludeAttributes, key: string, value: string): void {
  if (key === 'leveloffset') result.leveloffset = value;
  else if (key === 'lines') result.lines = value;
  else if (key === 'tag' && value) result.tags = [...(result.tags ?? []), value];
  else if (key === 'tags' && value) {
    const split = value
      .split(/[;,]/)
      .map((t) => t.trim())
      .filter(Boolean);
    result.tags = [...(result.tags ?? []), ...split];
  }
}

function parseIncludeAttributes(raw: string): IncludeAttributes {
  const result: IncludeAttributes = {};
  if (!raw.trim()) return result;
  const pairRe = /([a-zA-Z0-9_-]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^,\]]*))/g;
  for (const match of raw.matchAll(pairRe)) {
    const key = match[1].toLowerCase();
    const value = (match[2] ?? match[3] ?? match[4] ?? '').trim();
    applyIncludeAttribute(result, key, value);
  }
  return result;
}

function filterByLines(content: string, spec: string): string {
  const lines = content.split(/\r?\n/);
  const selected = new Set<number>();
  for (const part of spec
    .split(/[;,]/)
    .map((p) => p.trim())
    .filter(Boolean)) {
    const rangeMatch = part.match(/^(\d+)\.\.(-?\d+)$/);
    if (rangeMatch) {
      const start = Math.max(1, Number(rangeMatch[1]));
      const rawEnd = Number(rangeMatch[2]);
      const end = rawEnd < 0 ? lines.length : Math.min(lines.length, rawEnd);
      for (let line = start; line <= end; line += 1) selected.add(line);
      continue;
    }
    if (/^\d+$/.test(part)) {
      const line = Number(part);
      if (line >= 1 && line <= lines.length) selected.add(line);
    }
  }
  return lines.filter((_, idx) => selected.has(idx + 1)).join('\n');
}

function filterByTags(content: string, tags: string[]): string {
  const wanted = new Set(tags);
  const lines = content.split(/\r?\n/);
  const active = new Set<string>();
  const output: string[] = [];
  for (const line of lines) {
    const tagMatch = line.match(/\b(tag|end)::([A-Za-z0-9_.-]+)\[\]/);
    if (tagMatch) {
      const [, kind, name] = tagMatch;
      if (kind === 'tag') active.add(name);
      else active.delete(name);
      continue;
    }
    if ([...active].some((name) => wanted.has(name))) {
      output.push(line);
    }
  }
  return output.join('\n');
}

function applyLevelOffset(content: string, rawOffset: string): string {
  const match = rawOffset.match(/^([+-])?(\d+)$/);
  if (!match) return content;
  const sign = match[1];
  const amount = Number(match[2]);
  if (!Number.isFinite(amount)) return content;
  const delta = sign === '-' ? -amount : amount;
  return mapAsciiDocProse(content, (prose) =>
    prose.replace(/^(=+)(\s+)/gm, (_raw, equals: string, space: string) => {
      const nextLevel = Math.min(6, Math.max(1, sign ? equals.length + delta : amount));
      return `${'='.repeat(nextLevel)}${space}`;
    }),
  );
}

function transformIncludedContent(content: string, rawAttributes: string): string {
  const attrs = parseIncludeAttributes(rawAttributes);
  let out = content;
  if (attrs.lines) out = filterByLines(out, attrs.lines);
  if (attrs.tags?.length) out = filterByTags(out, attrs.tags);
  if (attrs.leveloffset) out = applyLevelOffset(out, attrs.leveloffset);
  return out;
}

interface IncludeContext {
  depth: number;
  rootDir: string;
  visited: ReadonlySet<string>;
}

function canResolveIncludes(content: string, currentPath: string | null, depth: number): currentPath is string {
  return Boolean(content && currentPath && depth <= MAX_INCLUDE_DEPTH && dirnameOf(currentPath));
}

function blockedInclude(relativePath: string): string {
  return `// [Include Blocked: ${relativePath}]`;
}

function missingInclude(relativePath: string): string {
  return `// [Include File Not Found: ${relativePath}]`;
}

function recursiveInclude(relativePath: string): string {
  return `// [Recursive Include Warning: ${relativePath}]`;
}

async function resolveDirective(
  directive: IncludeDirective,
  currentPath: string,
  context: IncludeContext,
): Promise<string> {
  const parentDir = dirnameOf(currentPath);
  if (!parentDir) return directive.fullMatch;

  const targetPath = resolveWithinRoot(parentDir, directive.relativePath, context.rootDir);
  if (!targetPath) {
    console.warn(`Refusing to include "${directive.relativePath}": resolves outside the document's folder.`);
    return blockedInclude(directive.relativePath);
  }
  if (context.visited.has(targetPath)) return recursiveInclude(directive.relativePath);

  try {
    const fileText = await readTextFile(targetPath);
    const transformed = transformIncludedContent(fileText, directive.rawAttributes);
    const visited = new Set(context.visited).add(targetPath);
    return resolveIncludeContent(transformed, targetPath, { ...context, depth: context.depth + 1, visited });
  } catch (err) {
    console.warn(`Could not resolve include file: ${targetPath}`, err);
    return missingInclude(directive.relativePath);
  }
}

async function resolveIncludeContent(
  content: string,
  currentPath: string | null,
  context: IncludeContext,
): Promise<string> {
  if (!canResolveIncludes(content, currentPath, context.depth)) return content;

  const directives: IncludeDirective[] = [];
  const marker = `include-${crypto.randomUUID()}`;
  let resolvedContent = mapAsciiDocProse(content, (text) =>
    text.replace(INCLUDE_RE, (fullMatch, relativePath: string, rawAttributes: string) => {
      directives.push({ fullMatch, relativePath: relativePath.trim(), rawAttributes: rawAttributes ?? '' });
      return `${marker}-${directives.length - 1}`;
    }),
  );
  for (const [index, directive] of directives.entries()) {
    const replacement = await resolveDirective(directive, currentPath, context);
    resolvedContent = resolvedContent.replace(`${marker}-${index}`, () => replacement);
  }
  return resolvedContent;
}

/**
 * Resolves `include::filename.adoc[]` directives recursively while pinning
 * every target to the top-level document folder. Parsing, validation, and
 * filesystem work are separated above so each branch has a small, testable
 * responsibility.
 */
export async function resolveIncludes(content: string, currentPath: string | null): Promise<string> {
  const rootDir = currentPath && dirnameOf(currentPath);
  if (!rootDir) return content;

  return resolveIncludeContent(content, currentPath, { depth: 0, rootDir, visited: new Set() });
}
