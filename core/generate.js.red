## file
at: file
kind: overview invariant rationale
concepts: signatures judged-not-proved
hash: 2f7ab9bad952

`mk generate`, staged like RED's. A person approves the plan before anything in the design is written, and each adapter is signed before it runs, which is why a run can stop and carry on: `Pause` is for waiting on a person, and state in `.mk-gen` says what's done. Stages that write are done by this code where they can be (schema, assets, filing tasks), so that they need no checking.

`task` runs an agent, puts back whatever it shouldn't have changed, and checks the rest, sending problems back. Nodes that were there before the run count as files it shouldn't change. What's refused isn't advisory: `nodeProblems` rejects `<bound>`, locks, stamps, anything but `draft`, and `checkPlan` rejects modes and human-only sections. Nothing here can sign but the person at the terminal, through [[core/trust.js]].

Links and the Mailbox wait for all the nodes, so that they aren't about a partial result. An adapter can't be tried before it's signed, so it's first checked without running (syntax, and no imports or `process`), and a failure when it does run means signing its next version too. The check for imports is a courtesy to the person reading: what protects them is that they read it. Import is in [[core/adopt.js]].

**Pitfall:** `files` compares sizes and times, so an agent can't be caught by hashing everything on a big repo. What's outside git's view isn't seen.
