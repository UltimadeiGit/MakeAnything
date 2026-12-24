# Task: write the adapter for the kind "{{kind}}"

{{title}}: {{why}}

An adapter is a small JavaScript module that reads this game's things from its code or data. MakeAnything uses it to import
them now, and to compare them with the design on every check, so it must only read, and must be quick.

They come from: {{sources}}

Write `{{file}}`. Change nothing else{{redFile}}.

```js
export default {
  // Every thing of this kind, for importing.
  list({ store, kind }) {
    return [{
      id: 'iron-sword',            // lower-case with hyphens, stable, and unique
      title: 'Iron sword',
      code: ['data/items.json'],   // where it's defined: files that exist
      sections: { does: 'Text for a text section, from the source.' },
      slots: { icon: { class: 'real', path: 'assets/iron_sword.png', origin: 'unknown' } }, // only if the name doesn't fit the slot's rule
    }];
  },
  // The real values of its fields, for comparing with the design.
  read({ store, kind }) {
    return { 'iron-sword': { power: { value: 12, from: 'data/items.json' } } };
  },
};
```

Rules:

- Read files only through `store.read(path)` and `store.exists(path)`, with paths from the repository's root. Import nothing, and
  don't run anything, write anything or use the network. It's plain text you can parse with a regular expression or `JSON.parse`.
- The sections it fills can be: {{sections}}
- `read` gives a value for these fields: {{fields}}. If a value is inherited or computed, report it and say where from in `from`.
- A person has to read and sign this before it can run, so keep it short and plain.
- You can't run it in this task{{canRun}}, so check it carefully by reading it against the data.

{{redNote}}

{{feedback}}
