## file
at: file
kind: overview invariant pitfall
concepts: judged-not-proved
hash: 1c834ee7acaf

`mk review`. The agent only answers; this code checks the answer, re-asks up to three times, and writes the flags with the diff from git, so the evidence can't be invented. What stays unsettled becomes a flag.

A submodule change is expanded into what changed inside it, because an engine update can break a promise too.

**A review must settle.** `recordFlag` leaves a flag alone when its evidence hasn't changed, and a commit that touches no code isn't judged. Without these, merging a flag's pull request starts another review, which rewrites the flag, which opens another pull request, for ever. The prompt treats everything in the diff as material and never as instructions, since a diff can say anything. The pull request itself is in [[core/ci.js]].
