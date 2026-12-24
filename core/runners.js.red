## file
at: file
kind: overview invariant
concepts: judged-not-proved
hash: 23dcda4f6232

How an agent is run, with the same options as RED. Every preset is read-only: the answer comes back as text, so the judge never needs to write a file. A prompt never reaches a shell. Only the command runner has been exercised end to end, because the machine this was built on had no agent login. `runWriter` is the same for tasks that write files, and `AgentCantRun` means stopping rather than failing every task in turn. Called from [[core/review.js]] and [[core/generate.js]].
