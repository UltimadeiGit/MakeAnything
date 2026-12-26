# MakeAnything

A design tool for games where agents do most of the programming and humans own fun and art. It's
engine-agnostic and art-style-agnostic, and reused across projects. [SPEC.md](SPEC.md) is the full design.

**Everything is plain files in your game's repo.** Agents read the design with no tool, and a person works
on the same files in a visual editor that updates live.

## Use

```sh
npm install                        # in this folder; needs Node 22
alias mk="node /path/to/MakeAnything/cli/mk.js"

cd your-game
mk init --name "My Game"           # design/, agent guidance, stop and pre-commit hooks
mk init --ci --mk "<how CI runs mk>" --replace-red-workflow   # the workflow; see below
mk serve                           # the editor, at http://localhost:4870
```

In the editor, click **No key yet** at the bottom left to create your signing key, or to
use the one you already have from another project (`mk human create YOUR_ID` does the same). Then define kinds and
sections under **Schema**, and bring assets in under **Import**. To import existing game data, write an adapter
(`design/adapters/`, with `read()` and `list()`; [examples/dngn/gm.mjs](examples/dngn/gm.mjs) is a real one) and run `mk adopt KIND`.

## Setting up a game with an agent

```sh
cd your-game              # a git repository, with everything committed
mk generate               # with the claude CLI's login
mk generate --dry-run     # just write the first prompt, to read it first
```

It works as you might hand the job out:

1. **Plan:** an agent reads the game and proposes kinds, sections and asset slots. Nothing in the design is written yet.
2. **Review:** you read the plan, then approve it, type what to change, or edit `.mk-gen/plan.yaml`.
3. **Schema:** the plan is written out.
4. **Adapters:** for things an adapter can read from code or data, an agent writes one. You read and sign it, and only then does
   it run and import. It needs a key, so it stops to ask you to create one if you haven't.
5. **Nodes:** an agent writes up the rest from the sources in the plan.
6. **Links and assets:** an agent links the nodes, and files are matched to slots.
7. **Mailbox:** its questions, and suggestions such as fields to bind, wait there for you.

It commits nothing. Everything it writes is a `draft`, and checked by code, with problems sent back to the agent. Anything it
shouldn't have touched is put back. It can't bind, sign, make anything live, or make a kind design-led, and it never changes
nodes that were already there. A run that stops carries on when you start it again, and `--force` starts over. Progress is in
`.mk-gen/`, which is ignored by git. To undo it all: `git checkout . && git clean -fd design .mk-gen`.

Agents get no shell unless you add `--allow-run`. Without a terminal, it stops at each step that needs a person and says what to do;
`mk generate --approve` approves a plan you've read. Runners are `claude-code`, `codex` and `gemini` (presets that haven't been
tried), and `command`, for any other agent CLI.

## The timeline

The **Timeline** tab is the plan, kept in `design/timeline.yaml`: phases in order (months, say, or a milestone such as
a festival), each with goals in order of priority. Click a goal's circle to move it from to do, to in progress, to done.
Drag goals to reprioritise them or move them to another phase. Double-click a title to rename it. An agent can edit
the file by hand, and the board moves to match.

```yaml
start: 2026-12-25
phases:
  - id: january
    title: January
    ends: 2027-01-31
    goals:
      - { id: g-1a2b3c, title: Prototype lightning and water, status: doing, about: [elements] }
  - { id: next-fest, title: Steam Next Fest, ends: 2027-06-14, milestone: true, goals: [] }
```

## The agent window

Press **Ctrl+J** or click **Ask agent**. The window floats over everything, can be dragged and resized, and stays
with you between pages. It's told what's on screen, what you've selected, what you're typing, and what has
changed since it last spoke. **What it sees** shows exactly that, with a switch to turn it off. It can edit the design
and you'll see the edits appear, but it can't sign, so bound text and human-only sections stay yours.

It runs whichever agent `design/project.yaml` names, and `claude-code` is the default:

```yaml
agent:
  runner: claude-code   # or command, for any other agent CLI
  model: claude-opus-5-5
  # command: my-agent --flag    # for the command runner: gets the prompt on stdin, prints its answer
```

`codex`, `gemini` and `anthropic` can also be named, but through those it can only answer, not edit.

**Shell access** is a switch at the top of the window, on by default, and applies from the next message. Turning it off
also stops a run in progress. On, the agent can run any command on your machine with no prompts, as you. Off, it can
read and edit files but not run anything. That's not a sandbox: it can still edit code that you run later. With the
`command` runner, MakeAnything can't enforce this, so the window says so and offers no switch.

## Code that needs a signature

Adapters, handlers, `agent.command` and `sync_command` run with your permissions, and a handler runs in the tab that can
sign. An agent could write any of them, so they don't run until a person has read and signed that exact content, in the
Mailbox or with `mk trust --as YOUR_ID`. If one changes, it needs signing again.

## What's where

| | |
|---|---|
| `core/` | the format, checks, signatures, assets, judge, agent chat, CI, CLI |
| `core/handlers/` | built-in asset handlers, each with a human side and an agent side |
| `server/` | the local server, which the editor talks to |
| `ui/` | the editor, as plain browser modules with no build step. `graph.js` and `agent.js` stay on the page across views |
| `prompts/` | what the judge is asked, and the guide agents read |
| `templates/workflow.yml` | the CI workflow |
| `examples/dngn/` | DNGN's adapter and importers, and a script that builds the trial |

## Extending it

In order of cost: change the **schema** in the editor; add a **handler** to `design/handlers/` or an **adapter**
to `design/adapters/`; then **fork**, which is a normal thing to do. Projects pin a version, and `format` in
`project.yaml` is there for migrations.

A handler is one file:

```js
export default {
  id: 'my-type',
  match: (asset, context) => asset.path.endsWith('.glb'),   // run on the server
  render(asset, element, context) {},                       // run in the browser
  describe(asset, context) { return { text: 'What an agent needs to know' }; },
  validate(asset, slot, context) { return []; },            // problems, for mk check
};
```

## Setting up CI

`mk init --ci` writes `.github/workflows/makeanything.yml`. In a project with RED it also runs RED's review, so
that one pull request holds both, and it replaces RED's own workflow.

1. Set `MK` in the workflow to where MakeAnything is published, at a commit.
2. Add `CLAUDE_CODE_OAUTH_TOKEN` or `ANTHROPIC_API_KEY` as a secret. Without one, changes are reported as not judged.
3. Set the variable `MAKEANYTHING_ROOT_KEY` to the first owner's public key. Just the long line of base64 is enough, and easiest to paste. On your own machine you don't need it: commits already protect the root key.
4. Allow Actions to create pull requests, under *Settings > Actions > General*.

## Tests

```sh
npm test
```

MakeAnything's own code has RED notes: `node path/to/red/cli/red.js check --root .`
