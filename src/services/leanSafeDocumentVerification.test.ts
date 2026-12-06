import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { describe, expect, it } from 'vitest';
import { SAFE_BLOCK_TYPES, SAFE_SECTION_ROLES } from '../../packages/asciidoc-typst/typescript/src/safeDocument';
import { SAFE_INLINE_TYPES } from '../../packages/asciidoc-typst/typescript/src/safeInline';
import { renderAsciidoc } from './asciidocService';
import { createBibliographyEntry } from './bibliographyService';
import { getPageSize } from './pageSizeService';
import {
  collectAssetReferences,
  collectDiagramCodes,
  diagramAssetPath,
  type PdfPublicationRequest,
} from './pdfPublicationRequest';
import { getPublishTemplate } from './publishTemplateService';
import { normalizeSafeDocument, type ParsedAsciidocNode, type SafeBlock } from './safeDocument';

const run = promisify(execFile);
const LEAN_PROJECT = resolve(process.cwd(), 'packages/asciidoc-typst/lean');
const enabled = process.env.RUN_LEAN_VERIFICATION === '1';

function runLean(args: string[]): Promise<{ stdout: string; stderr: string }> {
  return run('lake', ['exe', 'safeDocumentVerify', ...args], {
    cwd: LEAN_PROJECT,
    timeout: 120_000,
  });
}

async function runJsonWithLean(
  value: unknown,
  argumentsForPath: (path: string) => string[],
): Promise<{ stdout: string; stderr: string }> {
  const directory = await mkdtemp(join(tmpdir(), 'asciidoc-typst-lean-'));
  const path = join(directory, 'input.json');
  try {
    await writeFile(path, JSON.stringify(value), 'utf8');
    return await runLean(argumentsForPath(path));
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

async function verifyJsonWithLean(document: unknown): Promise<{ stdout: string; stderr: string }> {
  return runJsonWithLean(document, (path) => [path]);
}

async function verifyPublicationWithLean(envelope: unknown): Promise<{ stdout: string; stderr: string }> {
  return runJsonWithLean(envelope, (path) => ['--publication', path]);
}

async function verifyWithLean(source: string): Promise<{ stdout: string; stderr: string }> {
  const result = await renderAsciidoc(source);
  expect(result.safeDocument).toBeDefined();
  return verifyJsonWithLean(result.safeDocument);
}

const FLOW_EVENTS = ['frontMatter', 'backMatter', 'chapter', 'appendix', 'part', 'preface', 'other'] as const;

function generatedFlowCases(count: number): string[][] {
  let state = 0x5eed1234;
  const next = () => {
    state = (Math.imul(state, 1_664_525) + 1_013_904_223) >>> 0;
    return state;
  };
  return Array.from({ length: count }, () =>
    Array.from({ length: next() % 11 }, () => FLOW_EVENTS[next() % FLOW_EVENTS.length]),
  );
}

function pageNumberAction(event: string, inFrontMatter: boolean): string | undefined {
  if (event === 'frontMatter' && !inFrontMatter) return 'romanPages';
  if (event !== 'frontMatter' && inFrontMatter) return 'arabicPages';
  return undefined;
}

function headingNumberAction(event: string, inAppendix: boolean): string | undefined {
  if (event === 'appendix' && !inAppendix) return 'appendixHeadings';
  if (event === 'chapter' && inAppendix) return 'decimalHeadings';
  return undefined;
}

function expectedFlowActions(events: readonly string[]): string[] {
  let inFrontMatter = false;
  let inAppendix = false;
  const actions: string[] = [];
  for (const event of events) {
    const pageAction = pageNumberAction(event, inFrontMatter);
    const headingAction = headingNumberAction(event, inAppendix);
    if (pageAction) actions.push(pageAction);
    if (headingAction) actions.push(headingAction);
    inFrontMatter = event === 'frontMatter';
    if (event === 'appendix' || event === 'chapter') inAppendix = event === 'appendix';
  }
  return actions;
}

function compoundNormalizationSummary(block: SafeBlock): unknown {
  switch (block.type) {
    case 'list':
      return {
        type: block.type,
        ordered: block.ordered,
        items: block.items.map((item) => ({
          text: item.text,
          ...(item.inlines.some((inline) => inline.type === 'strong') ? { hasStrong: true } : {}),
          blocks: item.blocks.map(normalizationSummary),
        })),
      };
    case 'table':
      return {
        type: block.type,
        hasHeader: block.hasHeader,
        rows: block.rows.map((row) =>
          row.map((cell) => ({ text: cell.text, colspan: cell.colspan ?? 1, rowspan: cell.rowspan ?? 1 })),
        ),
      };
    case 'quote':
      return {
        type: block.type,
        text: block.text,
        attribution: block.attribution,
        blocks: (block.blocks ?? []).map(normalizationSummary),
      };
    case 'admonition':
      return {
        type: block.type,
        kind: block.kind,
        text: block.text,
        blocks: (block.blocks ?? []).map(normalizationSummary),
      };
    case 'descriptionList':
      return {
        type: block.type,
        items: block.items.map((item) => ({
          term: item.term,
          descriptionText: item.descriptionText,
          blocks: item.descriptionBlocks.map(normalizationSummary),
        })),
      };
    default:
      throw new Error(`unsupported normalization fixture block: ${block.type}`);
  }
}

const COMPOUND_NORMALIZATION_TYPES = new Set<SafeBlock['type']>([
  'list',
  'table',
  'quote',
  'admonition',
  'descriptionList',
]);

function normalizationSummary(block: SafeBlock): unknown {
  if (COMPOUND_NORMALIZATION_TYPES.has(block.type)) return compoundNormalizationSummary(block);
  switch (block.type) {
    case 'section':
      return {
        type: block.type,
        id: block.id,
        title: block.title,
        level: block.level,
        blocks: block.blocks.map(normalizationSummary),
      };
    case 'paragraph':
      return { type: block.type, text: block.text };
    case 'image':
      if (block.asset.kind !== 'document-relative') throw new Error('fixture image must be document-relative');
      return { type: block.type, path: block.asset.relativePath, alt: block.alt };
    case 'code':
      return { type: block.type, language: block.language, code: block.code };
    case 'diagram':
      return { type: block.type, code: block.code };
    default:
      throw new Error(`unsupported normalization fixture block: ${block.type}`);
  }
}

describe.skipIf(!enabled)('Lean SafeDocument verification boundary', () => {
  it('accepts a SafeDocument produced by the real Asciidoctor normalization path', async () => {
    const { stdout } = await verifyWithLean(`= Verified book

[#chapter]
== Chapter

See <<chapter>>.
`);

    expect(stdout).toMatch(/^verified: \d+ blocks, \d+ inlines, 1 IDs/m);
  });

  it('rejects normalization output carrying a duplicate-ID error', async () => {
    await expect(
      verifyWithLean(`= Invalid book

[#duplicate]
== First

[#duplicate]
== Second
`),
    ).rejects.toMatchObject({
      stderr: expect.stringContaining('verification failed: SafeDocument contains 1 error diagnostic(s)'),
    });
  });

  it('rejects typed nodes outside the closed SafeDocument allow-list', async () => {
    await expect(
      verifyJsonWithLean({
        version: 4,
        metadata: { title: 'Invalid', author: '', language: 'en' },
        diagnostics: [],
        blocks: [{ type: 'rawTypst', value: '#evil()' }],
      }),
    ).rejects.toMatchObject({
      stderr: expect.stringContaining('verification failed: SafeDocument contains an invalid'),
    });
  });

  it('rejects malformed and misplaced SafeDocument variants', async () => {
    const metadata = { title: 'Invalid', author: '', language: 'en' };
    await expect(
      verifyJsonWithLean({
        version: 4,
        metadata,
        diagnostics: [],
        blocks: [{ type: 'paragraph', inlines: [], location: { line: 1 } }],
      }),
    ).rejects.toMatchObject({
      stderr: expect.stringContaining('SafeDocument contains an invalid'),
    });
    await expect(
      verifyJsonWithLean({
        version: 4,
        metadata,
        diagnostics: [],
        blocks: [{ type: 'text', value: 'inline at block position' }],
      }),
    ).rejects.toMatchObject({
      stderr: expect.stringContaining('SafeDocument contains an invalid'),
    });
  });

  it('accepts nested block and inline variants from the real normalizer', async () => {
    const { stdout } = await verifyWithLean(`= Complete schema

== Chapter

A *strong* and _emphasized_ paragraph with footnote:[a note].

* first item
** nested item

Term:: Description with \`code\`.

[source,typescript]
----
const value = 1;
----

NOTE: An admonition.

[quote, Author, Work]
____
Quoted paragraph.
____

|===
|Column A |Column B

|Cell A
|Cell B
|===
`);

    expect(stdout).toMatch(/^verified: \d+ blocks, \d+ inlines, \d+ IDs/m);
  });

  it('rejects invalid nested values and closed enum violations', async () => {
    const location = { line: 1 };
    const documents = [
      {
        type: 'paragraph',
        text: 'Unexpected executable field',
        inlines: [],
        location,
        rawTypst: '#evil()',
      },
      {
        type: 'section',
        id: 'invalid id',
        title: 'Invalid ID',
        level: 1,
        location,
        blocks: [],
      },
      {
        type: 'section',
        id: null,
        title: 'Invalid role',
        level: 1,
        sectionRole: 'rawTypst',
        location,
        blocks: [],
      },
      {
        type: 'section',
        id: null,
        title: 'Invalid level',
        level: 9,
        location,
        blocks: [],
      },
      {
        type: 'paragraph',
        text: 'Invalid asset',
        location,
        inlines: [{ type: 'inlineImage', asset: { kind: 'file', path: '/tmp/a' }, alt: 'a' }],
      },
      {
        type: 'paragraph',
        text: 'Traversal asset',
        location,
        inlines: [
          {
            type: 'inlineImage',
            asset: { kind: 'document-relative', relativePath: '../secret.png' },
            alt: 'a',
          },
        ],
      },
      {
        type: 'paragraph',
        text: 'Unsafe link',
        location,
        inlines: [
          {
            type: 'link',
            target: 'javascript:alert(1)',
            children: [],
            isWikilink: false,
            isUnresolvedWikilink: false,
          },
        ],
      },
      {
        type: 'paragraph',
        text: 'Invalid citation',
        location,
        inlines: [{ type: 'citation', key: 'invalid key' }],
      },
      {
        type: 'list',
        ordered: false,
        location,
        items: [{ text: 'item', inlines: [], blocks: [], checked: 'yes', location }],
      },
      {
        type: 'table',
        rows: [[{ text: 'cell', inlines: [], colspan: 0 }]],
        hasHeader: false,
        location,
      },
      {
        type: 'table',
        rows: [
          [
            { text: 'a', inlines: [] },
            { text: 'b', inlines: [] },
          ],
        ],
        hasHeader: false,
        columnWidths: [1],
        location,
      },
      {
        type: 'code',
        language: null,
        code: 'value',
        callouts: [{ number: 2, text: 'second', inlines: [] }],
        location,
      },
    ];

    for (const block of documents) {
      await expect(
        verifyJsonWithLean({
          version: 4,
          metadata: { title: 'Invalid nested value', author: '', language: 'en' },
          diagnostics: [],
          blocks: [block],
        }),
      ).rejects.toMatchObject({
        stderr: expect.stringContaining('SafeDocument contains an invalid'),
      });
    }
  });

  it('rejects excessive inline and total JSON nesting', async () => {
    const metadata = { title: 'Too deep', author: '', language: 'en' };
    const location = { line: 1 };
    let inline: Record<string, unknown> = { type: 'text', value: 'deep' };
    for (let depth = 0; depth < 6; depth += 1) {
      inline = { type: 'strong', children: [inline] };
    }
    await expect(
      verifyJsonWithLean({
        version: 4,
        metadata,
        diagnostics: [],
        blocks: [{ type: 'paragraph', text: 'deep', inlines: [inline], location }],
      }),
    ).rejects.toMatchObject({
      stderr: expect.stringContaining('inline nesting limit'),
    });

    let block: Record<string, unknown> = {
      type: 'paragraph',
      text: 'deep',
      inlines: [],
      location,
    };
    for (let depth = 0; depth < 40; depth += 1) {
      block = { type: 'container', kind: 'open', title: null, blocks: [block], location };
    }
    await expect(verifyJsonWithLean({ version: 4, metadata, diagnostics: [], blocks: [block] })).rejects.toMatchObject({
      stderr: expect.stringContaining('JSON nesting limit'),
    });
  });

  it('rejects publication-part order that moves backward', async () => {
    const location = { line: 1 };
    const metadata = { title: 'Invalid order', author: '', language: 'en' };
    const chapter = {
      type: 'section',
      id: null,
      title: 'Chapter',
      level: 1,
      location,
      blocks: [],
    };
    const frontMatter = {
      type: 'documentPart',
      kind: 'frontMatter',
      title: null,
      location,
      blocks: [],
    };
    const backMatter = { ...frontMatter, kind: 'backMatter' };

    for (const blocks of [
      [chapter, frontMatter],
      [backMatter, chapter],
    ]) {
      await expect(verifyJsonWithLean({ version: 4, metadata, diagnostics: [], blocks })).rejects.toMatchObject({
        stderr: expect.stringContaining('invalid publication-part order'),
      });
    }
  });

  it('extracts front matter, chapter, and appendix flow from real parser output', async () => {
    const { stdout } = await verifyWithLean(`= Publication flow

[frontmatter]
.Foreword
--
Front text.
--

== Chapter

Body text.

[appendix]
== Supplement

Appendix text.
`);

    expect(stdout).toContain('flow: frontMatter,chapter,appendix');
  });

  it('shares the publication-flow fixture with the Rust Typst writer', async () => {
    const fixture = resolve(process.cwd(), 'packages/asciidoc-typst/fixtures/publication-flow.json');
    const { stdout } = await runLean([fixture]);

    expect(stdout).toContain('flow: frontMatter,chapter,appendix,other,chapter');
    expect(stdout).toContain('actions: romanPages,arabicPages,appendixHeadings,decimalHeadings');
  });

  it('shares collision-free label encodings with the Rust Typst writer', async () => {
    const fixturePath = resolve(process.cwd(), 'packages/asciidoc-typst/fixtures/label-encoding.json');
    const fixture = JSON.parse(await readFile(fixturePath, 'utf8')) as {
      cases: Array<{ id: string; label: string }>;
    };

    for (const labelCase of fixture.cases) {
      const { stdout } = await runLean(['--label', labelCase.id]);
      expect(stdout.trim()).toBe(labelCase.label);
    }
  });

  it('matches the shared publication-flow case corpus', async () => {
    const fixturePath = resolve(process.cwd(), 'packages/asciidoc-typst/fixtures/publication-flow-cases.json');
    const fixture = JSON.parse(await readFile(fixturePath, 'utf8')) as {
      cases: Array<{ name: string; events: string[]; actions: string[] }>;
    };

    for (const flowCase of fixture.cases) {
      const blocks = flowCase.events.map((event, index) => {
        const location = { line: index + 1 };
        if (event === 'frontMatter') {
          return { type: 'documentPart', kind: 'frontMatter', title: null, location, blocks: [] };
        }
        if (event === 'backMatter') {
          return { type: 'documentPart', kind: 'backMatter', title: null, location, blocks: [] };
        }
        if (['chapter', 'appendix', 'part', 'preface'].includes(event)) {
          return {
            type: 'section',
            id: `section-${index}`,
            title: event,
            level: 1,
            ...(event === 'chapter' ? {} : { sectionRole: event }),
            location,
            blocks: [],
          };
        }
        return { type: 'paragraph', text: 'other', inlines: [], location };
      });
      const { stdout } = await verifyJsonWithLean({
        version: 4,
        metadata: { title: flowCase.name, author: '', language: 'en' },
        diagnostics: [],
        blocks,
      });
      expect(stdout, flowCase.name).toContain(`actions: ${flowCase.actions.join(',')}`);
    }
  });

  it('matches deterministic generated publication-flow properties', async () => {
    for (const events of generatedFlowCases(64)) {
      const { stdout } = await runLean(['--flow', events.join(',')]);
      expect(stdout.trim(), events.join(' → ')).toBe(expectedFlowActions(events).join(','));
    }
  }, 30_000);

  it('keeps TypeScript and Lean vocabularies aligned with the neutral contract', async () => {
    const fixturePath = resolve(process.cwd(), 'packages/asciidoc-typst/fixtures/safe-document-contract.json');
    const contract = JSON.parse(await readFile(fixturePath, 'utf8')) as {
      versions: number[];
      blockTypes: string[];
      inlineTypes: string[];
      sectionRoles: string[];
      flowEvents: string[];
    };
    expect([...SAFE_BLOCK_TYPES]).toEqual(contract.blockTypes);
    expect([...SAFE_INLINE_TYPES]).toEqual(contract.inlineTypes);
    expect([...SAFE_SECTION_ROLES]).toEqual(contract.sectionRoles);

    const { stdout } = await runLean(['--vocabulary']);
    expect(stdout.trim().split('\n')).toEqual([
      `blocks:${contract.blockTypes.join(',')}`,
      `inlines:${contract.inlineTypes.join(',')}`,
      `versions:${contract.versions.join(',')}`,
      `roles:${contract.sectionRoles.join(',')}`,
      `flow:${contract.flowEvents.join(',')}`,
    ]);
  });

  it('matches the shared parser-AST normalization corpus', async () => {
    const fixturePath = resolve(process.cwd(), 'packages/asciidoc-typst/fixtures/normalization-cases.json');
    const fixture = JSON.parse(await readFile(fixturePath, 'utf8')) as {
      cases: Array<{ name: string; ast: ParsedAsciidocNode; expected: unknown }>;
    };

    for (const testCase of fixture.cases) {
      const document = normalizeSafeDocument(
        { context: 'document', blocks: [testCase.ast] },
        { title: testCase.name, author: '', language: 'en' },
      );
      expect(document.diagnostics, testCase.name).toEqual([]);
      expect(normalizationSummary(document.blocks[0]), testCase.name).toEqual(testCase.expected);
    }

    const { stdout } = await runLean(['--normalization-cases', fixturePath]);
    expect(stdout.trim()).toBe(`verified normalization cases: ${fixture.cases.length}`);
  });

  it('verifies the document, bibliography, assets, and plan as one publication request', async () => {
    const rendered = await renderAsciidoc(`= Verified publication

cite:[source]

image::images/cover.png[Cover]

[source,mermaid]
----
graph TD
  A --> B
----
`);
    const document = rendered.safeDocument!;
    const assetPaths = [
      ...collectAssetReferences(document)
        .filter((asset) => asset.kind === 'document-relative')
        .map((asset) => asset.relativePath),
      ...collectDiagramCodes(document).map(diagramAssetPath),
    ];
    const request = {
      document,
      template: getPublishTemplate('manuscript'),
      pageSize: getPageSize('A4'),
      cover: {
        title: 'Verified publication',
        subtitle: '',
        author: '',
        publisher: '',
        frontImagePath: '',
        backImagePath: '',
      },
      publication: {
        tocDepth: 3,
        figureCaption: 'Figure',
        tableCaption: 'Table',
        exampleCaption: 'Example',
      },
      bibliography: [createBibliographyEntry('source')],
      assets: assetPaths.map((path) => ({ path, resolvedPath: `/verified/${path}`, mediaType: 'image/svg+xml' })),
      pdfA: true,
      documentRoot: '/verified',
    } satisfies PdfPublicationRequest;

    const contractPath = resolve(process.cwd(), 'packages/asciidoc-typst/fixtures/publication-request-contract.json');
    const contract = JSON.parse(await readFile(contractPath, 'utf8')) as Record<string, string[]>;
    const sortedKeys = (value: object) => Object.keys(value).sort();
    expect(sortedKeys(request)).toEqual([...contract.topLevelFields].sort());
    expect([...new Set([...sortedKeys(request.template), 'accentColor'])].sort()).toEqual(
      [...contract.templateFields].sort(),
    );
    expect(sortedKeys(request.pageSize)).toEqual([...contract.pageSizeFields].sort());
    expect(sortedKeys(request.cover)).toEqual([...contract.coverFields].sort());
    expect(sortedKeys(request.publication)).toEqual([...contract.publicationFields].sort());
    expect(sortedKeys(request.assets[0])).toEqual([...contract.assetFields].sort());
    expect(sortedKeys(request.bibliography[0])).toEqual([...contract.bibliographyFields].sort());

    const { stdout: contractOutput } = await runLean(['--publication-contract']);
    expect(contractOutput.trim().split('\n')).toEqual(
      Object.entries(contract).map(([name, fields]) => `${name}:${fields.join(',')}`),
    );

    await expect(verifyPublicationWithLean(request)).resolves.toMatchObject({
      stdout: expect.stringContaining('verified publication:'),
    });
    await expect(verifyPublicationWithLean({ ...request, bibliography: [] })).rejects.toMatchObject({
      stderr: expect.stringContaining('unresolved citation'),
    });
    await expect(verifyPublicationWithLean({ ...request, assets: [] })).rejects.toMatchObject({
      stderr: expect.stringContaining('asset manifest is not closed'),
    });
    await expect(
      verifyPublicationWithLean({ ...request, publication: { ...request.publication, tocDepth: 7 } }),
    ).rejects.toMatchObject({ stderr: expect.stringContaining('TOC depth') });
    await expect(
      verifyPublicationWithLean({ ...request, pageSize: { ...request.pageSize, id: 'Ledger' } }),
    ).rejects.toMatchObject({ stderr: expect.stringContaining('pageSize') });
  });
});
