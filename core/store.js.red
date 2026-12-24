## file
at: file
kind: overview rationale
concepts: files-are-the-truth
hash: 8d1010936e66

All file access, with every path kept inside the repo. Writes go to the side and are renamed, so a watcher or an agent never reads half a file. That same rename is why [[server/index.js]] has to watch folders rather than files.
