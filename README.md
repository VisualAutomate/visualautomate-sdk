# VisualAutomate SDK

Build, test and run VisualAutomate steps on your own machine.

| Package | What it is |
|---|---|
| [`@visualautomate/cli`](packages/cli) | `vsa` (also `va`, `visualautomate`): `init`, `dev`, `test`, `types`, `add:property`, `skill` |
| [`@visualautomate/plugin-sdk`](packages/plugin-sdk) | The types a step is written against, a local simulator, and the checks the platform applies |
| [`skills/visualautomate-steps`](skills/visualautomate-steps) | An AI skill: the guide Claude, Cursor and other assistants follow to build a step from a sentence |

## Get started

Most people install only the CLI. It needs Node 20 or newer; steps themselves run on the
platform's Node 24, which `vsa dev` and `vsa test --docker` give you through the
[sandbox image](https://github.com/VisualAutomate/visualautomate-sandbox).

```bash
npm install -g @visualautomate/cli
vsa init my-step
cd my-step
vsa dev          # runs in the sandbox, and again on every save
vsa test         # the developer portal's push check, on your machine
```

Publish from the [developer portal](https://developers.visualautomate.com): connect your
repository, push, and publish a commit whose test came back on `success`.

Use the SDK directly for the types in your editor, or for `simulate` in your own test suite:

```bash
npm install --save-dev @visualautomate/plugin-sdk
```

## What a step can use

| `context.` | |
|---|---|
| `storage` | the account's files: `put`, `get`, `delete`, `list`, `head`, `signedUrl`, `shareUrl`, `download` |
| `state` | values that outlive a run: `get`, `set`, `delete`, `list`, and `increment`, `setIfAbsent`, `max`, `append`, `update`, which stay correct when two runs overlap |
| `media` | ffmpeg by operation name, on the platform only |
| `secrets`, `workflowId`, `nodeId`, `userId`, `executionId`, `startedAt` | about the plugin and the run |

A step you build reaches an API at its own address, with a key the user enters in a property
of type `secret`. Connected accounts and VisualAutomate AI (`context.ai`, `action.ai`) are for
VisualAutomate's own apps only; `vsa test` refuses them, as the portal does.

A step can also be declared instead of coded: an `action` block in `manifest.json` that makes one
request and can read and write state and files around it. See
[declared steps](skills/visualautomate-steps/references/declared-steps.md).

## Building steps with an AI assistant

```bash
vsa skill            # .claude/skills/visualautomate-steps here, plus AGENTS.md and CLAUDE.md
vsa skill --global   # ~/.claude/skills/visualautomate-steps, for every project
vsa skill --dir out  # the folder anywhere, e.g. to zip and upload to Claude on the web
```

Describe a step in a sentence and the assistant writes the manifest, the code and the test file,
runs `vsa test`, and tells you how to publish it. `vsa init` writes `AGENTS.md` and `CLAUDE.md`
into every new project too, so Cursor, Copilot, Codex and Claude Code know the platform's rules
before they write a line.

## More

- [CLI reference](packages/cli/README.md): every command and flag, the test file, `--persist`, tiers
- [SDK reference](packages/plugin-sdk/README.md): types, `simulate`, `checkManifest`, the platform's limits
- [The skill](skills/visualautomate-steps/SKILL.md): the platform's rules and worked examples

Contributing to this repository: see [CONTRIBUTING.md](CONTRIBUTING.md).

## License

MIT
