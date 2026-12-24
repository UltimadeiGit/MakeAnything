## file
at: file
kind: overview invariant rationale
concepts: files-are-the-truth
hash: 18dfc4617a58

The concept graph. It's mounted once and stays on the page while nodes open beside it, so it keeps its pan, zoom and folds. It also keeps its elements between updates, and `sync` works out what's wanted and moves everything from where it is, so an interrupted animation just carries on to the new target.

Boxes and the camera animate separately, because a camera move that cancels a box's move leaves it stranded. Newcomers fan out of the group they were in, and only they make room: existing nodes move little, and if nothing came in, nothing moves. Folding restores the positions from before the unfold, so toggling a group doesn't make the layout creep. A dragged node is pinned in `design/layout.json`. Colours are from [[ui/lib.js]]; they were checked for colour blindness only as neighbours, so each box also says its kind in words.
