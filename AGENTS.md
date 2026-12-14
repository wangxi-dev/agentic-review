# agentic-review

## Verification workflow

- Frontend changes: run `npm run build` and `npm test` (plus targeted `npx playwright test ...` for UI behavior).
- Rust backend changes: run `npm run test:rust`.
- Do not run `npm run package` or `tauri build` during normal iteration unless explicitly asked to rebuild or package the desktop executable.
- When rebuilding the local `PATH` binary (`src-tauri/target/release/agentic-review.exe`), use `npx tauri build --no-bundle` so `tauri/custom-protocol` embeds `dist/` without building NSIS installers, and copy it to `~/.pi/agent/bin/agentic-review-preview.exe` if that file exists (used by Pi's `/launch-agentic-review` extension).
- Do not proactively launch `agentic-review.exe`; leave invocation to the user.
