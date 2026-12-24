## file
at: file
kind: overview invariant
concepts: signatures the-truth-flows-one-way
hash: 153bb68c4361

`mk check`: everything that can be verified with no agent and no key. A signed thing that's gone is an error, as is a changed one. `appendOnly` compares seals with git, which catches an agent deleting a binding and its signature together; it only sees what's committed at `--base`, so CI passes the pull request's base. The CLI softens open flags to warnings at pre-commit ([[core/cli.js]]), because the commit that fixes the code has to be possible: flags block merging, not committing.
