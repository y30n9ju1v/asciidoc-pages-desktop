# Reliability regression checks

These checks supplement, rather than replace, signed macOS release testing.

## 1. Save and recovery failures

`src/hooks/useDocument.test.tsx` exercises the real hook with controlled filesystem/picker boundaries:

- Permission denial, disk-full errors and external modification conflicts preserve dirty edits, the current path and recovery data; retry uses the original comparison baseline.
- Cancelling the picker or failing the history backup prevents a manuscript write.
- Edits made during a save remain dirty, and simultaneous saves are serialized.

`src/services/recoveryService.test.ts` rejects malformed snapshots and checks failure handling without touching manuscript files. `src/hooks/useDocumentRecovery.test.tsx` prevents a delayed recovery answer from replacing newer work or deleting its recovery data.

The native `document_store` tests use real temporary files for conflict detection, scope rejection, and denied temporary-file creation. The permission test requires an unprivileged Unix user. Disk-full hook tests inject an error; they do **not** simulate an actual full volume, abrupt process termination or power loss.

## 2. Asynchronous document and folder changes

- An older open request cannot replace a newer open request or typing performed while reading.
- Completing a save does not change a subsequently opened document.
- `src/hooks/useBookProject.test.tsx` switches folders during a save and checks both the new project's visible state and its next-save comparison baseline.
- Existing queue, preview and book-layout tests continue covering latest-result selection and per-folder drafts.

## 3. Sample book → SafeDocument → native PDF

```sh
cd desktop-app
npm test -- --run
npm run test:publication
```

The second command requires the Rust build toolchain and Poppler's `pdftotext` on PATH. Missing prerequisites fail explicitly. It reads the current `sample-book/main.adoc`, uses the production recursive include resolver, normalizer and publication request builder, then passes the actual JSON contract to a Rust test bridge. All three built-in styles compile at A4 through the production asset loader, Typst writer and PDF compiler.

Assertions cover source assets/cover availability, diagnostics, cross-reference integrity, source labels, diagram asset references and extracted PDF text for chapters, author, footnotes, endnotes and bibliography. Test JSON/PDF/source artifacts are isolated in a fresh temporary directory and removed afterwards. The ordinary test suite runs the fast preparation check; native compilation is opt-in, not silently treated as a passing ordinary test.

Boundaries replaced for this test:

- Node reads files instead of the Tauri filesystem bridge.
- Mock Tauri scope stands in for the native folder picker.
- Mermaid diagrams use explicit SVG test doubles. Real Mermaid layout, clipping, page aesthetics and signed sandbox behavior still require browser/installed-app checks. Text extraction does not prove visual quality or PDF/A compliance.

The native bridge is ignored in ordinary `cargo test`; run it through `test:publication`, which supplies fresh request data. Existing native visual-regression tests remain separate.

## 4. Lean-verified publication boundary

검증 모델과 증명 범위의 상세 설명은 [packages/asciidoc-typst/LEAN_VERIFICATION.md](./packages/asciidoc-typst/LEAN_VERIFICATION.md)를 참고한다.

```sh
npm run verify:publication-core
```

This command builds the pinned Lean 4 project, checks its proofs and CLI boundary tests, then runs the Rust Typst writer contract tests. It requires Elan/Lean and Rust; it does not require Poppler or compile the sample book PDF.

The shared fixtures under `packages/asciidoc-typst/fixtures/` compare both implementations at their boundary:

- `label-encoding.json` keeps Rust and Lean user-label encoders byte-for-byte consistent, including Unicode and reserved prefixes.
- `publication-flow.json` checks one complete SafeDocument publication sequence.
- `publication-flow-cases.json` covers repeated front matter, appendix transitions, ordinary intervening blocks, back matter, part and preface roles.
- `normalization-cases.json` compares the production TypeScript AST normalizer with Lean's reference normalizer for the supported parser-AST subset.
- `publication-request-contract.json` keeps the complete request and nested wire-field vocabulary aligned across TypeScript, Lean and Rust.

Lean retains the original JSON and schema proof, decodes a recursive closed block/inline tree, and derives semantic facts only from that tree. It explicitly migrates the type-indexed v1–v4 models into the current semantic model. It rejects unknown keys, unsafe semantic strings, prose/inline contradictions, invalid full table grids/callout relations, resource-limit violations and invalid `front → body → back` ordering. The eight-case normalization corpus now includes nested list/strong inline, table spans, compound quote/admonition and description-list children. The publication integration test sends a TypeScript value statically checked as the real `PdfPublicationRequest`; Lean additionally requires citation/bibliography closure, exact document/diagram/cover asset-manifest closure, closed page-size/template IDs, bounded TOC/captions, unique typed anchors, exact contiguous per-kind counters and a canonical well-formed plan. Mermaid paths are derived independently in Lean rather than accepted as caller claims. A fixed seed generates 64 flow sequences, while the neutral SafeDocument and publication-request contracts keep TypeScript, Lean and Rust vocabularies aligned. This remains a conformance boundary, not a formal proof of Asciidoctor, the Rust compiler or Typst engine. `.github/workflows/publication-verification.yml` runs the same command for relevant pull requests and pushes.
