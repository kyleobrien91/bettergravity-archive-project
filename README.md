# bettergravity-archive-project

Standalone BetterGravity plugin (`archive-project`) for archiving and unarchiving Google Antigravity projects without touching files on disk or modifying BetterGravity core.

## Repository Layout

- `archive-project/` — Standalone BetterGravity plugin (`plugin.json`, `index.js`, `styles/archive-project.css`, `README.md`)
- `types/bettergravity-plugin-api.d.ts` — Ambient TypeScript declarations for BetterGravity's Plugin API
- `tests/` — Node test runner unit and integration suites
- `scripts/validate-catalogue.mjs` — Pre-flight Community Catalogue manifest/LF/size check
- `scripts/install-local.ps1` — Windows local install / junction helper
- `docs/designs/archive-project-plugin.md` — Full architecture and implementation design

## Verification Commands

```bash
npm run typecheck
npm run lint
npm test
npm run validate:catalogue
```

## Local Installation (Windows)

```powershell
./scripts/install-local.ps1 -Force
```

> **Note:** Use a full copy (`-Force`) rather than a directory junction (`-Link`), as BetterGravity's plugin scanner may skip Windows junctions (`Dirent.isDirectory()` returns `false` for symlinks/junctions). If adding manually through BetterGravity Settings, select the `archive-project/` subfolder (which contains `plugin.json`), not the repository root.

Enable **Developer Mode** in BetterGravity Settings (`Ctrl+Shift+G`), reload BetterGravity, and verify against a test project.

## Community Catalogue Submission

1. Ensure `npm run typecheck`, `npm run lint`, `npm test`, and `npm run validate:catalogue` all exit `0`.
2. Copy `archive-project/` into `community/plugins/archive-project` in a fork of `YashjitPal/BetterGravity` and run `node scripts/community.mjs check`.
