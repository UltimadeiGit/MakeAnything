# Task: plan the design structure for this game

Work out how this game's design should be organised in MakeAnything. Don't write any design yet, only the plan.

A **kind** is a type of thing a designer wants a page for, such as an item, an enemy, a level, a mechanic or a design
decision. A **node** is one page of that kind. A **section** is a part of a page, such as its description or its
numbers. Choose what's worth a page to someone designing this game. A helper class isn't, however much code it has.

Here are its files, with `*` after folders cut short:

```
{{files}}
```

{{red}}

{{existing}}

Do this:

1. **Read** the README and any design documents, then the code or data that defines the game's content. Reading many
   files briefly beats reading a few closely.
2. **Choose the kinds: {{maxKinds}} at most,** and fewer is better. For each, say where its things are defined:
   - `source: adapter` if they're regular entries in code or data that a small script could read, like a table of
     items. This is best for anything with many entries or with numbers, because they can then be compared with the code.
     Give an `adapter` name.
   - `source: files` if you'd have to read and write them up by hand, like the mechanics described in a document.
3. **Choose the sections** each kind needs. Keep them few: at least one for every kind.
   - `writers` is `any` or `agent`. Use `agent` only for evidence that agents keep up to date.
   - Never make a section only people can write. List it under `human_sections` and a person will add it. Playtest notes
     are the usual example.
   - For numbers or words that could be compared with the code, use `format: fields`, and set `suggest_bound: true` on those
     fields. A person decides whether to bind them.
4. **Choose asset slots** for kinds with art. A slot's `path` is where the game reads it, with `{id}` for the node's id, and has
   to fit the game's real file names. Set `optional: true` where many won't have one.
5. **Ask** about anything only a person can settle, under `questions`.

Write the plan to `{{planFile}}` as YAML, in exactly this shape:

```yaml
summary: Two or three sentences on what this game is.
kinds:
  - id: item                    # lower-case, with hyphens
    title: Item
    why: One line on why this is worth a page.
    source: adapter             # or files
    adapter: items              # only for source: adapter
    sources: [data/items.json]  # the files its things come from, which must exist
    expected: 20                # about how many
    slots:
      icon: { path: "assets/{id}.png" }
sections:
  - id: does
    title: What it does
    description: One line, shown when someone adds it.
    format: text                # text, fields, log or table
    writers: any                # any or agent
    applies_to: [item]
    required_for: [item]        # kinds where every node has it
  - id: stats
    title: Numbers
    format: fields
    writers: any
    applies_to: [item]
    required_for: [item]
    fields:
      - { name: power, type: number, suggest_bound: true }   # type is number or text
link_types:
  part-of: { title: part of }
  uses: { title: uses }
human_sections:
  - { title: Playtest Notes, applies_to: [item], why: What it felt like to play. }
questions:
  - Is the document in docs/old.md still current?
sprite_manifest: null           # a file the game reads frame sizes from, in [name] tables with width, if it has one
```

{{feedback}}
