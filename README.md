# agentic-review

A standalone Windows desktop app (Tauri) for reviewing local Git repositories and files—diffs, source code, Markdown (with Mermaid), sandboxed HTML, JSON, and images—and sending review comments to a coding agent or copying them as Markdown. Comments stay in memory; nothing is written to disk.

## Launch

```powershell
agentic-review                         # review current working directory
agentic-review "C:\work\my-repo"       # review a specific Git repository
agentic-review "docs/design.md"        # open a single file
```

You can also pick a folder or file from the top bar. Linked Git worktrees are supported. Runtime requirements on Windows 10/11: **Git on `PATH`** and **Microsoft Edge WebView2 Runtime**.

## Review modes & views

- **Git diff** — combined staged, unstaged, and untracked changes against `HEAD`. Supports **Unified** and **Split** layouts (Pierre diff renderer with word-level highlights; falls back to plain unified diff above 250k chars or 4,000 lines).
- **Git commit** — compare any commit (dropdown of recent 200 commits, or any hash/branch/tag) against its first parent.
- **Full folder** — lazy folder tree with optional ignored-folder reveal, filename glob search (`*.json`, `src/app?.ts`), and full-text content search.
- **Raw / Source** — syntax-highlighted source with line numbers, code folding, `Ctrl+F` in-file find, and a display-only **Prettify JSON** toggle for JSON files.
- **Preview** — sanitized Markdown (including GitHub ```` ```mermaid ```` and Azure DevOps `::: mermaid :::` diagrams), sandboxed HTML (scripts/forms/external loads blocked), and **PNG / JPEG / WebP** image preview & side-by-side diff (up to 20 MiB per version).
- **Appearance** — defaults to high-contrast **Light** theme (switchable to Dark or System) and adjustable text size (Standard / Large / Extra large), with resizable and collapsible side panels.

## Comments & agent RPC

All comments live in memory for the current session.

- Click a line number (Shift-click for a range) in Diff or Raw view, click a block in Markdown Preview, select text in HTML Preview, or use file-level comments for images/binaries.
- **Copy all comments** copies the full review as Markdown to the clipboard.
- **Feedback to agent** sends all comments in one request when launched with `--feedback-stdio`.

### Stdio RPC protocol

Launch the app with private stdin/stdout pipes:

```powershell
agentic-review <path> --feedback-stdio
```

On each click of **Feedback to agent**, the app writes one UTF-8 JSON line to stdout:

```json
{"type":"review.feedback.v1","markdown":"# Review comments\n..."}
```

The host agent replies on stdin within 10 seconds with `ok\n` (accepted) or `error\n` (rejected).

For Pi, copy `integrations/pi/launch-agentic-review.ts` into `~/.pi/agent/extensions/`, run `/reload`, and invoke `/launch-agentic-review [path]`.

### Shortcuts

| Shortcut | Action |
| --- | --- |
| `Ctrl+O` | Open folder |
| `Ctrl+F` | Find in current file |
| `Ctrl+Enter` | Add or save comment |

## Downloads & CI

GitHub Actions (`.github/workflows/windows-build.yml`) runs on `windows-2022` with Node.js 24 and Rust stable:

- **Pull requests**: runs script/integration tests, `npm run build`, frontend unit tests, `cargo fmt`, `cargo test`, `cargo clippy -D warnings`, Playwright Edge UI tests, and verifies `tauri build --no-bundle`.
- **Push to `main` / manual dispatch**: runs the full suite and uploads a 30-day Windows x64 artifact (`agentic-review.exe`, `agentic-review_<version>_x64-setup.exe`, `README.txt`, `SHA256SUMS.txt`).
- **Tags (`v*`) or manual dispatch with `release_tag`**: publishes the staged files to a GitHub Release.

CI rewrites only the TPS tarball prefix in the runner's copy of `package-lock.json` via `scripts/use-public-npm.mjs` and installs from public npm while keeping versions and integrity hashes locked.

## Local development (Windows)

Prerequisites: Node.js 24, Rust stable (MSVC), Visual Studio C++ Build Tools + Windows SDK, Git, and Microsoft Edge / WebView2.

```powershell
npm ci                   # local checkouts use .npmrc (TPS); refresh auth with vsts-npm-auth -config .npmrc -F
npm run desktop          # Tauri dev window with Vite HMR
npm run build            # type-check + build dist/
npm run rebuild          # build release EXE (--no-bundle) and refresh local Pi preview binary
npm run package          # build release EXE + NSIS installer
npm run clean            # remove intermediate build outputs while preserving release EXE
```

### Tests

```powershell
npm test                                       # Vitest frontend unit tests
npm run test:ci                                # CI lockfile & clean script tests
node --test integrations/pi/feedback.test.mjs  # Pi RPC adapter tests
npm run test:rust                              # Rust Git, security, and review tests (run npm run build first)
npm run test:ui                                # Playwright Edge UI tests
npm run test:native                            # Windows WebView2 smoke test against built release EXE
```

## Layout

```text
.github/workflows/windows-build.yml  Windows x64 CI and release workflow
integrations/pi/                     Pi extension and RPC tests
scripts/                             Rebuild, clean, public-npm CI helper, artifact staging
src/                                 TypeScript UI, Pierre diff, Mermaid, folding, find
src-tauri/                           Tauri Rust backend (read-only Git, safe file reads, stdio RPC)
tests/                               Playwright UI tests and native WebView2 smoke test
examples/                            Sample files for trying renderers
```
