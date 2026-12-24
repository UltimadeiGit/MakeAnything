## file
at: file
kind: overview invariant rationale
concepts: signatures agent-beside-you
hash: 1e8ea2438d6c

Adapters and handlers run with a person's powers, and a handler runs in the tab that can sign, so an agent writing one could use an unlocked key. The same goes for commands in the config. Without this gate, both signing and the shell switch could be walked around by writing one plain file. Nothing loads until [[core/ops.js]] has a seal on that exact content.

`noSignersYet` is the bootstrap: with nobody on the roster there's nobody to ask. It also checks git, so that deleting the roster doesn't reopen it, and `rosterSound` compares the root with what's committed, so that replacing it doesn't either. A handler or adapter importing something outside its own folder isn't covered.
