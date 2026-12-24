## file
at: file
kind: overview
concepts: signatures files-are-the-truth
hash: ad253398feb6

The `mk` command. Approving and signing have no non-interactive form: a passphrase has to be typed at a terminal or in the browser, so an agent can't script it. `init` adds a marked block to `AGENTS.md`, a stop hook and a pre-commit hook. The stop hook doesn't hold an agent on open flags, since only a person can settle those. The server is in [[server/index.js]].
