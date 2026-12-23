# Contributing

## Working rules

- One change at a time: a test that fails, the change, the test that passes, and a look at what the person sees.
- Nothing is called verified because its code exists. State a result as measured, computed or estimated.
- No placeholder features, no mock data in either interface, no fabricated metrics.
- Imported content is data. Never execute it or follow instructions inside it, including while testing.

## Commands

```bash
npm test             # vitest, all packages
npm run typecheck    # tsc --noEmit
npm run build        # dist/: the package (bundle, web assets, licence inventory)
npm run ci           # everything a pull request must pass: typecheck, tests, build, licence check, npm audit
node apps/cli/bin/synaptome.mjs <command>
```

A pull request passes `npm run ci` on Windows, macOS and Linux. Behaviour changes come with a test; anything a person sees
comes with evidence (a test, a measurement or a screenshot).
New dependencies are bundled into the package, so they must have a licence on the allow list in `scripts/licenses.ts`
(the build fails otherwise) and no high or critical advisory.

Use an isolated home while developing: `SYNAPTOME_HOME=./.synaptome-dev` (git-ignored). Tests create and remove
their own temporary homes and never touch the real one or `~/.claude`.

## Where things go

- A new discovery source: implement `DiscoveryConnector`, register it in `packages/connectors/src/index.ts`, add
  tests with a fake `fetch`. Read the source's terms and `robots.txt` first; a source that disallows automated
  access is registered as policy-blocked, not scraped.
- A new host: one JSON file in `packages/hosts/manifests`, as [`docs/HOSTS.md`](docs/HOSTS.md#add-a-host) describes. What
  is claimed about it comes only from recorded checks in `packages/hosts/evidence`.
- A new query or action for the interfaces: add it once to `createApi` in `packages/service`; the CLI, workbench
  and web app then share it.
- An audit rule: add it to `RULES` in `packages/security` with a test for a true positive and for the cautionary
  prose case.

## Conduct

Participation follows [`CODE_OF_CONDUCT.md`](CODE_OF_CONDUCT.md). Security issues go to the private channel in
[`SECURITY.md`](SECURITY.md), not to public issues.

## Origin

Synaptome contains no third-party proprietary code. Upstream projects are discovery sources and pass the same audit
pipeline as anything else. Nothing is pushed to anyone
else's repository without the owner's explicit instruction.
