# AGENTS.md

Instructions for coding agents working in this repo. The README is the full
reference for the output format and the patch rules; read the relevant
section before changing behaviour it describes.

## What this repo is

`src/sync.ts` snapshots Pokémon Showdown's Champions data tables from
[smogon/pokemon-showdown](https://github.com/smogon/pokemon-showdown) into
`data/`: one JSON file per entity, versioned by game patch, plus one
whitelist per VGC regulation. `data/` is generated output.

## Commands

```sh
pnpm install
pnpm test        # node:test unit tests, no network
pnpm typecheck   # tsc, no emit
pnpm sync        # regenerate data/ from upstream master (network; set GITHUB_TOKEN)
```

Node 22.18+ runs the TypeScript sources directly. There is no build step.

Run `pnpm test` and `pnpm typecheck` before you call a change done. Don't run
`pnpm sync` unless the task is to regenerate data: it hits the GitHub API and
rewrites `data/`.

## Layout

| Path | What it does |
|---|---|
| `src/sync.ts` | Entry point: fetching, and the hand-kept `PINNED`, `HISTORY_START` and `PATCH_OVERRIDES` |
| `src/sources.ts` | `TABLES` and the list of upstream files the sync may read |
| `src/snapshot.ts` | Pure transforms for one commit: mod overlays, text, legality, banlists |
| `src/patches.ts` | The rules that find game patches in upstream history |
| `src/history.ts` | Patch reconstruction, version ranges, pruning |
| `src/handlers.ts` | Reads handler declarations from upstream `sim/` with the TypeScript parser |
| `src/report.ts` | The `--report` for CI: changed files, and the upstream patches and fixes behind them |
| `src/pages.ts` | Reads every page of a GitHub listing |
| `src/retry.ts` | Repeats downloads that fail for a passing reason |
| `src/output.ts` | Entity file format, filename checks, swapping the tree into `data/` |
| `test/*.test.ts` | One test file per `src/` module except `sync.ts` |
| `data/` | Generated. Never edit by hand |

## Rules

- **Never hand-edit `data/`.** If the output is wrong, fix the transform in
  `src/` and regenerate with `pnpm sync`.
- **Keep code and data in separate commits.** A data regeneration commit
  contains only `data/` and says which upstream commit it was synced at, so
  patch changes stay reviewable as data diffs. When a code change alters the
  output, put both commits in the same PR: CI reruns the sync at
  `manifest.json`'s `commit` and fails if `data/` differs. Review such a PR
  commit by commit; the squash merge combines them on `main`.
- **Read everything from upstream.** The only hand-kept inputs are `PINNED`,
  `HISTORY_START` and `PATCH_OVERRIDES` in `src/sync.ts`, and `KIND_TYPES` in
  `src/handlers.ts`. Don't add hard-coded lists of moves, species,
  handlers or the like; derive them from upstream sources or declarations.
- **Fetch from GitHub at a SHA**, never from the `pokemon-showdown` npm
  package, which lags master by months.
- **Throw rather than guess.** When the sync meets something it doesn't
  understand (an unknown handler, an unresolvable ban, a dangling reference),
  it throws. Keep it that way; warnings are only for the checks the README
  lists as non-fatal.
- **Patches are found by fixed rules** (`src/patches.ts`), so the sync can run
  unattended. Don't loosen the rules or add to `PATCH_OVERRIDES` unless asked:
  either one rewrites past versions in `data/`.
- **Update the README** in the same change when you change output format,
  patch handling, legality or pruning.

## Code style

- TypeScript with `strict`, `noUncheckedIndexedAccess`,
  `exactOptionalPropertyTypes` and `erasableSyntaxOnly`: no enums,
  namespaces or parameter properties.
- ES modules; import local files with the `.ts` extension.
- Single quotes, 2-space indent, semicolons. Match the surrounding code.
- Keep the `src/` modules other than `sync.ts` and `output.ts` free of I/O so
  they stay unit-testable. Tests use `node:test` and `node:assert/strict`.
- Each module starts with a short comment saying what it covers. Exported
  functions get a one-line doc comment.

## Commits and PRs

### Branches

Never commit to `main`. Work on a branch named
`<github-username>/<short-kebab-case>` (e.g. `kguinto/rust-package`; get the
username with `gh api user -q .login`), with the second part inferred from the
change if none is given. One topic per branch: don't add unrelated changes
to an open PR.

### Commits

- Add files by name rather than `git add -A`, and never stage secrets
  (`.env`, credentials, tokens).
- Subject: imperative, under 70 characters, naming the change rather than
  the files ("Group battle-handler data under `handlers`, checked per kind").
- Body, wrapped at 72 columns: why the change was needed, what it does, and
  its effect on `data/` (e.g. "Data regenerated at the same upstream commit
  (24c80ee): entity files change only by the grouping."). Short code or JSON
  snippets are welcome when they show the new shape.
- Pass multi-line messages through a heredoc so formatting survives.
- If an agent co-wrote the commit, end with a trailer naming it, e.g.
  `Co-authored-by: Claude Opus 5.5 <noreply@anthropic.com>`.

PRs are squash-merged, so the PR title becomes the commit subject (with
` (#N)` appended) and should read as one.

### Pull requests

Push with `git push -u origin <branch>`, then open with `gh pr create`, body
via heredoc. Finish by giving the PR URL.

**Summary.** `## Summary` with one bullet per distinct change. Lead each with
the part it touches, in bold or with paths in parentheses
(`**Patch history (src/history.ts)**: …`), and be concrete: name the fields,
handlers or entities involved and show a small example of new output. Call
out README sections added or changed, and anything that makes the sync throw
that didn't before.

**Test plan.** `## Test plan` as a checklist of what was actually run, with
results, not intentions:

- `pnpm test` with the pass count, naming any new test file
  (`- [x] pnpm test (107 pass), including new test/handlers.test.ts`)
- `pnpm typecheck`
- For changes that affect output: `pnpm sync <sha>` at the synced commit
  (from `data/manifest.json`), the resulting diff explained, and two runs
  producing identical `data/`
- Spot-checks of specific entity files, by path

Leave an item unchecked, with a note, if it couldn't be run.

**Data PRs.** A regeneration with no code change gets its own PR, titled
"Add synced data at pokemon-showdown@<short-sha>" or similar. The body says
which upstream commit it was synced at, that the data is
generated, not hand-edited, and gives per-table file counts and the patch
list. A regeneration caused by a code change goes in that change's PR, as its
own commit.

The Sync workflow opens these by itself from `sync/upstream`. Don't push to that
branch: the next run overwrites it.

**Footer.** If an agent helped, end with a line saying so and what it did,
e.g. `🤖 Co-written with [Claude Code](https://claude.com/claude-code):
handler extraction, tests, README, and PR description`.
