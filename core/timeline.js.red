## file
at: file
kind: overview rationale
concepts: files-are-the-truth
hash: 83209571a60f

The plan behind the Timeline tab ([[ui/views/timeline.js]]): `design/timeline.yaml`, read, checked and changed here so that the editor ([[core/ops.js]]), `mk check` ([[core/check.js]]) and the state the server sends ([[server/index.js]]) agree on one shape.

**One file, not a file per goal** as tasks are. The order of phases and of goals within a phase *is* the data (it's the priority), and keeping it in one list means a reorder is a small diff of moved lines, not an `order:` field rewritten in a dozen files. Plans are edited by few people at once, so the merge conflicts one file invites are rare. Nothing in it is signed: it's a plan, not a promise.

Reading order: `readTimeline` and `writeTimeline`, then `timelineProblems` for `mk check`, then `changes`, one function per thing the tab can do, and `changeTimeline`, which runs one on the file.

## changes
at: 111-173
sym: export const changes = {
kind: invariant pitfall
hash: b5df0d85b05d

Each change works on a plan in memory and throws `TimelineError` for anything a person should be told; [[core/ops.js#file]] turns that into an `OpError`, which the editor shows as a toast.

- **Ids are never reused.** A phase's id is its title as a slug (`january`), which keeps the file readable; a second "January" gets a random suffix. Goals get `g-` and six hex digits from [[core/format.js]].
- **`removePhase` refuses a phase with goals in it**, so a slip of the mouse can't delete a month of work. Moving or removing the goals first is deliberate.
- **`updateGoal` stamps `done:` with the day** a goal became done, and drops it if it goes back to `todo` or `doing`. A goal already done keeps its first date.
- **`moveGoal` clamps the index**, so dropping past the end of a column puts it last, and an index from a stale page can't throw.

## change-timeline
at: 175-181
sym: export function changeTimeline
kind: invariant rationale
hash: f4499499b172

Reads the file, makes one change, writes it. The file is read again for **every** change, never cached between them, so an agent's hand edit that lands between two clicks in the editor is kept: `timeline: a change made in the meantime is kept` in `test/timeline.test.js` tests it. Rewriting loses comments in the file except the header it puts back, which is the price of writing it with [[core/format.js]]'s YAML.

## problems
at: 33-74
sym: export function timelineProblems
kind: rationale
hash: a30281b5358e
up: 5b342955

What `mk check` reports. **Errors** are what makes the file unusable or ambiguous: YAML that doesn't parse, no `phases` list, an id used twice, a status that isn't `todo`, `doing` or `done`, a date that isn't `YYYY-MM-DD`. **Warnings** are about what it points to or how it reads: a goal `about` a node that doesn't exist (nodes are renamed and deleted, as tasks' `about` is warned of too), and a phase that ends before the one above it. The track in [[ui/views/timeline.js#track]] still draws that, just out of order.
