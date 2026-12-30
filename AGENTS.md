# AGENTS.md — Arffornia_Provisioning

## Purpose
Two things in one repo:
1. **Config repository** `config/{server,proxy,launcher}/` — the Arffornia modpack. Servers and the
   launcher read it straight from `main` on GitHub. **`main` is live production for every player
   and server** (launcher: next start; servers: next pod start, daily).
2. **config-updater image** (`src/configUpdater.ts`) — init container that calls Nexus_Mods to sync one
   kind into `/data`.

## Repo map
- `config/<kind>/modList.json` — `mods.curseforge[] {displayName, projectId, fileId}`,
  `mods.modrinth[] {displayName, versionId}`, `mods["github-releases"][] {displayName, owner, repoName, tag, assetName}`.
- `config/shared/storage/` + `config/{server,launcher}/overlay/` — the sources of the server and launcher file trees. Edit these, never `config/{server,launcher}/storage/`. `make indexes` assembles `config/<kind>/storage/` (shared + overlay; a path in both fails) and indexes it. The assembled `storage/` stays committed because clients fetch every file by URL from `config/<kind>/storage/`; a test fails when it is stale. A file that exists on both sides goes in `shared/storage/`.
- `config/<profile>/profile.json` + `config/<profile>/overlay/{both,server,launcher}/` — a smaller pack cut out of the full one (`src/packProfile.ts`): mods by display name (`versions` gives a CurseForge mod another file than the full pack, with the reason; run `make locks` after changing it), files by path, exact text patches, extra files. `make indexes` writes `config/<profile>-{server,launcher}/` (mod list, lock, `storage/`, index); never edit those. Run it after any change to the full pack too: a test fails when a cut is stale. `make locks` refreshes the cuts as well. A server uses it with `KIND=<profile>-server`.
- `config/packs.json` — which launcher folder each launcher environment installs (`production`, `staging`, `slot`); the launcher reads it at every launch. It must name the pack the server of that environment runs (`KIND` in the infra repo): change both together. Launchers older than this file always install `config/launcher/`.
- `packs/<pack>.registry.json.gz` — the items and item tags of a booted server of the pack, read by `tests/packCheck.test.ts`: every recipe, loot table, kit and KubeJS recipe script must give and need items that exist. A problem already on `main` is listed with its reason in `packs/<pack>.known.json`. After adding or removing a mod, or an upgrade that may drop items, boot the pack with `/arffornia dump recipes` and run `npm run registry -- <full|profile> <server kind> <dump folder> <server folder> <server log>`; it refuses a mod recipe whose result tag is empty and a log that names a missing item, and prints how many recipes the dump could not describe. The test runs the recipe scripts, not the tag scripts: tags are the ones of that boot.
- `config/proxy/storage/` — raw proxy files, edited in place (no shared tree).
- `config/{launcher,server}/modList.lock.json` — generated `{schema, files{"curseforge:<project>:<file>"|"modrinth:<version>": {path, url, hashType, hash, size}}}`: the resolved download of every CurseForge and Modrinth entry, so clients make no API call at launch (spec 015 O1). GitHub releases are not locked (rolling tags). Run `make locks` in any PR that changes a `modList.json` (a test fails otherwise): `api.curse.tools` refuses GitHub runners, so the bot on `main` can only fill gaps when the optional `CURSEFORGE_API_KEY` secret (official API) is set. Only new entries hit the APIs; do not hand-edit.
- `config/<kind>/index.json` — generated `{generatedAt, files[{path, hash (sha1), override}]}`; do not hand-edit.
- `config/launcher/featuredShaders.json`, `config/server/dailyrewards.json` — read by other components.
- `src/configUpdater.ts` — entrypoint of the image (env: `KIND`, `BASE_URL`, `INSTALL_BASE_PATH`, `MODS_DIR_NAME`).
- `generateIndexes.ts` — assembles the server and launcher `storage/` then regenerates the three `index.json` (`make indexes`).
- `tests/` — Jest tests.
- `scripts/pack_references.py` — what a mod change takes away from the goals and the website content. It starts from the
  recipe dump committed in Arffornia/docs and reads the jars of the changed mods; its header lists what it cannot see.
  When docs takes a new dump, change `dump` and `dumped_at` there.
- `Dockerfile`, `.github/workflows/build_app.yml` — image build (tags `updater-*`).
- `.github/workflows/generateExtIndex.yml` — bot commit "🔃 Update indexes" on every push to `main`.

## Commands
```bash
npm ci
make check      # typecheck + tests + build (CI)
make test
make indexes    # after any storage/ change
make progression-check   # goals, quests, contracts, kits and crates a mod change breaks (DOCS=, WEBSITE= checkouts; CI job `progression`)
make docker
```

## Conventions
- **Never mix content (`config/**`) and tooling changes in one PR.** Content PR titles start with
  `content(<kind>):` and say explicitly that they change what players/servers get.
- Conventional Commits, one PR per issue, `Closes #n`.
- Secrets only as `${CFG_*}` placeholders (filled by the itzg image from Vault-backed Secrets).
  `${NM_*}` placeholders in **paths** are resolved by Nexus_Mods.

## Hard rules
- English for code, docs, commits, issues.
- Player-visible text is bilingual (en/fr): text fields of `config/<target>/*.json` are `{ "en": ..., "fr": ... }`
  objects; KubeJS scripts use `Text.translatable(key)` with keys in `kubejs/assets/<ns>/lang/{en_us,fr_fr}.json`
  (no `§` codes); KubeJS lives once in `config/shared/storage/kubejs`. Enforced by `tests/i18n-data.test.ts`.
- Nexus_Mods is the owner's library: improve it (in its repo), never replace it.
- Never commit secret values.
- Agents may merge their own PR after green CI and an `/arffornia:review` stamp (owner decision 2026-11-07, docs/decisions/log.md). Tags, releases and production changes are the owner's.
- Owner decisions: docs/decisions/log.md in Arffornia/docs.
- Infra (TheGostsniperfr/infra) is a separate repo: do not change it from here.

## Testing strategy
- Config consistency tests (schema, duplicates, index freshness) on every PR.
- Unit tests for `configUpdater` logic. A smoke run against a local HTTP fixture is a good next step.
- Pack boot test (config-updater + itzg server in Docker) is future work (audit §6).

## Gotchas (from the 2026-10 audit)
- Nexus_Mods ≤ 1.0.12 swallows per-mod failures and then deletes the affected jars; the updater exits 0.
- Default `BASE_URL` used the old repo name `Arffornia_Network` (works only via GitHub redirect).
- `build_app.yml` had `branches: [$default-branch]` (template placeholder): image built on tags only.
- CC: Tweaked is both in modList (Modrinth) and committed as a jar — needs a decision (#19).
- `override` in `index.json` is not read by Nexus_Mods; every file is overwritten on every boot, so
  server-side edits to synced configs do not survive a restart.
- The Arffornia mod and proxy plugin are pinned to GitHub `tag: latest`.

## Related repos
- Arffornia/Nexus_Mods — sync library (`@arffornia/nexus_mods`).
- Arffornia/Arffornia_Launcher_V.5.2 — reads `config/launcher/`.
- Arffornia/Arffornia_Mods, Arffornia/Arffornia_Proxy — release the jars referenced here.
- TheGostsniperfr/infra — Kubernetes manifests running the init container.
