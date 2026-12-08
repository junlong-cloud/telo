# Contributing to Telo

Thanks for your interest in contributing to **Telo**!

## Development Setup

Requirements:
- **Node.js >= 22** (uses built-in `node:sqlite`)
- **npm >= 10**
- Optional: **Python >= 3.10** (for higher-education curriculum validation scripts)

```bash
git clone https://github.com/junlong-cloud/telo.git
cd telo
npm install

# Run Web dev servers (Frontend Vite :5173 + Backend API :3100)
npm run dev
```

## Workspace Structure

- `packages/shared` — Shared TypeScript DTOs, avatar specs, and SSE protocol types.
- `apps/server` — Express + SQLite multi-tenant API, Pi agent runtime, hybrid vector KB, MCP connectors, script sandbox, and scheduled tasks.
- `apps/web` — React + Vite workbench UI (`Messages`, `Sessions`, `Members`, `Files`, `Knowledge Base`, `Scheduled Tasks`).
- `apps/desktop` — Thin Electron desktop shell with local folder mount, native Office open, local shell guard, and in-app auto-updater.
- `assets/skills` & `assets/roles` — Built-in SOP skills and domain role packs.

## Verification Before Opening a PR

Please run the following checks and confirm they pass:

```bash
npm run build
npm run typecheck
npm test
npm run eval
```

## Guidelines

- Keep changes focused and backwards-compatible with existing SQLite databases.
- Never commit API keys, `.env` files, personal databases (`data/`), or hardcoded local machine paths.
- For new built-in skills or bots, include clear `SKILL.md` instructions and add unit/integration test coverage under `apps/server/src/`.
- By submitting a pull request, you agree that your contributions will be licensed under the [Apache License 2.0](./LICENSE).
