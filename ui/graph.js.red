## file
at: file
kind: overview invariant rationale
concepts: files-are-the-truth
hash: 73028bb29ef6

The concept graph. It's mounted once and stays on the page while nodes open beside it, so it keeps its pan, zoom and folds. It also keeps its elements between updates, and `sync` works out what's wanted and moves everything from where it is, so an interrupted animation just carries on to the new target.

Boxes and the camera animate separately, because a camera move that cancels a box's move leaves it stranded. Newcomers come out of the group they were in, and leavers shrink back into it. Colours are from [[ui/lib.js]]; they were checked for colour blindness only as neighbours, so each box also says its kind in words.

## tree
at: 144-185
sym: function layout
kind: rationale runtime
hash: 81b5b60c7160

**A tree, left to right, along each node's first `part-of` link** (`parent` in [[server/index.js]]). It replaced a force layout seeded from hashes of ids, where a node's place meant nothing and a hundred points became a hairball. Each depth is a column, a subtree takes the height it needs, and a parent sits in the middle of its children. Left to right suits titles, which are wide.

- **A family of more than 12 leaves wraps into columns** inside a faint frame, with one line from the parent to the frame (`leads`). Thirty-six lines fanning out of one box were unreadable, and a single column of thirty-six is too tall to fit on screen at a readable size.
- **Loose nodes are grouped by kind** (`family`): a node with no parent and no children goes under a virtual `@kind/ID` node, which folds like any other and has no page. A project with no `part-of` links at all is then simply grouped by kind.
- **Only the tops of trees start unfolded.** What's folded is kept per project in local storage.
- **Nothing is stored.** The layout follows from what's folded, so folding back returns everything exactly, and `design/layout.json` (positions a person dragged) is no longer used. Dragging a box pans instead.

## links
at: 451-475
sym: function highlight
kind: rationale
hash: 2a872aeeb3d1

**Other links stay hidden** until you point at a node, or open one: then its links show, arcing clear of the tree's lines, and the way up to its root lights up. A switch shows them all. With every `relates` and `expresses` drawn at once, they crossed the whole tree ([[#tree]]) and drowned its shape. The open node comes from the route, through [[ui/app.js]].
