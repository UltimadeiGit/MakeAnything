## file
at: file
kind: overview invariant
concepts: signatures the-truth-flows-one-way
hash: 934b0aa4d391
up: dd6a56a7

`mk check`: everything that can be verified with no agent and no key. A signed thing that's gone is an error, as is a changed one. `appendOnly` compares seals with git, which catches an agent deleting a binding and its signature together; it only sees what's committed at `--base`, so CI passes the pull request's base. The CLI softens open flags to warnings at pre-commit ([[core/cli.js]]), because the commit that fixes the code has to be possible: flags block merging, not committing. What's wrong with the plan in `design/timeline.yaml` comes from [[core/timeline.js#problems]].
