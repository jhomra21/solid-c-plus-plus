# anti-slop provenance

- **Source:** the local `install-anti-slop` Droid skill bundle, `~/.factory/skills/install-anti-slop/assets/anti-slop/` (skill `SKILL.md` last modified 2026-10-20). The bundle is not a git checkout, so the original upstream repository and commit are **unknown**.
- **Recoverable snapshot:** all 38 files were copied unchanged on 2026-12-11 by the skill's `scripts/install.mjs`. SHA-256 of the sorted file manifest (`<file sha256>  <relative path>` lines joined by `\n`): `d09082931d8d4be9d97af443955ee1ffb1876ae6e8ce696133eec7849d873e87`. A later update can recompute this over the bundle to tell whether it changed.
- **Installed paths:** `tools/oxlint/anti-slop/index.ts` (generic plugin, registered in `.oxlintrc.json`) and `tools/oxlint/anti-slop/effect/index.ts` (Effect plugin, copied but not registered because the repo has no `effect` dependency).
- **Vendored code:** `vendor/eslint-stylistic/` keeps its own `LICENSE` and `UPSTREAM.md`.
- **Dependencies:** `oxlint` 1.97.0 and `@oxlint/plugins` 1.97.0, pinned exactly; upgrade them together.
- **Intentional deviations:** none in the plugin files. Repo configuration adds `eslint/complexity` (`max` 10, `variant` "modified") and ignores `.factory/**` alongside the skill's agent-directory ignores.
