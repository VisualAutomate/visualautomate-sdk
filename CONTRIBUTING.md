# Contributing

```bash
npm install
npm run typecheck
npm test            # builds both packages, then tests the builds
npm run pack:check  # what each package would put on npm
```

## Keeping in line with the platform

`packages/plugin-sdk/src/platform-rules.ts` is generated, never edited by hand: the allowed
packages and their versions, the refused code patterns, the runner's globals, the Node version,
the machine tiers, the state and link limits, and the push check's defaults. Only facts are
copied, not code.

```bash
npm run platform:sync    # needs checkouts of the platform, its Workers and the portal beside this one
npm run skill:sync       # the skill's generated lists, from the new rules
npm test
```

Release the SDK first, then the sandbox image (`visualautomate-sandbox`) at the same version: it
takes its package list from the SDK.

## Releasing

Both packages share one version and are published together.

1. Set `version` in `packages/plugin-sdk/package.json` and `packages/cli/package.json`.
2. `npm run pack:check`, then `npm login` and `npm run release -- --otp=123456`.
   If the code expires between the two packages, publish the second on its own:
   `npm publish -w @visualautomate/cli --access public --otp=123456`.
3. Commit, tag `vX.Y.Z` and push.
