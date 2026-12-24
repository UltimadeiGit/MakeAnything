## file
at: file
kind: overview purpose
concepts: files-are-the-truth
hash: d51f19aa9206

A PNG and its manifest entry are one asset: DNGN's `src/art.rs` won't load a strip with no entry, and a new layout needs a new frame width. So this validates the pair, and `upload` updates both in one operation. Loaded by [[core/handlers.js]].
