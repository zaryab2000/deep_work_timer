# Deep Cycle

Chrome MV3 extension in `deep-cycle/`. No build step, no runtime dependencies.

## Every update
1. Make the change. Bump `version` in `deep-cycle/manifest.json` and add a `CHANGELOG.md` entry.
2. `npm test` must pass. Add a test for what changed.
3. Security check: scan for secrets (`pip install detect-secrets && detect-secrets scan --all-files deep-cycle`),
   and review any change to `permissions`, `host_permissions` or the CSP.
4. Commit and push to `main`.
5. `npm run package` and give the owner `dist/deep-cycle.zip`.

## Rules
- This repo is public. Never commit tokens, Notion database IDs or links, CSV exports or browser profiles.
- Stored data must survive an update: give new settings and state keys a default in `lib/core.js`,
  and never rename existing keys without a migration.
- Keep the folder name `deep-cycle`; users unzip over it to update.
- Page text goes in with `textContent`, never `innerHTML`.
