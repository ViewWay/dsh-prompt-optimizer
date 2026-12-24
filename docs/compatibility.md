# Compatibility

This file is the single source of truth for supported harness baselines and pinned dependencies. Update it whenever a baseline changes; the READMEs only summarize.

## Supported baselines

| Dependency | Baseline | Notes |
| --- | --- | --- |
| `@deepseek-ai/dsh-*` | `0.4.0-alpha.1` | npm `alpha` tag; earlier versions, the 0.3.x line included, stay covered by the `engines.dsh` floor below but are no longer the verified build baseline |
| `@deepseek-ai/cordis` | `4.2.2-alpha.3` | peer + dev dependency in the host, api and client packages; 0.4.0-alpha.1 harness packages declare `~4.2.2-alpha.3` |
| `zod` | `4.6.7` | pinned; 4.6.x verified against the full gate (lib/types interop holds; `>=4.6.6` fixes GHSA-mrhx-c7xc-m3w5) |

## Runtime compatibility range

Every publishable package declares `engines.dsh` — currently `>=0.3.0-rc.4 <0.5.0-0`. The harness plugin gate evaluates an `engines.dsh` range on its own, with `semver.satisfies(runtime, range, { includePrerelease: true })`, and then ignores the exact `@deepseek-ai/dsh-*` peer pins, so one release installs and activates across the verified 0.3.x line and the 0.4.0 prerelease line (verified at `0.4.0-alpha.1`) without a plugin release per rc or alpha. The peer pins stay exact on purpose: they record the version each release is built and typechecked against; pnpm may still print peer warnings on other runtimes, which are cosmetic. `.github/workflows/canary.yml` runs the full gate against the newest published harness weekly and opens an issue on failure; that issue is the signal to cut an adapted release.

The ceiling carries a `-0` prerelease bound on purpose. `includePrerelease` makes a plain `<0.4.0` admit `0.4.0-alpha.1` (and every `0.3.0-rc.x`), which is how 1.0.3–1.0.5 passed the gate on a runtime they could not load; `<0.5.0-0` rejects the whole 0.5.0 prerelease line while admitting the verified 0.4.0 alphas and any future 0.4.x stable.

The floor is `0.3.0-rc.4`. 0.3.0 moved `appendPluginRecord`, `pluginRecordOf` and the `SessionStore` from `@deepseek-ai/dsh-session` to the new `@deepseek-ai/dsh-session-store` (the move landed in the 0.2.3 line), and a static import of the old location fails at module link time: the host service never registers and the gateway answers `active Service "promptOptimizerController" is unavailable`. Runtimes on the 0.2.x line stay on plugin 1.0.5.

## Harness feature requirements

- The inline **queue entry** depends on the harness plugin slot `conversation.input.dock.queue.item`, which no published harness release declares up to `0.3.0-rc.4`. Hosts without the slot skip the entry automatically (one `warn` in the log); the input-box button, preview panel and settings page are unaffected. Once a harness release ships the slot, the queue entry appears without reinstalling the plugin.
- **Session record writes resolve through the host's own copy.** The installed app runtime bundles `@deepseek-ai/dsh-session-store` inside its app archive, and a profile whose dependency tree pulls any `@deepseek-ai/*` package (directly or through third-party plugins) carries a second, locally resolved copy. Appending a plugin record calls a `#`-private method whose V8 brand check rejects a session created by the other copy ("Receiver must be an instance of class Session"), so the host service resolves `appendPluginRecord` from the runtime bundle first and falls back to the peer import only where one shared copy exists (source checkouts, dev harness runs).
- **Client packages are imported through their `/client` subpath.** Since 0.3.0 the package root of `@deepseek-ai/dsh-client-ui-primitives`, `-ui-slots` and `-ui-dockkit` is a host stub while its `exports` types still point at the client declarations, so a root value import typechecks and resolves to `undefined` in the browser. The client source imports `…/client`, and `tools/tsdown.client.ts` keeps either spelling external as the same loader module-table row (the harness `coversRequest` rule).

- **Session state is read through projection wire views.** 0.3.0 moved the `inbox` projection's lanes under `queues` in its internal state (`stateVersion` 3) and deprecates `sessionProjections.stateOf(session, key)`; the flat `{ 'next-turn', 'next-step' }` shape survives only as the wire view. The host reads `getProjections(session, keys).values` — `inbox`, and `modelSelection.next` — and `tests/projection-wire.spec.ts` exercises both against the real agent-loop projections, where the stubbed suites could not see the break.

## Client tests

The client (jsdom) test project resolves `@deepseek-ai/*` modules through a deepseek-harness checkout's `tsconfig.base.json` paths map (default sibling `../deepseek-harness-latest`, or `DSH_HARNESS_ROOT`). CI clones the harness at tag `dsh-v0.4.0-alpha.1`, installs its dependencies, and runs the suite against it. When bumping the baseline tag, update:

1. the peer/dev dependency versions in `packages/*/package.json`,
2. the clone tag in `.github/workflows/ci.yml` and `.github/workflows/release.yml`,
3. the session fixtures in `packages/prompt-optimizer/tests/session-fixture.ts`, the one place the node suites mount the store and create sessions,
4. `pnpm-workspace.yaml`: pnpm writes a `minimumReleaseAgeExclude` entry for every baseline package younger than its 24-hour release-age policy — commit what it writes, otherwise `pnpm install` and `pnpm run` reject the lockfile until the packages age out,
5. this file.

## Runtime link smoke

The unit tests link the built code against the repository's own dependency copies, so they cannot see an export the runtime dropped. `packages/prompt-optimizer/tests/runtime-link.spec.ts` links the built host and api bundles against an installed runtime instead and brings the controller live in that runtime's `Context`. It is opt-in — skipped unless one of these is set — and needs `pnpm run build` first:

- `DSH_RUNTIME_ROOT`: a directory whose `node_modules` holds the harness packages.
- `DSH_RUNTIME_ASAR`: a desktop `app.asar`; the runtime tree is unpacked once under `.tmp/dsh-runtime/`.
