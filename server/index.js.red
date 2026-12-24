## file
at: file
kind: overview invariant pitfall
concepts: signatures files-are-the-truth
hash: ab12d133a6b1

The local server. It only listens on this machine and refuses other hosts and origins, so a website in another tab can't reach it. A private key stays in memory after someone types their passphrase, and only the tab that did so holds the token, which is never written down. That's what stops an agent signing by calling this API, including the one it starts itself ([[core/agent.js]]).

**It watches folders, not files.** Node's recursive watcher follows individual files, so it goes deaf to a file replaced by a rename, which is how [[core/store.js]] and many art tools save. Pages then went stale after the first upload, while the files themselves were right.
