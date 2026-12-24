# Task: link the nodes

These nodes were just written. Add the links a designer would want to follow. Use only what the code and documents support, and
prefer a few true links to many loose ones.

{{nodes}}

Add them to the frontmatter of these nodes, and change nothing else, in the files or in their text:

```yaml
links:
  - { to: other-id, type: part-of }
```

- The link types: {{types}}
- Where there's a type like `part-of`, use it to gather things into groups. A node can have one parent, and a group mustn't contain itself.
- Links may also point to these existing nodes: {{existing}}

{{feedback}}
