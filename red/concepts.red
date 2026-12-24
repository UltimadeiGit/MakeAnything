Ideas that run through MakeAnything. Start with [[concept:files-are-the-truth]].

## files-are-the-truth
kind: concept rationale

**Everything is plain files in the game's repo, and the app is an editor over them.** There is no database, so an agent can read the whole design with no server and no tool, and git gives history, branches and review for nothing. [[core/store.js]] is the only code that touches the disk, which keeps a later cloud deployment to one layer.

Anything worked out from the files is worked out fresh: the Mailbox ([[core/mailbox.js]]) is never stored, and so can't go stale.

## the-truth-flows-one-way
kind: concept invariant
needs: concept:files-are-the-truth

**A kind is either `adopting` (the code is the truth) or `design-led` (the design is). Work flows design, then code, then notes.** A node changes, an agent changes the code, and RED then flags the notes on that code. RED keeps notes true to the code; this keeps the code true to the design. Neither imports the other: see [[core/red.js]].

`draft` nodes are exempt, so that a design can be committed before it's built. Real assets are the exception to one-way: the node points at the game's own file, so there's nothing to sync ([[core/assets.js]]).

## signatures
kind: concept invariant rationale
needs: concept:files-are-the-truth

**Agents can write any file, so a rule that agents mustn't change something has to be checkable. A signature is how.** Each person has an Ed25519 key ([[core/sign.js]]). What they signed is recorded as a seal, and [[core/check.js]] verifies each seal against the content as it is now. So editing signed text fails the check, and so does deleting the seal, because seals only ever get added and removal shows against git.

Signed: human-only content, bound text, locks, who may write a section, which fields are bound, a kind's mode, and approvals. Those last ones matter as much as the content: if an agent could switch `writers` or `mode`, the rest would mean nothing.

The limit: an agent running as the same OS user could still attack the key file or the server's memory. This stops accidents and casual workarounds, not a determined attacker on the same machine.

## judged-not-proved
kind: concept rationale pitfall
needs: concept:the-truth-flows-one-way

**Bound fields are compared by code, which proves they match. Bound prose is judged by an agent, which only says whether a person should look.** Two things follow. The agent can't make anything pass or fail by itself: it gives verdicts, and code checks them and writes the flags ([[core/review.js]]). And "the agent couldn't run" must never look like "the change is fine", so it reports "not judged".

Every flag costs a person's attention, so noise is a real cost: one flag per passage per branch, and a change someone has accepted isn't raised again.

## agent-beside-you
kind: concept invariant rationale
needs: concept:signatures

**The floating agent is an agent like any other. What's new is only that it's told what the person is doing.** It reads and edits files with the same rights as any agent, and has no route to a signature: the server's signing token belongs to the browser tab that typed the passphrase, and is never passed to it. So if it rewrites a promise, the check fails, and the window says so.

What it's told comes from three places: the browser says what's on screen ([[ui/agent.js]]), the server saw what the person did, and the files say exactly what changed ([[core/agent.js]]). It's only sent with a message, and the window shows it on request, word for word, with a switch to turn it off. The conversation is kept outside the repo, because it's private and isn't design.
