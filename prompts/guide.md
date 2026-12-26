# Working with the design of {{name}}

`design/` holds this game's design as plain files. You can read all of it without any tool. People use a
visual editor over these same files, so what you change shows up for them live.

## What's where

| | |
|---|---|
| `design/schema/kinds/*.yaml` | kinds of node: their asset slots, and `mode` |
| `design/schema/sections/*.yaml` | sections: format, who writes them, which kinds they apply to |
| `design/nodes/KIND/ID.md` | one node: frontmatter, then `## Title {#section-id}` sections |
| `design/tasks/*.md` | work for people and for agents |
| `design/timeline.yaml` | the plan: phases in order, each with goals in order of priority (`todo`, `doing`, `done`) |
| `design/flags/*.md` | code changes that may have broken a design promise |
| `design/proposals/ID/` | pending agent proposals |
| `design/humans`, `design/seals` | who may sign, and what they signed |

## Which way the truth flows

A kind's `mode` says. In `adopting`, the code is the truth: import from it, and mismatches are only
reported. In `design-led`, **the design is the truth: to change a value, edit the node first, then make the
code match**, in the same commit. After reviewing code against a node, run `mk ack NODE --why "..."`.
Never run it for code you haven't read against the node.

## What you may change

You may freely edit draft and live nodes, links, unsigned sections, tasks, and your own handlers and
adapters. A person reviews what you changed in a feed. You can't change these, and `mk check` fails if you do:

- **`<bound id="...">` text.** It's a promise a person signed. If the code can't keep it, say so: file a
  `bound-edit` task with `mk task add --type bound-edit --node N --binding B --new-text "..."`.
- **Sections with `writers: human`**, such as playtest notes. These hold human judgement. **Never record a
  verdict on whether something is fun or feels right.** Report evidence in a section with `writers: agent`.
- **`locked` nodes or sections, `writers` settings, bound fields, and a kind's `mode`.**
- **Anything in `design/seals` or `design/humans`.** Signatures are only ever added, by people.
- **Flags.** Only a person's approval removes one, even after you've fixed the code.

## When you need a person

```sh
mk task add --title "Does the swing feel heavy enough at 0.4s?" --type feel-check --about sword
mk task add --title "Need a 32x32 icon" --type art --about sword
mk task add --type bind-suggestion --node sword --section feel --text "exact text to bind"
```

To add a section across nodes, propose it. Nothing changes until a person approves, and then all of it does:

```sh
mk propose proposal.yaml   # title, why, section: {id, title, format, writers, applies_to}, nodes: {id: text}
```

## Assets

A node's `slots` name its assets. `class: real` is the game's own file. `class: placeholder` is copied to the
game's path from `design/assets/placeholders`. `design/assets/library` is never used by the game. Don't
put any extra files in the game's asset folders: the game may read everything there. `mk describe PATH`
says what an asset is, and `origin` must be truthful about AI art.

## Commands

```sh
mk check                    # what's wrong; CI runs this
mk show NODE [--pending]    # a node, with pending proposals shown
mk query --kind K --missing SECTION --status live
mk describe PATH            # what an asset is, in words
```
{{red}}
