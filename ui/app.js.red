## file
at: file
kind: overview pitfall
concepts: files-are-the-truth
hash: 2afb7c8cd5d8

Routing, the split between the graph and a node, and live updates. Views load their own data, so a render that began earlier can finish later: only the newest counts, or navigating shows the wrong page. A page with unsaved typing is never redrawn, and that includes typing that began while a render was on its way. The graph is in [[ui/graph.js]]. Helpers are in [[ui/lib.js]].
