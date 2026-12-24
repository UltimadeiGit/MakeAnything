## file
at: file
kind: overview invariant
concepts: judged-not-proved signatures
hash: 93a0844bc0a7

One pull request for a review, holding both RED's notes and the flags, and nothing else. As in RED's `notes.yml`, the job with the agent's key can only read, and the job that can write has no key and runs no agent. `propose` checks every path in the patch and refuses anything else, whatever the agent did in its job. The workflow is in `templates/workflow.yml`, and [[core/cli.js]] writes it.
