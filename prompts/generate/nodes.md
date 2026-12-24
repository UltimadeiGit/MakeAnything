# Task: write the nodes for the kind "{{kind}}"

{{title}}: {{why}}

Read these, and write one node for each thing worth a page: {{sources}}. The plan expected about {{expected}}.

Write each as `design/nodes/{{kind}}/ID.md`, and change nothing else.

````markdown
---
id: example-id
kind: {{kind}}
title: Example title
status: draft
code: [path/to/where/it/is.js]
---
## Section title {#section-id}
Text taken from the source.
````

- `id` is lower-case with hyphens, unique, and the same as the file's name.
- `status` is always `draft`.
- The sections it can have: {{sections}}. Those marked required must be there. A `fields` section holds a fenced `yaml` block of its
  fields, with `null` for a value you couldn't find.
- `code` is optional, and lists files that exist{{redCode}}.
- Put nothing else in the frontmatter: no links, slots or locks. Links come later, and assets are matched for you.
- Keep a section to what a source says, in a few sentences. If a thing has no more to say than its name, that's fine.

Nodes that exist already, so don't repeat them: {{existing}}

{{feedback}}
