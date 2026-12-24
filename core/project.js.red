## file
at: file
kind: overview purpose
concepts: files-are-the-truth
hash: 1f0562aa32dd

Reads `design/` into memory and never writes. It's cheap enough to do on every request, so nothing has to be kept in step with the disk. A file that can't be parsed is collected as an error for [[core/check.js]] rather than stopping everything. `contractHash` and `proposalHash` define what a signature on a section's rules, or on a proposal, actually covers ([[concept:signatures]]).
