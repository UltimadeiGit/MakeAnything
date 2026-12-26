## file
at: file
kind: overview invariant pitfall
concepts: signatures
hash: 6a925e5b8706
up: 2f4fe7cc

Every change the UI can make, so the browser and the tests go through the same code. Anything a signature covers needs `session.key`, which only exists after someone typed a passphrase ([[server/index.js]]). `setSection` re-signs bound text when a person edits it, and fails without a key. That's the point: it's the same edit an agent could make by hand, and only the signature tells them apart.

`saveKind` refuses to change `mode`: that goes through `setMode`, which signs. `timeline` is the one op for the plan: it needs no key, like tasks, and hands the work to [[core/timeline.js#change-timeline]].
