# MakeAnything: specification

Status: built, and tried on a copy of DNGN. Section 14 records the decisions, and section 15 what hasn't been proven yet.

## 1. Purpose

MakeAnything centralises a game's design, for a workflow where agents do most of the programming and
humans own fun and art. It is engine-agnostic and art-style-agnostic, and is reused across projects.

Principles:

1. **Files are the truth.** The app is an editor over plain files in the game's repo. There is no
   database. Agents can read the whole design with no server, API or special tool.
2. **The human is the bottleneck.** The Mailbox shows what only a human can do, and the tool's job is
   to keep that list short and accurate.
3. **Fun is never an agent's call.** Agents report evidence. Only humans record verdicts.
4. **Customise cheaply.** Try a schema first, then a handler or adapter, then a fork. Forking is
   acceptable, because per-project customisation is part of the point.
5. **Work alongside RED.** RED keeps notes true to the code. MakeAnything keeps the code true to the
   design. Each works without the other.

Out of scope for v1: accounts and hosting, 3D and shader handlers, engine integration, and a dashboard
across projects. Section 12 keeps later cloud deployment possible.

## 2. Files

```
my-game/
  assets/…                      # the game's real assets, wherever the engine expects them
  design/
    project.yaml                # config: asset rules, RED command, sync command, format version
    GUIDE.md                    # generated: how agents read and edit this folder
    schema/
      kinds/item.yaml
      sections/playtest-notes.yaml
      links.yaml                # link types and their attributes
    nodes/item/sword.md
    tasks/t-7f3a.md
    flags/f-91c.md              # desync warnings
    proposals/p-2ab/            # pending agent proposals
    humans/ada.yaml             # one public key and role per person
    seals/node/sword.yaml       # signatures for one node; others are under seals/flag, seals/schema, ...
    assets/placeholders/…
    assets/library/…            # components and other design-only assets
    assets/library/deprecated/…
    handlers/…                  # project-specific asset handlers
    adapters/…                  # project-specific readers of bound fields
    timeline.yaml               # the plan: phases and their goals, in order
```

One file per node, task, flag and proposal keeps merge conflicts rare in an agent swarm. IDs are stable:
titles can change freely, and renaming an ID is a tool operation that rewrites every link to it.

Nothing is ever written inside the game's asset folders except the assets themselves. No sidecars.

### Nodes

````markdown
---
id: sword
kind: item
title: Sword
status: live            # draft | live | deprecated
links:
  - { to: items-are-movement, type: expresses }
  - { to: goblin, type: strong-against, weight: 2 }
slots:
  icon: { class: real, path: assets/sword.png, origin: unknown }
code: [rules/dngn.gm#item]   # a file, or a RED note where the project has RED
synced: 21857f25        # written by the tool, never by hand
---
## Feel {#feel}
A dash where the stick points.
<bound id="b-7k2">Letting go early always cuts the dash short.</bound>

## Stats {#stats}
```yaml
power: 35
```

## Playtest Notes {#playtest-notes}
### 2026-12-24 · ada
The dash feels great, but it's too strong on the first floor.
````

The values and notes here are illustrative.

A node is identity, links and slots, followed by a stack of sections.

## 3. Schema

### Kinds

A kind names a type of node. It sets the asset slots with their path rules, and the sync mode
(section 6).

### Sections

Sections are the only place for content, structured or not.

```yaml
id: playtest-notes
title: Playtest Notes
format: log             # text | fields | log | table
writers: human          # human | agent | any
applies_to: [item, enemy]    # or "*"
required_for: []        # kinds where every node gets this section
fields: []              # for the fields and table formats
```

- `writers: human` is for verdicts such as Playtest Notes. `writers: agent` is for evidence such as
  Simulation Results, which humans read and agents keep current.
- Renaming is safe, because the ID is stable.
- Content is never silently lost. If a section is deleted, or a kind is removed from it, the content
  stays and is flagged as orphaned.

### Links

`links.yaml` declares link types and any attributes. DNGN needs this for its "web of strengths", where
a link carries a weight.

### UI

The **plus button** on a node opens a searchable menu:

1. Sections that support this kind and aren't on the node yet, with who can write them.
2. "Not enabled for this kind": sections that exist for other kinds, each with an **enable** action.
   This heads off near-duplicates like "Playtesting".
3. **Make new section "…"** opens the Schema window with the typed name filled in and the current kind
   ticked. Saving returns to the node with the section added. Cancelling changes nothing.

The **Schema window** has a section editor and a grid of sections against kinds, with a checkbox in each
cell. Ticking `required_for` adds the section to every node of that kind.

## 4. Assets

Each slot has a fixed game path and one selected asset. Assets come in three classes:

| Class | Stored in | Reaches the game? | Updates automatically? |
|---|---|---|---|
| **real** | its game path | yes, same file | yes, both ways |
| **placeholder** | `design/assets/placeholders/` | one-way copy to the game path | no |
| **design-only** | `design/assets/library/` | never | no |

- **Real assets** involve no copying, so there is nothing to sync. Saving from an art tool updates the
  UI, and uploading in the UI updates the game.
- **Replacing a real asset** moves the old file to `library/deprecated/`.
- **Selecting a placeholder** records the hash of the copy it deploys. If the file at the game path then
  changes, the Mailbox asks whether it is now the real asset.
- **Other tools may write real assets.** DNGN's `dngn bring` and `dngn remix` do. These appear in the
  review feed like any other change.
- **Origin** is separate from class: `human | ai | unknown`. Imported assets start as `unknown` rather
  than being guessed. `mk check --release` can fail on any placeholder or `ai` asset.

### Handlers

A handler supports one type of asset and has two sides:

```js
export default {
  id: 'sprite-strip',
  match: (asset) => asset.path.endsWith('.png'),
  render(asset, element, context) {},   // for humans, in the UI
  describe(asset) {},                   // for agents: text metadata and a preview image
  validate(asset, slot) {},             // for mk check and for uploads
};
```

Project handlers in `design/handlers/` are picked up without a fork. V1 ships with image, audio and
plain-text handlers, plus the sprite-strip handler section 13 shows DNGN needs.

An asset can be several files, such as a sheet and its normal map, or a font's `.png` and `.json`. A
handler may also read and update an entry in a shared metadata file, such as DNGN's `strips.toml`.

## 5. Human signatures

Every person has their own Ed25519 key pair, which they can use in every project.

- **Public key:** `design/humans/<id>.yaml`, with a role. Changes to this roster must be signed by an
  owner. CI pins the first owner's key in a CI variable, outside the repo, so that an agent can't
  rewrite the roster and the root key together.
- **Private key:** in `~/.makeanything/`, encrypted with a passphrase. It is never in the repo. CI holds
  no private keys, because verifying needs only public keys.
- **Unlocking:** the passphrase is entered in the browser. The server then keeps the key in memory and
  gives that tab a session token that is never written to disk, so an agent can't simply call the
  local API to sign.

What is signed: human-only section content (each log entry separately, so that two people appending
don't invalidate each other), locks, `writers` settings and which fields are bound, a kind's mode, binding
toggles, bound text, closing a feel check, flag approvals and proposal approvals. Seals are append-only, and
removing one shows against git. A mode or bound field had to be included: otherwise an agent could switch a kind
back to `adopting`, or unbind a field, to escape the strict check. A signature covers the object's ID, the hash of its exact content, the signer
and the time, so it can't be reused on anything else.

Built for teams from the start: tasks and flags can be assigned to a person or to `humans`; the Mailbox
filters by person; every signature names a person; revoking a key keeps earlier signatures valid.
Signing and verification can be tested now using several generated identities.

**Code is signed too.** Adapters, handlers, and the commands in `project.yaml` run with a person's powers, and a handler
runs in the browser tab holding the signing token. An agent could write any of them as a plain file, so none is loaded or run
until a person has signed that exact content. The Mailbox shows what's waiting, and `mk trust` does the same from a
terminal. Deleting or replacing the roster doesn't open this gate: the root is compared with what's committed.

**The limit:** an agent running as the same OS user could still attack the key file or the server's
memory, or drive a browser. The design stops accidents and casual workarounds, not a determined attacker
on the same machine. Signing sits behind an interface, so hardware keys can be added later.

## 6. Source of truth and sync

Each kind has a mode:

| Mode | Source of truth | Mismatches |
|---|---|---|
| `adopting` | code; agents import into nodes | reported only |
| `design-led` | MakeAnything; code must follow | block the commit |

Kinds move to `design-led` one at a time, and only a person can move them, with a signature. In that mode, an agent wanting to change a value edits the
node first. `draft` nodes are exempt, and the strict check applies once a node is `live`. A change to a
live node is committed together with its code, or kept on a branch.

**Syncing.** Changing a live node creates an agent task. The Sync button runs a command configured per
project (`sync_command`). MakeAnything has no agent built in.

**Bound fields.** A small project adapter in `design/adapters/` reports the real values as JSON, and
`mk check` compares them to the node.

**Unbound prose.** Editing it marks the node as needing sync. An agent reviews the code and runs
`mk ack <node> --why "…"`. This shows a sync happened, not that the code matches.

## 7. Bound prose

Any text in any section can be highlighted and bound with a toggle. While it's on, the text stays
highlighted.

- **On disk:** `<bound id="b-7k2">…</bound>`, inline, so edits around it can't detach it.
- **Who can bind:** humans only, signed. An agent can suggest a binding through the Mailbox.
- **Editing bound text:** the signature covers the text, so an agent's edit fails `mk check`. Otherwise
  an agent could clear a desync by rewriting the promise to match the code. Agents propose the change
  through the Mailbox instead. A human's edit is a design change, and creates a normal sync task.
- **Watching code:** bindings don't have to name code, because the semantics can depend on code anywhere.
  An optional `watch:` list of files or RED notes tells the judge where to look first.

### Desync flags

When the judge (section 8) decides a code change could plausibly affect a bound passage, it creates a
flag (this one is illustrative):

```markdown
---
id: f-91c
binding: sword#b-7k2
status: open            # open | fix-requested | approved
reported_by: { runner: claude-code, model: …, run: <CI link> }
base: 3f1a9e07
head: a1b2c3d4
files: [rules/items.grg]
---
## Why
Inferred: the new wind-up branch ends a dash only after 0.2s, so letting go sooner no longer cuts it short.

## Change
(the exact diff, captured by the tool)
```

- The **rationale** is the agent's. The **diff** is captured from git by the tool, so the evidence can't
  be invented, and it survives rebases and squash merges.
- A flag shows **in the Mailbox** and **on the node**, where the passage changes colour.
- Clicking opens a panel with the passage, rationale, commits and diff, and three actions:
  - **Still true:** a signed approval removes the flag.
  - **Fix the code:** creates an agent task. The flag stays until a human approves the fixed result.
  - **Change the design:** edit the bound text, then sign. Approving removes the flag.
- Only a human approval removes a flag. Agents can't close one, even after fixing the code.

**Keeping noise down,** since every flag costs human attention:

- One flag per binding per branch. New pushes update it rather than adding another.
- The judge sees earlier approvals for that binding, with their diffs, so it doesn't re-raise what has
  already been accepted.
- The app shows how often each binding's flags end as "Still true", so that you can spot an overly
  broad binding.

## 8. CI

There are two layers.

**`mk check` is deterministic and needs no key.** It runs in the pre-commit hook, in agents' stop hooks
and in CI. It covers the schema, links, signatures, assets, bound fields, sync marks and open flags.

**`mk review` is the agentic layer.** It runs in CI on pull requests and on pushes to the default branch,
and can be run by hand. So the commit-level guarantee covers what `mk check` can verify, and the agent's
judgement applies at the merge gate (decision 2).

The workflow is modelled on RED's `notes.yml`:

| Job | Has a key | Can write | Does |
|---|---|---|---|
| `check` | no | no | `mk check`, and RED's check |
| `review` | yes | no | RED's review, then the judge reads the diff and bound passages and gives verdicts |
| `propose` | no | only `design/flags/**` and RED's files | one pull request from `make/review/BRANCH`, with no agent involved |

**One pull request.** Where RED is present, this workflow replaces RED's own and runs its review, so that notes
and flags arrive together. `propose` checks every path in the patch and refuses anything else.

**Reviews settle.** A commit that changes no code isn't judged, and a flag whose evidence hasn't changed isn't
rewritten. Without both, merging a flag's pull request would start another review, and another pull request.

As in RED:

- The agent writes a verdict with a reason for each passage it is given, and the tool checks them
  mechanically and re-asks on failure. Anything it can't decide counts as a flag.
- The judge has no shell and can only read the repository.
- The agent is told it wasn't there when the code was written, so any reason it gives must be marked as
  inferred.
- Workflows are pinned to a commit, because they receive a secret.
- With no key, or on a fork's pull request, `mk check` reports "not judged" rather than implying the
  change is clean.

## 9. Agent proposals

Agents can edit most things freely, and every change appears in the review feed. Locked nodes or fields,
human-only sections, `writers` settings and bound text are the exceptions.

Agents can create new sections only through a proposal, which can also fill that section in on existing
nodes:

```
design/proposals/p-2ab/
  proposal.md               # why, and what it would change
  section.yaml              # the new section's schema
  nodes/item/sword.md       # the section content for each affected node
```

- **While pending:** no node file changes. Affected nodes show the section as an overlay in the UI, with
  a tinted background, a dashed border, a "Pending" chip and a link to the mail. `mk show --pending`
  gives agents the same view.
- **Approved:** the section and all node content are applied in one signed operation. It's all or
  nothing. The approval covers a hash of what you reviewed, so a later change to the proposal voids it.
- **Rejected:** no node changes. The proposal moves to `proposals/rejected/` with your reason, so that
  agents can see it and don't propose it again.
- **Nodes that changed while pending:** new nodes of an affected kind are listed in the mail as not
  covered. Deleted nodes are dropped, and that is shown too.
- Agents can't propose human-only sections.

## 10. UI

A local web app, started with `mk serve`, that updates live as files change.

- **Mailbox (home):** art needed, decisions, feel checks, desync flags, proposals and placeholder
  questions.
- **Review feed:** what agents changed since you last looked, from git.
- **Graph:** a tree, left to right, along each node's first `part-of` link. A parent sits in the middle of its
  children, and more than 12 children with none of their own wrap into columns inside a frame, with one line to it.
  Nodes with no parent and no children are gathered into a group for their kind. Only the tops of trees start
  unfolded. Other links show for the node you point at or have open, with the way up to its root, and a switch shows
  them all. The layout follows from what's folded, so nothing is stored and folding back returns everything exactly.
  It can sit beside an open node, with a draggable divider, and be hidden. It keeps its view while you move between
  nodes, frames the open node and what it's joined to, and unfolds its way to a node inside a folded group. Unfolding
  and folding animate: children come out of their parent and the rest move to make room.
- **Timeline:** the plan in `design/timeline.yaml`. Phases are in order, and each can end on a date or be a
  milestone, which is one date such as a launch. Their goals are in order of priority, and each is `todo`, `doing` or
  `done`, with the day it was done, and can name the nodes it's about. A track shows the phases against the calendar
  when all have dates, with today and each milestone, and a board has a column for each. Goals are dragged to change
  priority or phase, or moved with Alt and the arrow keys, and a click moves one along. Each change reads the file again
  first, so a hand edit in between is kept, and an edit from outside moves into place on screen. A phase with goals in
  it can't be removed. Nothing in it is signed. `mk check` reports ids used twice, unknown statuses, dates that aren't
  dates or go backwards, and goals about nodes that don't exist.
- **Gallery:** every node of a kind side by side, for spotting inconsistent art and missing slots.
- **Node:** sections, slots, links, flags and pending overlays.
- **Schema:** section 3.
- **Import:** bulk upload and folder scan, listing unassigned assets.
- **Agent window:** section 10.1.

Tasks have a type (`art`, `decision`, `feel-check`, `code`, and so on), an assignee, the nodes they
concern, and who created them. Only a human can close a `feel-check`, and the signature enforces it.

### 10.1 The agent window

A floating chat, opened with Ctrl+J, which can be dragged, resized and minimised, and stays across pages.

**What it's told, with each message:** the screen and node, any open panel, selected text, unsaved drafts,
what the person did in the editor, what changed outside it, the exact diff of the design since the last turn, the
Mailbox, and `mk check`. The window always shows a summary, **What it sees** shows it word for word, and a
switch turns it off. Nothing is sent until a message is. Chats are kept in `~/.makeanything/chats`, not the repo.

**What it can do:** read and edit files, as any agent can, and run commands if the shell switch at the top of the window
is on. It's on by default and remembered per project on this machine. Off removes every command-running tool from the
agent, and also stops a run in progress. It isn't a sandbox, because the agent can still edit code that's run later. Where the
switch can't be enforced (the `command` runner), it isn't shown. The agent can't sign. If an edit breaks a
signature, the message says so. Its edits appear on screen live, and a save made from text that has since changed is
refused, so neither side overwrites the other.

## 11. Agent interface

Reading needs nothing but the files. The `mk` CLI adds:

| Command | |
|---|---|
| `mk init` | set up `design/`, detect RED, add the agent guidance |
| `mk serve` | run the UI |
| `mk check [--release] [--json] [--hook]` | the deterministic checks |
| `mk fix` | write stamps, and follow renamed files |
| `mk ack NODE --why TEXT` | confirm that code was reviewed against prose |
| `mk review [--dry-run] [--model M] [--report F]` | run the judge |
| `mk show NODE [--pending]`, `mk query …` | read with overlays, or query |
| `mk task …`, `mk propose …` | file tasks and proposals |
| `mk guide [NAME]` | print a guide for agents |

Approval and signing have no non-interactive CLI.

### `mk generate`

Sets MakeAnything up for a game, in the stages above a person would hand out: plan, review, schema, adapters, nodes, links, assets
and finish. The README describes them. What it holds to:

- **A person approves the plan** before anything in the design is written, and the approval is for that exact text.
- **A person signs each adapter** before it runs, so an adapter is checked without running first, then tried once signed, and a
  failure sends it back, which means signing again.
- **A kind names its adapter only once that works,** and importing reads only that kind's, so the design is valid at every stop.
- **Everything is a draft,** and is checked by code: ids, kinds, sections, files named, and assets. It refuses `<bound>`, locks, stamps,
  human-only sections, anything but `draft`, and any origin but `unknown`.
- **It changes only what a stage allows.** Anything else is put back from git, so it needs a repository with everything committed.
- **A task that keeps failing is undone,** and retried on the next run.
- It doesn't commit, and the approval isn't signed, because nothing it makes has any authority until a person signs it.

## 12. Technology and forks

- **Core and CLI:** plain Node with no build step, with types checked through JSDoc. This replaces my
  earlier suggestion of TypeScript, so that it can be run at a pinned commit the way RED is.
- **UI:** a bundled web app that uses only the server's API.
- **Storage:** all file access goes through one storage layer. With the API boundary, this keeps later
  cloud deployment possible without building for it now.
- **Versioning:** each project pins a tool version. The file format is versioned with migrations, so a
  fork can still read project data and merge upstream changes.
- **Notes:** MakeAnything's own code carries RED notes from the start.

## 13. RED and DNGN

### How they fit

RED needs no changes. From reading its code and checking DNGN (958 notes, no errors at the pinned commit):

| Concern | Decision |
|---|---|
| Direction of truth | design → code → notes. A node change makes an agent change the code, and RED then flags the notes. |
| Code references | `code:` and `watch:` accept RED targets such as `rules/dngn.gm#item`, so moved code is followed for free. Without RED, they fall back to file paths. |
| Coupling | MakeAnything calls RED through a configured command (DNGN's is `node tools/red.mjs`) and reads `--json`. It doesn't import RED. |
| Links into design | RED notes can link to `[[design/nodes/item/sword.md]]` as plain files. A node can name a concept, such as `concept:items-are-movement`, rather than copying it. |
| Judge context | The judge reads RED notes near changed code, as their rationale and invariants help it decide. |
| Agent runners | Same options as RED: `claude-code`, `anthropic`, `codex`, `gemini`, `command`. |
| Workflows | One workflow, which runs RED's check and review and replaces `red.yml`, so there's one pull request. The judge skips `make/review/*` and `red/notes/*` branches, and `.red` files and `red.toml` don't count as code. |
| Agent guidance | `mk init` adds a short section to the root `AGENTS.md`, which DNGN's `CLAUDE.md` imports. Details stay in `mk guide`, as with `guide author-seed`. |
| Stop hook | `mk check --hook` is added beside RED's in `.claude/settings.json`. |
| Naming | No folder called `red`: RED's agents may write to any folder with that name. |

### Collisions found in DNGN

1. **Project code needs notes.** Winter's `tools/red.mjs` fails on any `.js` or `.mjs` file without a
   `.red` file, and that would include `design/handlers/` and `design/adapters/`. They should get notes,
   which matches DNGN's rule that writing them is part of writing code. `.md` and `.yaml` are unaffected.
2. **The asset folder is read by the game.** `src/floor.rs` treats every file in `assets/rooms` as a
   room. This is why section 2 bans sidecars.
3. **A PNG alone isn't an asset.** `src/art.rs` loads strips listed in `assets/strips.toml`, with frame
   width, timings and ranges like `walk` and `emerge`. Replacing `bat.png` with a different frame layout
   needs that entry to change too, so the sprite-strip handler is needed in v1.
4. **Assets can be shared.** The Explosive has no art of its own: `src/draw.rs` draws it with the Demo's.
   So one asset must be able to fill slots on several nodes, and the Explosive's slot mustn't be reported
   as missing.
5. **Kinds aren't a simple hierarchy.** In `rules/dngn.gm`, `FireWand` and `Boots` extend `Item` directly,
   while `Sword` goes `Weapon → Blade`. Its `power` of 35 is inherited from `Weapon`. The kind is **Item**,
   not Weapon, and the adapter must report inherited values and where they come from.
6. **The engine is a submodule.** Winter is public and DNGN is private. Flags about an engine update stay
   in DNGN's repo (decision 3).
7. **The upload has no `.git`.** DNGN's `.git` folder and its `winter` submodule metadata weren't in the
   upload. The test needs a copy with a new baseline commit, so real history isn't available.

### Proposed test

On a copy of DNGN, leaving the upload untouched:

1. Import the 21 items in the README and their art, as `adopting`, with origin `unknown`.
2. Import `docs/dngn-design.md` as nodes (decision 4).
3. Write a `.gm` adapter, binding `power`, `tap` and `push`.
4. Move Item to `design-led`.
5. Bind a few real passages, for example "An upgrade makes what the button does better, and does not add
   another input."
6. Make a code change that breaks one, and another that doesn't, and check that the judge flags only the
   first and that the flag flow works end to end.
7. Have an agent propose a section across the items, then approve and reject it.
8. Change a node and check the chain: agent task, code change, RED flags the notes.

## 14. Decisions

1. **Flags arrive as a pull request.** In a project with RED, one pull request holds both RED's notes and the flags.
2. **Open flags block merging.** The agent judges in CI, not on every local commit, so a direct push is judged after
   it lands, as with RED, unless the branch is protected. `mk check` runs on every commit, and treats an open flag as
   a warning there, because the commit that fixes the code has to be possible.
3. **Engine updates are judged,** from what changed inside the submodule. Flags stay in the game's repo.
4. **`docs/dngn-design.md` is imported and retired.** Its marks became a Standing field on each point, and `mk doc`
   generates a readable document. Agreed points are `live`, so their bound passages are judged; the rest are `draft`.
5. **Items first.** Enemies are the natural next step.

## 15. Not proven yet

- **The judge has only run against a scripted stand-in.** The machine this was built on had no agent login or API
  access. Everything around the judge was tested, but not whether a real model flags the right things, nor the
  false-positive rate, which decides whether this is useful. `mk review --dry-run` prints the exact prompt.
- **The workflow has never run on GitHub.** It parses, and its steps were run by hand against a local git remote with
  a stand-in for `gh`. Publishing MakeAnything is also needed, for `MK`.
- **The `anthropic`, `codex` and `gemini` runners have never run.** `claude-code` was only seen to fail safely when
  not logged in, reporting "not judged".
- **The agent window has only run against a scripted stand-in.** With the real `claude` CLI, only the not-logged-in path
  has been seen. Its text streaming and tool events are parsed from the documented format, and `--resume` has never run.
- **`mk generate` has only run against a scripted stand-in,** so how good its plans and nodes are is unknown.
- **Windows** has never been run. Starting agents and opening the browser are written for it, but untested.
- **Teams** were tested with several generated identities, not several real people.
