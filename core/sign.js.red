## file
at: file
kind: overview invariant
concepts: signatures
hash: 02256cc2db44

Keys and signatures. A seal signs the object's id, a hash of its exact content, the signer and the time, so it can't be moved onto anything else. Verifying needs only public keys, so CI holds no secret. Keys are compared by their base64 alone (`sameKey`), because a PEM rarely survives an environment variable intact, above all on Windows. The first owner signs for themselves, which is why their key has to be pinned outside the repo in `MAKEANYTHING_ROOT_KEY`: otherwise an agent could replace the roster and its root together. Revoking a key keeps what it signed earlier.

`_file` is added to seals when they're loaded, so it has to be left out when verifying. Forgetting that made every signature fail.
