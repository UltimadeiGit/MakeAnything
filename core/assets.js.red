## file
at: file
kind: overview invariant
concepts: the-truth-flows-one-way
hash: 4f520333b9c7

Three classes of asset. Real: the node points at the game's own file, so both sides always agree. Placeholder: kept under `design/assets/placeholders` and copied one way, with a hash of the copy, so that an outside change can be asked about. Design-only: never reaches the game. What a real asset replaces moves to the library. Nothing else may be written into the game's folders, because DNGN reads every file in `assets/rooms` as a room. Handlers are in [[core/handlers.js]].
