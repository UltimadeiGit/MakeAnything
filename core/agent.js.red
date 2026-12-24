## file
at: file
kind: overview invariant pitfall
concepts: agent-beside-you
hash: a48d0702b12d

The chat behind the floating window, one run at a time. `describe` builds what the agent is told, and it's the same text the window's "What it sees" shows, so the two can't disagree. Edits are found by comparing the design's text files with a snapshot from the last turn, which catches a person, an agent or an art tool alike. The snapshot is taken again at each turn, so nothing is reported twice.

Who did something is worked out from timing: a file changing within moments of an editor operation was the person, during a run it was the agent, and otherwise something outside. So a person editing by hand during a run is attributed to the agent. It's a hint for the agent's benefit, and nothing relies on it.

`claudeEvent` is apart so that it can be tested with the CLI's real output. Streaming text and the final message repeat each other, which is what `memo.streamed` is for. Runners other than `claude-code` and `command` answer in one go and can't edit, through [[core/runners.js]].

`claudeArgs` is the one place the shell switch takes effect. The real CLI's own report confirms that `Bash` is gone with it off, including when resuming a session. On, it has to skip permission prompts, because nobody is at a terminal to answer them. Turning it off stops a run in progress, because that process still has its shell.

`finish` keeps a design change waiting for its code apart from a real problem, because the first is the normal next step after any edit.
