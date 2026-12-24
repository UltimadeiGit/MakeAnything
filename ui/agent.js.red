## file
at: file
kind: overview pitfall
concepts: agent-beside-you
hash: 04c1af2c0d77

The floating window. `view` gathers what's on screen when a message is sent. A selection collapses when you click into this window to ask about it, so selection changes are ignored from the moment the pointer goes down here. Drafts are found by the `data-dirty` mark that also protects them from redraws ([[ui/app.js]]). Streaming redraws at most once a frame.
