# AsciiDoc Studio 설계 지침

이 문서는 `desktop-app/`의 설계·리팩터링·리뷰 기준이다. 목표는 **AsciiDoc 기반의 로컬 우선 Obsidian형 보관함**과, 그 위에 선택적으로 작동하는 **전문 책 출판 도구**를 안전하게 함께 제공하는 것이다.

macOS 판매·배포의 별도 기준은 [MACOS_RELEASE_GUIDE.md](./MACOS_RELEASE_GUIDE.md)를 따른다.

## 1. 제품 경계

- Vault는 사용자의 일반 노트, 위키링크, 백링크, 검색, 파일 탐색을 위한 파일 기반 공간이다.
- Book Project는 Vault를 다른 형태로 바꾸지 않는 선택적 출판 레이어다. 출판 메타데이터는 `.asciidoc-studio/book.json`에 보관하며 원본 `.adoc` 파일을 변경하지 않는다.
- 출판 기능은 Vault의 파일 구조와 AsciiDoc의 `include::` 방식을 존중한다. 전용 데이터베이스나 클라우드 계정에 원고를 가두지 않는다.
- 새 기능은 “노트 작성”, “원고 출판”, “공통 인프라” 중 하나의 책임을 가져야 한다. 둘 이상의 영역을 동시에 바꾸는 기능은 명시적 어댑터를 둔다.

## 2. 계층과 의존성

의존성은 바깥쪽(UI·Tauri)에서 안쪽(도메인 규칙)으로만 향한다.

```text
React components
        ↓
hooks (UI 상태 · 사용자 흐름)
        ↓
services (도메인 규칙 · 순수 변환)
        ↓
adapters (Tauri fs/dialog · Worker · DOM)
```

- `components/`는 표시와 사용자 이벤트 연결만 담당한다. 파일 접근, 출판 규칙, 경로 검증을 직접 구현하지 않는다.
- `hooks/`는 React 상태와 비동기 사용자 흐름의 경계다. 도메인 규칙은 `services/`로 위임한다.
- `services/`는 가능한 한 순수 함수로 만든다. I/O가 필요하면 작은 어댑터 함수 하나에만 모으고, 의존성 주입이 가능한 형태를 우선한다.
- Tauri API, DOM, Web Worker는 외부 시스템이다. 서비스 전체에 전파하지 말고 가장 얇은 경계에서 호출한다.
- Rust 명령은 프런트엔드에서 안전하게 표현할 수 없는 네이티브 책임에만 사용한다. 입력·출력 타입과 권한을 좁히고, 임의 경로·셸 명령을 받지 않는다.

## 3. 객체지향 경계, 함수형 내부

상위 수준에서는 각 모듈이 명확한 책임과 계약을 가진 객체처럼 동작하고, 세부 구현은 작은 함수의 조합으로 만든다.

- 응집된 상태와 수명주기가 있으면 hook 또는 서비스 모듈로 캡슐화한다. 예: `useDocument`, `useVault`, `useBookProject`.
- 데이터 변환·검증·파싱은 입력과 출력이 명확한 순수 함수로 만든다. 예: `parseBookProject`, `runPreflight`, `resolveWithinRoot`.
- 전역 가변 상태, 암묵적 싱글턴, 여러 화면이 직접 수정하는 상태를 만들지 않는다.
- 상태 전이는 reducer, 명시적 콜백, 반환값으로 드러낸다. 실패는 `null`, `Result` 성격의 반환값, 또는 사용자에게 처리되는 예외 중 하나로 일관되게 표현한다.

## 4. SRP와 복잡도

함수와 모듈은 하나의 이유로만 변경되어야 한다.

- 함수 이름은 동사를 포함하고 한 가지 결과만 만든다. `load`, `parse`, `validate`, `build`, `save`, `render` 같은 책임을 섞지 않는다.
- 정책 판단과 부수 효과를 분리한다. 예를 들어 `runPreflight`는 검사만 하고, UI는 결과를 표시하며, export 함수만 파일을 쓴다.
- 분기 많은 코드는 이름 있는 작은 predicate/변환 함수로 분해한다. `if` 중첩으로 예외를 누적하지 않는다.
- 순환 복잡도는 **10 이하**, 중첩 깊이는 **3 이하**를 유지한다. 이 기준은 ESLint가 강제한다.
- 한 함수가 “그리고/또는”으로 설명되기 시작하면 분리한다. 단, 지나친 추상화로 흐름을 숨기지 않는다.

## 5. 상태와 파일

- 열린 문서의 내용·경로·dirty 상태는 `useDocument`가 단일 진실 공급원이다.
- Vault 선택은 사용자 행동으로만 바뀐다. 외부 파일 변경은 앱 포커스 복귀·명시적 새로고침·앱 쓰기 후에 반영한다. 미저장 편집 내용은 자동으로 교체하지 않는다.
- 원고 저장은 열었을 때의 내용과 디스크 내용을 비교하고, 충돌 시 중단한다. 저장은 같은 디렉터리의 임시 파일을 동기화한 뒤 교체하며, 이미 존재하는 파일에 대한 새 문서 생성은 거부한다.
- Explorer 삭제는 `.asciidoc-trash/`로 이동하며 복구 가능해야 한다. 이동·참조 수정에는 복구 기록을 먼저 작성한다.
- Book Project는 Vault가 열려 있을 때만 영속화한다. Vault가 없는 단일 문서 작업에서는 문서 메타데이터를 임시 기본값으로 사용할 수 있지만 숨은 설정을 저장하지 않는다.
- 자동 복구 데이터와 검색 인덱스는 원고와 구분한다. 원고를 재생성하거나 손상시킬 수 있는 캐시를 원본 폴더에 쓰지 않는다.
- 버전 이력은 사용자가 복원할 수 있는 데이터로 취급한다. 선택한 Vault의 `.asciidoc-studio/history`에만 보관하고, 저장 전 원본을 남기며, 복원은 즉시 덮어쓰지 않고 편집기의 unsaved 변경으로 연다.
- 파일명, 상대 경로, 리네임·삭제 대상은 항상 검증된 경로 유틸리티를 통과한다.

## 6. 보안과 최소 권한

AsciiDoc 문서와 보관함은 신뢰할 수 없는 입력으로 취급한다.

- Tauri capability는 필요한 명령만 허용한다. 파일·폴더 선택 다이얼로그가 부여하는 런타임 스코프 밖의 광범위한 경로 권한을 추가하지 않는다.
- `include::`, 이미지, 표지, EPUB 자산은 문서 또는 Vault의 허용 루트 밖으로 벗어나면 거부한다.
- HTML은 DOMPurify로 살균하고 CSP를 유지한다. `file:` URL, 인라인 스크립트, 임의 외부 자원은 기본적으로 허용하지 않는다.
- AsciiDoc 파서의 AST는 곧바로 출판 출력에 쓰지 않는다. `SafeDocument`의 명시적 allow-list(섹션·문단·설명 목록·목록(체크리스트 포함)·코드·Mermaid·수식·이미지(블록+인라인)·위/아래 첨자·강조 표시·표 등)로 정규화하고, Safe HTML과 EPUB 출력기는 이 모델만 입력으로 받는다(HTML은 `safeHtmlRenderer.ts`, EPUB은 `epubExporter.ts`가 `renderSafeBlocksToHtml`로 챕터별로 렌더링). HTML·DOM·파일 핸들·실행 가능한 확장은 그 모델에 넣지 않는다.
- `SafeDocument` 정규화는 순수 함수여야 한다. 지원하지 않는 블록·raw passthrough·안전하지 않은 자산 경로는 원문을 통과시키지 않고 위치가 있는 진단으로 남긴다 — 이 정책은 문단뿐 아니라 목록 항목·인용·admonition·설명 목록에도 동일하게 적용한다. 출판 전에는 error 진단을 반드시 해결한다.
- SafeDocument variant·필드·enum·role·version이나 출판 번호 흐름을 변경할 때는 TypeScript와 Rust뿐 아니라 `packages/asciidoc-typst/lean`의 recursive typed decoder, migration, publication-request 증명, 공유 fixture, `safe-document-contract.json`과 `publication-request-contract.json`을 같은 변경에서 갱신한다. 의미 facts는 검증된 typed tree에서만 유도해 원본 JSON을 두 번째 진실 공급원으로 두지 않는다. bibliography, asset manifest, page/template ID와 목차·캡션 옵션도 문서와 따로 검증하지 않고 실제 `PdfPublicationRequest`를 받는 `VerifiedPublicationRequest` 경계에서 폐쇄성을 확인한다. Lean 모델이 Asciidoctor나 Rust/Typst 전체를 증명한다고 과장하지 않고, 공유 normalization/flow corpus가 구현의 실행 일치를 담당하는 경계를 유지한다.
- 이미지·자산 경로는 `SafeAssetRef`(`document-relative` | `remote`)로만 표현한다. `unsafe`에 해당하는 값은 애초에 만들지 않고 `null`을 반환해 호출자가 진단으로 남기게 한다 — 타입에 안전하지 않은 상태를 표현할 수 없게 한다. 렌더러는 타입을 신뢰하지 않고 `isSafeAssetRef()`로 다시 검증한다(수동 구성·Worker 메시지·향후 캐시에는 런타임 타입 보장이 없다).
- 저장 HTML과 EPUB은 오프라인 동작을 기본값으로 한다. 원격 자원이 필요하면 사용자에게 보이고 Preflight에서 경고한다.
- 민감한 데이터, API 키, Apple 인증서·Team ID·프로비저닝 프로필을 소스나 프로젝트 파일에 넣지 않는다.

## 7. 출판 품질

- 출판 메타데이터와 원고 메타데이터의 우선순위를 명확히 유지한다. Book Project의 명시 값이 EPUB의 store 메타데이터를 결정하고, 없는 값만 원고에서 보완한다.
- EPUB은 유효한 XHTML, manifest, spine, navigation document와 지역 번들 자산을 생성해야 한다.
- Publish Preflight는 최소한 저장 여부, 렌더 실패, 제목, 이미지 대체 텍스트, 원격 자원, 식별자·설명 누락을 보고한다.
- 오류는 출판을 막고, 경고·안내는 사용자가 판단할 수 있게 표시한다. 오류를 묵살하는 자동 수정은 하지 않는다.
- PDF 같은 플랫폼 의존 출력은 외부 브라우저 실행에 의존하지 않는다. 추가할 때는 macOS 샌드박스에서 동작하는 네이티브 구현과 회귀 테스트를 함께 제공한다 — PDF는 Rust에 내장한 Typst 컴파일러(`typst_compiler.rs`)로 구현했고, 시각 회귀 테스트는 `typst-render`로 대표 문서를 PNG로 래스터화해 기준 이미지와 비교한다(`visual_regression.rs`).
- WebView는 신뢰할 수 없는 입력원으로 취급한다. PDF 파이프라인은 `SafeDocument`(검증된 데이터 모델)를 변형 없이 그대로 Rust에 전달하고, Typst 소스 생성과 이스케이프는 전부 Rust(`typst_writer.rs`)가 담당한다 — WebView가 완성된 Typst 소스 문자열을 직접 만들어 보내지 않는다. Typst는 실행 가능한 조판 언어이므로, `invoke`를 호출할 수 있는 WebView가 그 소스를 직접 구성하면 `SafeDocument`가 지켜온 "출력기만 신뢰 경계를 넘는다"는 계약이 깨진다.

## 8. UI와 접근성

- UI는 shadcn/ui의 의미론적 토큰과 컴포넌트 패턴을 따른다. 기존 색상 토큰·라이트/다크 모드를 우회하는 임의 색상을 최소화한다.
- 아이콘만 있는 조작에는 이름과 툴팁을 제공한다. 버튼·입력·대화상자는 키보드와 스크린 리더로 조작 가능해야 한다.
- 출판 오류는 색상만으로 표현하지 않는다. 텍스트, 아이콘, 심각도와 해결 방법을 함께 표시한다.
- 긴 작업은 UI를 차단하지 않고, 실패는 콘솔 로그만 남기지 말고 사용자에게 문맥 있는 메시지로 보인다.

## 9. 테스트와 검증

- 순수 서비스는 단위 테스트를 먼저 추가한다. 정상 경로뿐 아니라 경로 탈출, 빈 입력, 잘못된 JSON, 취소, 실패를 포함한다.
- UI는 서비스의 정책을 재구현하지 않는다. UI 테스트가 복잡해지면 대개 서비스 경계가 잘못된 것이다.
- 보안 수정에는 재발 방지 테스트를 필수로 추가한다.
- 출판 상태 전이처럼 입력 조합이 많은 순수 규칙은 대표 fixture만 두지 않고 고정 seed의 결정적 property 테스트를 추가한다. 실패 시 동일 seed와 이벤트 열로 재현 가능해야 한다.
- 변경 전후에 다음을 통과해야 한다.

```bash
cd desktop-app
npm run lint
npm test -- --run
npm run verify:publication-core
npm run build

cd src-tauri
cargo fmt --check
cargo test
cargo clippy --all-targets -- -D warnings
```

## 10. 변경 체크리스트

새 기능 또는 리팩터링을 끝내기 전 확인한다.

1. 이 기능은 Vault, Book Project, 공통 인프라 중 어디에 속하는가?
2. UI·상태·도메인 규칙·I/O가 적절히 분리되었는가?
3. 함수가 하나의 책임만 가지며 복잡도 규칙을 통과하는가?
4. 경로, HTML, 외부 자원, 권한 경계가 보존되었는가?
5. 실패·취소·빈 상태가 사용자에게 안전하게 처리되는가?
6. 테스트와 lint/build/Rust 검증을 실행했는가?
7. README 또는 기술 문서의 제품 설명이 실제 동작과 일치하는가?
