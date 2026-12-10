# Dependency advisories — what is fixed, what is left, and why

Last reviewed: 2026-12-10. Scope: the four npm trees in this repository.

| tree | lockfile | `npm audit` | state |
| --- | --- | --- | --- |
| `/` (app) | yes | 18 → **6** | high and critical cleared |
| `/server` | yes | 8 → **0** | cleared |
| `/website` (Astro) | yes | 13 → **0** | cleared |
| `/zapier` | **no** | cannot run | see *Zapier* below |

## The two gates

- **`audit-production`** — `npm audit --omit=dev --audit-level=high`. **Fails CI.**
  Only shipped dependencies, only high and critical. This is the gate that
  should never be allowed to go red and stay red.
- **`audit-weekly`** — `npm audit` on all three trees that have a lockfile,
  every Monday at 05:00 UTC plus on demand. **Reports, never fails.** The table
  is published to the job summary with the advisory title, the vulnerable range
  and whether npm offers a fix.

The split exists because a blocking gate that is permanently red is a gate
everybody learns to ignore. Everything below is why the full tree is not clean,
and each item is a decision rather than an unknown.

## What `npm audit fix` fixed (non-breaking)

Root tree, 23 lockfile entries, `package.json` untouched:

| package | before | after | why it mattered |
| --- | --- | --- | --- |
| `react-router` | 8.3.0 | **8.5.4** | six high advisories: open redirect via tab, ReDoS in `matchPath`, prototype pollution in the vendored turbo-stream deserializer, XSS in `redirect()`, cross-scheme CSRF, SSR route-manifest DoS |
| `dompurify` | 3.4.17 | **3.5.1** | two high: `SAFE_FOR_TEMPLATES` bypass by nested `<form>` and by orphaned end tags |
| `cross-spawn` | 7.0.6 | **7.1.2** | critical: ReDoS |
| `terser` | 5.48.0 | **5.51.4** | moderate: source-map `sourcesContent` leaked input source |
| `typescript-eslint` (+ 10 `@typescript-eslint/*`) | 8.72.1 | **8.75.0** | moderate: `minimatch` chain |
| `eslint` | 10.14.0 | **10.16.0** | moderate: `minimatch` chain |
| `@eslint/config-array` | 0.23.5 | **0.23.7** | moderate: `minimatch` |
| `ignore` | 7.0.14 | **7.0.17** | moderate: `minimatch` |
| `minimatch` (3 new placements) | — | **11.0.12** | re-placed at 11.0.12 by the `@typescript-eslint`/`eslint` bumps |

`react-router` is a **runtime** dependency of the whole SPA, so that one is the
fix that mattered. `dompurify` is **not called by this application at all** — see
*DOMPurify* below — but it ships, so it is upgraded rather than argued about.

`vite-plugin-pwa` and `workbox-*` were **not** moved: they are declared at their
newest published versions (`vite-plugin-pwa@1.3.0`, `workbox-build@7.4.1`, the
latter being `workbox-build@latest`). There is nothing to upgrade them to.

## What is left, and the upgrade each needs

Six moderate advisories, all in the build toolchain, none shipped to a browser:

| package | vulnerable | advisory | upgrade that clears it |
| --- | --- | --- | --- |
| `@sentry/vite-plugin` | 5.4.0 – 11.10.0 | inherits `glob` | **`@sentry/vite-plugin@11.25.0`** — clears it at once (it pins `@sentry/bundler-plugins@11.25.0`, which pins `glob@^14.0.6`) |
| `@sentry/bundler-plugins` | ≤ 11.10.0 | inherits `glob` | comes with the above |
| `glob` | ≤ 14.0.5 | three: `AbortSignal` cancellation bypass, `ignore` without `braceExpandMax`, absolute `ignore` bypassed when `cwd` contains braces | `glob@15.0.3` (or `14.0.6`, if the range allows) |
| `workbox-build` | ≥ 7.4.0 | inherits `glob` (`glob@^11.0.1`) | **no upgrade exists** — `7.4.1` is the newest published; the fix has to come from Workbox or from an `overrides` pin |
| `vite-plugin-pwa` | ≥ 1.2.0 | inherits `workbox-build` | **no upgrade exists** — `2.0.0` still depends on `workbox-build@^7.4.1`, so 2.0.0 clears nothing |
| `minimatch` | 7.0.0 – 11.0.7 | DoS via globparts amplification, `escape()` mismatch | the remaining copies are inside `workbox-build`'s `glob@11.1.0`; cleared by the same workbox fix |

**Two dependencies are interlocked and neither can be fixed today.** `glob` and
`minimatch` under `workbox-build` are pinned by Workbox, and `vite-plugin-pwa`
cannot move off Workbox. The three `glob` advisories and the two `minimatch`
ones are DoS-on-build-tool inputs, which means an attacker would need to control
the globs this repository passes to its own build. That is the reason this is a
backlog row rather than a blocker — not the usual "it's only a dev dependency".

### The `npm audit fix --force` trap

`npm audit` suggests `vite-plugin-pwa@1.1.0` as the fix. That is a **downgrade**
from 1.3.0, and it is also the one thing this repository must not do:
`1.1.0` and `1.3.0` do not differ in what they pull from Workbox, so the
downgrade trades a real plugin release for no advisory relief at all. Do not
take it. If Workbox ships a `glob` bump, take that instead, and pair it with an
`overrides` entry only if Workbox is slow.

## Zapier

`zapier/` has no lockfile, so `npm audit` refuses to run (`ENOLOCK`). It is a
single-file integration with one dependency declared. Adding a lockfile changes
nothing about supply-chain risk that already exists; the fix, when it is worth
doing, is to add `package-lock.json` and audit it like the others. Recorded, not
done.

## DOMPurify — who calls it

**Nothing in this application calls DOMPurify.** There is no import in `src/`,
`public/`, the Edge Functions or the tests, and `SAFE_FOR_TEMPLATES` appears
nowhere in source.

It ships anyway, because `jspdf` lists it under **`optionalDependencies`**
(`^3.3.1`) and imports it lazily:

```js
function loadDomPurify() {
  if (globalObject["DOMPurify"]) return Promise.resolve(globalObject["DOMPurify"]);
  return import('dompurify');
}
```

That import is reached from exactly one place in jsPDF — `createElement`, when
`opt.innerHTML` **and** `opt.dompurify` are both set — which is only how
`jsPDF.html()` renders a source element. This repository uses `new jsPDF()` and
draws text directly; it never calls `.html()`. So on the current code path
DOMPurify is never loaded, never configured, and `SAFE_FOR_TEMPLATES` is never
set by anyone. It is still upgraded to 3.5.1, so that if `.html()` is ever used
the default configuration is the patched one.

## Why the React Router advisories do not apply here, but were fixed anyway

`react-router` runs in **SPA mode only**. `src/App.tsx` wraps everything in
`<BrowserRouter>`; there is no `StaticRouter`, no `renderToString`, no
`react-dom/server` import, no SSR entry and no prerender step in
`vite.config.ts`. `server/` is an API process and renders no React.

Of the six advisories, five describe server-rendering or loader/action paths
(`redirect()`, `matchRoutes` manifest expansion, Origin validation). The one
that touches a client SPA is the ReDoS in `matchPath`, and this app has no
user-controlled route patterns. All six are cleared by 8.5.4 regardless, which
is the right outcome: a claim of "not exploitable here" should not have to be
re-litigated on every audit run.

## Runners and developer machines

Every workflow in `.github/workflows/` uses `runs-on: ubuntu-latest` — 13 jobs,
zero Windows or macOS runners, and no `shell: pwsh`/`cmd` step. There is no
recorded Windows developer machine: nothing in `scripts/` branches on
`process.platform`, and path handling uses `node:path` throughout. The one
Windows-shaped detail to keep in mind is that the packaged PostgreSQL binary is
`.github`-linux only, hydrated by `npm rebuild @embedded-postgres/linux-x64` — a
Windows developer would need `@embedded-postgres/windows-x64` to run the
database suites locally. Nobody has asked for that, so it is recorded rather
than added.

## The five open Dependabot PRs

Reviewed against `main` **after** this branch's `npm audit fix`.

| PR | what it does | verdict |
| --- | --- | --- |
| **#120** | `actions/checkout` 4 → 7 in `capture-staging-schema.yml` | **Merge as-is.** That file is the only one still on `@v4`, and main is on `@v7` everywhere else. |
| **#193** | `actions/upload-artifact` 4 → 7 in `repair-2026-09-inventory.yml` | **Merge as-is.** One of three files still on `@v4`; the other two are already `@v7`. |
| **#284** | server deps, 7 updates (express 5.3.0, body-parser 2.3.0, qs 6.16.0, vitest 5.1.0, …) | **Superseded by this branch.** `npm audit fix` in `server/` already moved body-parser to 2.4.0, qs to 6.17.2, ip-address to 10.7.7, proxy-addr to 2.0.8, vitest to 4.1.12 and vite to 8.4.2 — every advisory it listed is gone, and the audit is now 0/0/0. #284's `vitest 4 → 5` is a major this branch does not take; keep it open for that reason alone or close it and let a fresh Dependabot run re-propose. |
| **#341** | production deps, 16 updates — **includes `react-router` 8.3.0 → 8.5.1** | **Partly superseded.** The react-router bump is the security-relevant half and this branch already lands 8.5.4, past it. What #341 still carries: `@hookform/resolvers` 5 → 7 (major), `@sentry/react` 10 → 11 (major), `@supabase/supabase-js` 2.112 → 2.119, `@tanstack/react-query` 5.101 → 5.107, `dexie` 4.4.5 → 4.4.7. Needs a rebase; not mergeable as-is now that it conflicts with the lockfile. |
| **#349** | dev deps, 16 updates | **Superseded in part, and contains one thing not to take.** Its `@sentry/vite-plugin` 5.4 → 11.12 is the upgrade that would clear the `glob` chain — take it. Its `vite-plugin-pwa` 1.3.0 → **2.0.0** clears nothing (2.0.0 still depends on `workbox-build@^7.4.1`) and should be dropped from the PR. Its `jsdom` 30 → 31 and `supabase` 2 → 3 are majors to land deliberately. |

### Backlog row for the rest

> **DEP-1 — clear the moderate advisories pinned by Workbox.**
> `vite-plugin-pwa@1.3.0` → `workbox-build@7.4.1` → `glob@11.1.0` → `minimatch@10.2.6`.
> Five moderate advisories (three `glob`, two `minimatch`), all DoS on
> build-tool inputs. **Blocked upstream:** no published `workbox-build` is newer
> than 7.4.1, and no published `vite-plugin-pwa` resolves elsewhere (2.0.0 does
> not). Action when Workbox ships: bump `workbox-build`, or add an `overrides`
> entry pinning `glob@^15` and re-run the R09.4 browser suites and the
> service-worker cache-rule comparison. Also take `@sentry/vite-plugin@11.25.0`
> (clears the sixth), which is independent and can go any time.
> **Do not** take `npm audit fix --force`: it proposes `vite-plugin-pwa@1.1.0`,
> a downgrade that clears nothing.

> **DEP-2 — `website/` Astro/svgo chain.** Four moderate advisories from
> `astro@7.4.14` → `svgo@4.1.0` → `css-select`/`css-what`. `npm audit fix`
> cannot clear them; `--force` proposes `astro@5.15.9`, a downgrade into a
> version this repo has never run. Tracked, not scheduled: the site is a static
> marketing build with no runtime input reaching `svgo`.

> **DEP-3 — `zapier/` has no lockfile,** so `npm audit` refuses to run
> (`ENOLOCK`) and the dependency is unaudited. Add `package-lock.json` when that
> integration is next touched.

## Service-worker caching rules — unchanged by this change

Verified by building `origin/main` and this branch in the same environment and
comparing the emitted worker semantically (host and whitespace normalised).

| | before | after |
| --- | --- | --- |
| workbox runtime | `workbox-8b1f5376.js` | `workbox-8b1f5376.js` — **byte-identical** |
| precache entries | 266 | 266 |
| route count | 6 | 6 |
| route order | NavigationRoute → NetworkOnly → NetworkFirst → NetworkOnly → NetworkOnly → CacheFirst | **same** |
| navigation fallback | `/index.html`, denylist `^/api/` | **same** |
| `cleanupOutdatedCaches` / `clientsClaim` / `skipWaiting` / `importScripts('sw-events.js')` | enabled | **same** |
| cache names | `ledgr-api-cache`, `ledgr-static-assets` | **same** |

Both builds were also byte-identical in the workbox runtime, which is the piece
that would change if `workbox-build` had moved. It did not: `vite-plugin-pwa`
stays at 1.3.0 and `workbox-build` at 7.4.1.

The only differences in `sw.js` are the Supabase host baked in at build time and
the content hashes of hashed asset filenames — both expected, neither a rule.

The eight browser service-worker suites pass (`R094.BROWSER.SW.*`), including
`CACHE-TRANSITION` and `DETERMINISM`.
