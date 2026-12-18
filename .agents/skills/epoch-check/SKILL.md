---
name: epoch-check
description: Debug or verify EPOCH simulation regressions in matching, planning, approvals, session isolation and Gemini fallback.
---

Trace one failing input to the first incorrect state transition. Reproduce with FakeAi, deterministic timestamps and fresh sessions. Keep live API calls and cache writes out of tests.

Use `node team/read.mjs spec 11` and select the relevant proof.

- Linking and evidence: r001 and r002 together, r018 separate. Five rumour copies count once. r004 stays unplaced until r007. Late r010 cannot undo r009. Partial r017 leaves a dispute.
- Plans: compare zone coverage and the urgency exception. Replay both verification replies. Preserve committed boats.
- Actions: capture resource, incident revision and audit before double approval. Assert one success, a stale 409 and no second mutation. Verify an independent session stays unchanged.
- Outage: force gateway failure. Preserve raw reports, show source and last valid plan time. Check recovery.
- UI: verify polling preserves form input and selection. Confirm a stale action refreshes server state and never appears successful.

Run the affected test file with node --test, then npm test and npm run check when available. For fixes add a regression test and check it fails before the change. Report cause, before/after evidence and any unverified cases. A simulated pass cannot establish live Gemini behavior.
