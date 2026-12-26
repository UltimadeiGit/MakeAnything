## file
at: file
kind: overview
concepts: files-are-the-truth
hash: 473162de3834
up: 4b97dc3c

The Timeline tab: a summary with a ring and the next milestone, a **track** of phases against the calendar, and a **board** with a column per phase and a card per goal. Its data is `state.data.timeline`, from [[server/index.js]], and every change is one call to the `timeline` op ([[core/ops.js#file]], [[core/timeline.js#changes]]).

Reading order: `track` (where phases sit), the pieces (`statusButton`, `goalCard`, `phaseColumn`), `dropZone` for dragging, then `draw` and the view's `refresh`, which make changes move instead of blink.

## track
at: 31-52
sym: function track
kind: rationale pitfall
hash: 2809dc1cf4d3

**Drawn to scale only when every phase has a date.** One undated phase would need a made-up length, and a made-up length on a calendar reads as a promise, so then the phases share the track evenly and there is no "today". A phase spans from the end of the one before (or `start:`, or a month before its end) to its own end. A **milestone** is a point, drawn as a diamond, and doesn't take up track.

## drag
at: 167-188
sym: function dropZone
kind: runtime
hash: 2f3b1148e965

HTML drag and drop: `dragover` moves a thin marker to where the card would land, from the pointer's height against the middle of each card. On `drop` the card is moved in the page at once, with the same FLIP animation as any change, and then the op is sent. When the file comes back, `draw` finds it already in place, so nothing jumps ([[#draw]]). Alt and the arrow keys do the same from the keyboard, in `goalCard`.

## draw
at: 367-401
sym: function draw(
kind: runtime invariant rationale
concepts: files-are-the-truth
hash: a690dadd41e9

**Changes move into place, whoever made them.** [[ui/app.js]] calls `refresh` after every change to the files, not `render`, so the page is patched, not replaced. `draw` remembers where every card and column was, builds the board again, and animates each from its old place to its new one (FLIP). New cards fade in, progress bars and the ring slide from their old values (`carryFills`), and a goal that has just become done gets a burst. So an agent editing `design/timeline.yaml` by hand is seen doing it.

- **Typing is never thrown away.** Inputs with text in them carry `data-dirty`, and `refresh` draws nothing while one exists, as [[ui/app.js]] does for other views.
- **The keyboard stays where it was** across a redraw (`focusKey`), and `refocus` moves it somewhere new, such as a goal that was just moved. `refocus` is only used up once its target is on the page: the file watcher's reload can arrive before the op's own, and a redraw with the old data would otherwise spend it. So goals can be typed one after another, and moved with Alt and the arrows, without the mouse.
- With reduced motion asked for, nothing animates.
