# Lean 4 형식 검증

이 문서는 AsciiDoc Studio가 Lean 4로 무엇을 검사하고 증명하는지, 그 결과가 TypeScript와 Rust 출판 파이프라인에서 어떤 의미를 갖는지 설명한다. 구현의 기준 소스는 `packages/asciidoc-typst/lean/`이며, Lean 버전은 `lean/lean-toolchain`에 고정한다.

## 1. 목적과 신뢰 경계

AsciiDoc 원문은 곧바로 Typst로 변환되지 않는다.

```text
AsciiDoc 원문
  → Asciidoctor AST
  → TypeScript 정규화
  → SafeDocument
  → PdfPublicationRequest
  → Rust Typst writer
  → Typst/PDF
```

Lean은 주로 `SafeDocument`부터 `PdfPublicationRequest`까지의 렌더러 독립 계약을 검증한다. 목표는 다음과 같다.

- JSON이 예상한 버전과 재귀 구조를 정확히 따르는지 확인한다.
- 검증 후 의미 계산이 원본 JSON을 다시 해석하지 않고 하나의 typed tree만 사용하게 한다.
- 문서 전체를 봐야 알 수 있는 ID, 참조, 인용, 자산, 표, 번호, 출판 순서 불변조건을 검사한다.
- 출판 계획과 상태 전이의 중요한 성질을 개별 테스트가 아닌 일반 정리로 증명한다.
- TypeScript, Lean, Rust 구현 사이의 계약 drift를 공유 fixture와 CI로 차단한다.

Lean 검증은 앱 런타임에 포함되지 않는다. CI와 개발 검증 과정에서 실행되며, Rust는 런타임에서 경로, 요청 크기, Typst 값 범위 같은 자기 신뢰 경계를 다시 검사한다.

## 2. 검증 결과의 구조

검증의 핵심 결과는 다음 세 단계로 구성된다.

| 결과                         | 의미                                                                                                     |
| ---------------------------- | -------------------------------------------------------------------------------------------------------- |
| `VerifiedDocument`           | 원본 JSON, wire version, 재귀 스키마 증명, 닫힌 Lean block/inline tree와 문서 facts를 함께 보유한다.     |
| `VerifiedPublicationPlan`    | 라벨, 참조, 흐름, 형식별 번호가 한 문서에서 결정적으로 유도됐고 계획이 well-formed임을 보유한다.         |
| `VerifiedPublicationRequest` | 검증 문서와 계획뿐 아니라 출판 옵션, bibliography, 표지 및 asset manifest의 폐쇄성 증명을 함께 보유한다. |

검증된 값을 만들지 못하면 후속 증명에 필요한 타입 자체를 얻을 수 없다. 따라서 “검사 함수 호출을 잊은 객체”와 “검증을 통과한 객체”가 Lean 타입 수준에서 구분된다.

## 3. SafeDocument 검증

`AsciiDocTypst/SafeDocument.lean`은 JSON 경계와 현재 의미 모델을 담당한다.

### 3.1 스키마와 자원 한도

다음 입력을 거부한다.

- 지원하지 않는 version, block/inline type, enum, section role
- 알 수 없는 필드와 필수 필드 누락, 잘못된 필드 타입
- block 위치의 inline 또는 inline 위치의 block
- 허용되지 않은 ID, 내부 링크, citation key, asset path
- 오류 severity의 진단이 남은 문서
- 중복 ID와 해소되지 않은 내부 참조
- 입력 byte, JSON node/깊이, block/inline 수와 재귀 깊이 한도 초과
- paragraph의 prose와 inline에서 유도한 가시 텍스트가 모순되는 경우

성공하면 자식 block과 inline, 자산 참조, 표 cell/span을 보존하는 재귀 `TypedSafeNode`가 만들어진다. ID, 참조, citation, asset, diagram, flow, 계수 facts는 이 typed tree에서만 유도한다. 원본 JSON을 별도의 의미 공급원으로 다시 순회하지 않으므로 스키마 검사와 의미 해석이 서로 달라질 여지를 줄인다.

### 3.2 구조 관계

문서 내부 관계도 함께 검사한다.

- 목록과 설명 목록의 재귀 자식
- 코드 callout 번호와 설명의 대응
- table의 열 수, colspan, rowspan
- span을 모두 배치한 occupancy grid의 겹침, 빈 칸, 열 초과, 마지막 행을 넘는 rowspan
- block/inline 자식의 허용된 배치

### 3.3 버전 migration

v1–v4 wire model은 타입 인덱스로 구분한다. 각 버전은 현재 의미 모델로 명시적으로 migration하며 typed node, facts, ID, 참조, flow가 보존됨을 증명한다. 미래 version은 자동으로 현재 version처럼 취급하지 않고 거부한다.

## 4. 참조, 라벨과 번호 계획

`Labels.lean`과 `PublicationPlan.lean`은 출력기 공통의 출판 의미를 계산한다.

- anchor는 문자열 ID뿐 아니라 section, figure, table, listing 등 대상 종류를 보존한다.
- 검증된 내부 참조는 실제 anchor와 그 대상 종류에 연결된다.
- 사용자 ID 라벨과 index/endnote 같은 내부 생성 라벨은 생성자 수준에서 분리된다.
- 비 ASCII 또는 예약 prefix ID는 충돌 없는 고정폭 Unicode scalar 인코딩을 사용한다.
- figure, table, listing, equation, theorem, definition, example, proof, algorithm은 종류별 독립 counter를 가진다.
- 할당된 번호는 1부터 시작하는 양수이며 동일 종류의 등장 순서로 증가한다.
- 같은 `VerifiedDocument`에서 만든 canonical plan은 항상 동일하다.

## 5. 출판 흐름 증명

`Flow.lean`은 최상위 문서 사건을 `front → body → back` 단계로 해석한다.

대상 사건은 front matter, back matter, chapter, appendix, part, preface, other이다. 이 흐름에서 로마식/아라비아식 쪽번호, 일반/부록 장 번호, 장 시작 page break action을 유도한다.

주요 증명은 다음과 같다.

- 장 번호 매기기를 끄면 어떤 사건열 뒤에도 다시 켜지지 않는다.
- 번호 매기기를 끈 흐름에서는 heading-number action이 생성되지 않는다.
- front matter는 로마식 쪽번호를 사용하고 이를 떠나는 장은 아라비아식으로 복귀한다.
- appendix 뒤의 일반 chapter는 십진 heading 번호로 복귀한다.
- odd-page chapter break는 양면 인쇄, 새 페이지 장 시작, 선행 최상위 출력 조건이 모두 참이고 사건이 chapter 또는 appendix일 때만 생성될 수 있다.
- front matter를 떠나는 전환에서는 별도의 chapter break를 중복 생성하지 않는다.
- back phase에 도달한 상태는 이후 전환에서도 back phase를 유지한다.
- action을 동반한 실행과 상태만 계산한 실행의 최종 상태가 같다.

본문 뒤에 front matter가 다시 나오거나 back matter 뒤에 chapter/appendix/part/preface가 나오는 역행 순서는 검증에서 거부한다.

## 6. 전체 출판 요청 검증

`PublicationRequest.lean`과 Lean CLI의 `--publication` 모드는 별도 축약 스키마가 아니라 실제 `PdfPublicationRequest` JSON을 직접 읽는다.

### 6.1 출판 옵션

- page size: `B5`, `A4`, `A5`, `Letter`
- template: renderer가 허용하는 legacy 및 built-in family ID
- TOC depth: 1–6
- figure/table/example caption: 각각 1–80자
- heading numbering, chapter start, PDF-A boolean

숫자 타이포그래피 값과 accent color는 Rust writer가 실제 Typst 소스를 만들기 직전에 별도 범위와 형식으로 다시 검증한다.

### 6.2 인용과 bibliography

- bibliography key는 중복될 수 없다.
- 문서의 모든 citation key가 bibliography에 존재해야 한다.
- citation 번호는 첫 등장 순서로 결정되며 반복 인용은 같은 번호를 사용한다.

### 6.3 자산 폐쇄성

필요한 자산 집합은 다음 세 집합으로 Lean이 유도한다.

1. typed document tree의 이미지 자산
2. diagram code에서 TypeScript/Rust와 같은 FNV-1a 규칙으로 만든 Mermaid SVG 경로
3. 앞·뒤 표지의 비어 있지 않은 안전한 상대 경로

`assets[].path`는 이 필요 집합과 양방향으로 정확히 일치해야 한다. 누락, 중복, 사용하지 않는 추가 자산을 모두 거부한다. 표지는 최대 두 개이며 document-relative 경로 규칙을 따라야 한다.

## 7. TypeScript/Rust와의 실행 일치

Lean으로 외부 구현 전체를 재작성하지 않고 다음 경계 corpus로 실행 일치를 확인한다.

| Fixture/검사                  | 역할                                                                                      |
| ----------------------------- | ----------------------------------------------------------------------------------------- |
| `normalization-cases.json`    | 지원하는 parser AST subset에서 TypeScript 정규화 결과와 Lean 참조 정규화 결과를 비교한다. |
| `safe-document-contract.json` | version, block/inline variant, section role, flow event vocabulary를 세 구현에서 맞춘다.  |
| `label-encoding.json`         | Lean과 Rust 라벨 인코딩을 byte-for-byte로 비교한다.                                       |
| `publication-flow.json`       | 대표적인 전체 출판 흐름을 비교한다.                                                       |
| `publication-flow-cases.json` | front/back matter, appendix, part, preface와 반복 전환 사례를 비교한다.                   |
| 고정 seed 64개 흐름           | 생성된 사건열의 Lean CLI action과 TypeScript 참조 계산을 비교한다.                        |
| 실제 요청 통합 테스트         | `satisfies PdfPublicationRequest`인 TypeScript 값을 Lean CLI에 직접 전달한다.             |

Rust writer 계약 테스트도 같은 라벨, 흐름, 자산 경로와 번호 규칙을 검사한다.

## 8. 실행 방법

저장소 루트에서 권장하는 명령은 다음과 같다.

```bash
npm run test:lean
npm run verify:publication-core
```

- `test:lean`: 고정된 Lean toolchain으로 증명과 `#guard`를 검사하고 TypeScript↔Lean CLI 통합 테스트를 실행한다.
- `verify:publication-core`: 위 검사에 Rust Typst writer 계약 테스트를 추가한다.

Lean 프로젝트만 직접 실행할 수도 있다.

```bash
cd packages/asciidoc-typst/lean
lake build
lake env lean Tests.lean
lake exe safeDocumentVerify /path/to/safe-document.json
lake exe safeDocumentVerify --publication /path/to/pdf-publication-request.json
```

`.github/workflows/publication-verification.yml`은 관련 pull request와 `master`/`main` push에서 `npm run verify:publication-core`를 실행한다.

## 9. 보장하지 않는 범위

다음 항목은 Lean 증명의 범위 밖이다.

- Asciidoctor parser 자체가 AsciiDoc 표준과 완전히 일치한다는 증명
- 전체 Asciidoctor AST에 대한 정규화 증명; 현재는 지원 subset corpus로 실행 결과를 비교한다.
- Rust writer 전체와 escape 함수의 형식 의미론
- Typst parser, layout engine, PDF encoder의 정확성
- 실제 파일의 존재, symlink/경로 경계, Tauri 권한; Rust 런타임에서 재검증한다.
- Mermaid 렌더링의 시각적 정확성
- 폰트, 줄바꿈, pagination, PDF/A 산출물의 시각·표준 적합성

따라서 Lean 검증 통과는 “이 요청이 명시한 구조적·전역 출판 계약을 만족한다”는 뜻이지, 최종 PDF의 모든 픽셀이나 외부 라이브러리까지 증명했다는 뜻은 아니다. 실제 PDF 생성, 시각 회귀, `pdftotext`, veraPDF와 출시 환경 검증은 별도로 유지한다.

## 10. 변경 시 체크리스트

SafeDocument 또는 출판 의미를 변경할 때 다음 항목을 같은 변경에서 처리한다.

1. TypeScript union과 정규화 규칙을 갱신한다.
2. Rust wire mirror와 writer 동작을 갱신한다.
3. Lean recursive decoder, schema predicate와 typed facts 수집을 갱신한다.
4. 기존 version의 migration 보존 성질을 확인한다.
5. anchor 종류, 번호 counter 또는 flow 의미가 바뀌면 plan과 정리를 갱신한다.
6. 실제 `PdfPublicationRequest` 필드가 바뀌면 Lean CLI parser와 `VerifiedPublicationRequest`를 갱신한다.
7. 중립 contract와 관련 normalization/flow/label fixture를 갱신한다.
8. `npm run verify:publication-core`와 일반 lint/build/test를 실행한다.

검증 규칙을 추가할 때는 단순히 정상 예제를 통과시키는 테스트뿐 아니라, 해당 성질을 위반하는 입력을 거부하는 guard와 가능한 경우 모든 입력에 적용되는 정리를 함께 추가한다.
