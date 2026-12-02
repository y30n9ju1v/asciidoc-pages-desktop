import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { describe, expect, it } from 'vitest';
import { renderAsciidoc } from './asciidocService';

const run = promisify(execFile);
const LEAN_PROJECT = resolve(process.cwd(), 'packages/asciidoc-typst/lean');
const enabled = process.env.RUN_LEAN_VERIFICATION === '1';

async function verifyJsonWithLean(document: unknown): Promise<{ stdout: string; stderr: string }> {
  const directory = await mkdtemp(join(tmpdir(), 'asciidoc-typst-lean-'));
  const path = join(directory, 'safe-document.json');
  try {
    await writeFile(path, JSON.stringify(document), 'utf8');
    return await run('lake', ['exe', 'safeDocumentVerify', path], {
      cwd: LEAN_PROJECT,
      timeout: 120_000,
    });
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

async function verifyWithLean(source: string): Promise<{ stdout: string; stderr: string }> {
  const result = await renderAsciidoc(source);
  expect(result.safeDocument).toBeDefined();
  return verifyJsonWithLean(result.safeDocument);
}

async function verifyPathWithLean(path: string): Promise<{ stdout: string; stderr: string }> {
  return run('lake', ['exe', 'safeDocumentVerify', path], {
    cwd: LEAN_PROJECT,
    timeout: 120_000,
  });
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
      stderr: expect.stringContaining('verification failed: SafeDocument contains 1 unsupported typed object(s)'),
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
      stderr: expect.stringContaining('malformed or misplaced typed object(s)'),
    });
    await expect(
      verifyJsonWithLean({
        version: 4,
        metadata,
        diagnostics: [],
        blocks: [{ type: 'text', value: 'inline at block position' }],
      }),
    ).rejects.toMatchObject({
      stderr: expect.stringContaining('malformed or misplaced typed object(s)'),
    });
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
    const { stdout } = await verifyPathWithLean(fixture);

    expect(stdout).toContain('flow: frontMatter,chapter,appendix,other,chapter');
    expect(stdout).toContain('actions: romanPages,arabicPages,appendixHeadings,decimalHeadings');
  });

  it('shares collision-free label encodings with the Rust Typst writer', async () => {
    const fixturePath = resolve(process.cwd(), 'packages/asciidoc-typst/fixtures/label-encoding.json');
    const fixture = JSON.parse(await readFile(fixturePath, 'utf8')) as {
      cases: Array<{ id: string; label: string }>;
    };

    for (const labelCase of fixture.cases) {
      const { stdout } = await run('lake', ['exe', 'safeDocumentVerify', '--label', labelCase.id], {
        cwd: LEAN_PROJECT,
        timeout: 120_000,
      });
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
});
