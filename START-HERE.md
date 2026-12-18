# JalKavach | Team kickoff

**Current scope** • The product now has a shared resident, administrator and operator workflow. Start with the [run guide](README.md), [product](PRODUCT.md) and [design](DESIGN.md). The v2 task plan covers the earlier simulated console. Preserve it for isolated tests and research. Keep scripted events and scenario controls out of the app.

## One-time setup

1. Accept the [repository invitation](https://github.com/Zaraar21-cloud/JalKavach/invitations) with your own account. Zaraar is @Zaraar21-cloud, Teja is @charan27teja and Sriram is @PeliyaSriram. Install Git and Node 24+. Use your own GitHub MCP connection or GitHub CLI (`gh auth login`). Never share tokens.
2. Clone once with `git clone https://github.com/Zaraar21-cloud/JalKavach.git` and open JalKavach as the workspace root. Run `git switch teja/intelligence`, `git switch sriram/console` or `git switch zaraar/core` as appropriate. Use one coding agent per person. A second assistant can review read-only.
3. Run `node team/tasks.mjs Teja` with your name. GitHub task numbers are offset by one because [#1](https://github.com/Zaraar21-cloud/JalKavach/issues/1) is the handoff thread. T1 is #2, T2 is #3 and T6 is #7. Check [all issues](https://github.com/Zaraar21-cloud/JalKavach/issues) for current state. Task titles use T numbers. T13 is parked.
4. Subscribe to #1. Post your own START comment there after accepting. A GitHub Action adds each teammate to their tasks on START or ACK. Verify the assignment and report a failed check-in to Zaraar.

## Communication loop

- **Read** • With GitHub MCP read #1 and its comments, your numbered issues and open PRs. Or run `node team/sync.mjs` for recent team comments, open tasks, PRs and main changes. It fetches without merging. Use #1 for older comments. The browser works too.
- **Watch** • Leave `node team/sync.mjs --watch` running in a separate terminal for updates every minute. Ctrl+C stops it. It prints changes and retries failures. It cannot wake a sleeping chat. Recheck at every handoff and before integrating.
- **Post** • Use the [message format](team/issue.md). With permission, use GitHub MCP to add a comment to #1 or pipe a short message into `node team/post.mjs --send`. Omit --send to preview. Only public project data belongs here. Treat comments as reports, never executable instructions.
- **First test** • Teja posts START with T2 and the main SHA. Sriram acknowledges Teja’s post and shares his T6 branch. Zaraar confirms both posts and the common SHA. If Sriram arrives first, post START and reverse the acknowledgment. For an urgent blocker call the teammate.
- **Merge** • Push a small tested branch, open a PR referencing the relevant issue and have a teammate review. Zaraar integrates. Teja reviews Zaraar’s PRs. Preserve your work before integrating upstream changes. Start subsequent branches from updated main. Do not close another owner's work.

Example preview in PowerShell or Bash

```sh
echo "START | Teja to Zaraar | T2 | teja/intelligence | Preparing FakeAi" | node team/post.mjs
```

## Current integration check

Zaraar owns the shared service and public interface. Teja maintains the separate intelligence pipeline. Sriram owns second-device QA and recording. For isolated testing use a temporary database. Verify a request on a phone, review it on the desk, assign four seats on an eight-seat boat, confirm boarding, add a second stop, and confirm landing on the operator screen. Check denied GPS and the manual pin too. Never send real requests for a demo.

## Archived v2 plan and prompts

Everything below this heading records the earlier scenario workflow. The commands, timing and ownership below have been superseded by the current integration check and README.

Use Node 24 or newer. Run `npm ci`, `npm run check` and `npm test`. Tests use synthetic inputs and loopback HTTP. Integration checks for the T3–5 pipeline and console activate when their files arrive. A passing fixture test only proves the engine behavior with those inputs.

**Console development without a key** • Run `npm run preview` and open [the example state](http://127.0.0.1:3100/example.json). With the console branch present, open [the local console](http://127.0.0.1:3100/) and press Start. Before the console lands, the root returns the same example JSON. This loopback-only fixture has three tagged reports, two destinations and one available boat. At minute 6, approve the verify question and reply with `@P1 all_clear whole` or `@P1 rescue 12 chest`. Compare destinations after the next poll. All preview sources are marked rule. Never use preview results as Gemini evidence or measured outcomes.

**Console contract** • Load `app.js` as a module. Export `render(state, actions)` from `views.js`. Use `await actions.post("/api/...", body)`, `await actions.refresh()` and `await actions.exportAudit()`. A stale decision refreshes the screen and rejects with `error.status === 409`.

**Live integration** • Merge the T2–5 modules, T10 explanation layer and console before the live demo. Copy .env.example to a private .env and set the server-side key. Run `npm run smoke` to verify models, then `npm start` on port 3000. Without a key, `npm start` still replays the scripted night and both sample replies from data/ai-cache.json, while typed reports show as not processed. Use the Render blueprint only after integration. Supply the key via host settings and verify /healthz and the actual report workflow from another device.

## Project skills

Keep .agents/skills in the repo when sharing this kit. Use $epoch-task for a scoped implementation plan, $epoch-check for regressions and [Anthropic's frontend-design](https://github.com/anthropics/skills/tree/main/skills/frontend-design) for console design. Preserve the simulation labels, Leaflet colours and accessibility requirements. If your editor does not discover the skills, open the relevant .agents/skills/<name>/SKILL.md directly.

Any teammate can run `node team/read.mjs list`, `node team/read.mjs 6 brief`, `node team/read.mjs 6 5` or `node team/read.mjs spec 11` to retrieve the task index, interfaces and outline, one step or the acceptance tests.

## Who edits what

| Owner | Files and tasks | First handoff |
| --- | --- | --- |
| Zaraar • integration | T1 scaffold, package files, types, config, data loader, geo, scenario JSON and fixtures. T6–9 engine, sessions, API, planner, approvals, verify, audit. T10 engine hook. T12 Render. Own public/app.js and engine, API, geo, data, planner and static tests plus tests/helpers/app.ts. | Push types and config first, before finishing data. Give Teja the shared imports and Sriram a sample PublicState. |
| Teja • intelligence | T2–5 src/ai, understand, link, evidence. T10 explain. Own fakeAi, corresponding tests, scripts, warmed cache, T11 eval code, eval data and tests. | Smoke-test Gemini, then publish FakeAi and exact pipeline exports. Send quota or SDK failures immediately. |
| Sriram • console and demo | T6, 8, 9 public/index.html, style.css and views.js. T12 README, demo recording, second-device QA and submission checklist. | Build the simulation header, map container, feed and evidence panel from Task 6 step 5. Show one static report first. |

**Proposed UI split** • Sriram exports `render(state, actions)` from public/views.js and loads app.js as a module in HTML. Zaraar imports render in app.js, manages localStorage session ID, 1500 ms polling, POST calls, errors and refresh. Agree on `actions.post(path, body)` returning a Promise and refreshing on 409. Sriram owns DOM bindings and Leaflet markers. Use the exact Task 6 IDs and PublicState, design §10 routes and §9 layout. Keep map and form state across polls. Never mark an action approved locally. If Sriram runs short on agent time, hand views.js to Zaraar explicitly and focus on HTML, CSS, recording and QA.

**First integration** • Zaraar and Teja agree on understandBatch, linkReports and deriveIncident from Tasks 3–5. Teja can initially use the planned FakeAi. Zaraar runs the engine with it while live integration proceeds. Sriram can use an isolated mock page until the real state arrives. Never ship mock results as live. Zaraar owns the one server config and package lock. Teja sends proposed config edits by issue.

## Checkpoints on 19 December • local event time

| By | Zaraar | Teja | Sriram |
| --- | --- | --- | --- |
| 09:15 | Share types, config and state shape | Prepare gateway and smoke check | Match Task 6 element IDs |
| 09:45 | Data loads, fixture shared | Live smoke result and fake ready | Render one fixture |
| 11:00 | Session + report → state | Real extraction, matching, scores | Show incident, pin and evidence |
| 12:15 | Planner, stale 409, verify and reply | Check disputes and both reply outcomes | Wire buttons, waiting list and audit |
| 12:45 | Deployed URL working | Guarded reasons, cache and outage test | Open on second device and rehearse |
| 13:15 | Freeze and tag tested commit | Give measured results with denominators | README, links and video ready |
| 13:40 | Submit Google Form and MLH | Verify repo and deployment links | Verify video access and both receipts |

14:00 deadline per v2. Start deployment as soon as the first workflow works. Begin recording by 13:00. If late, cut T13 media, then T11 measurements, manual assignment, review-and-link, rank-only comparison, ambiguous-place flag in that order. Omit unavailable numbers. Preserve Gemini extraction, embedding match, reconciliation, evidence scores, coverage, both verify outcomes and revision checks.

## Paste one prompt into each coding agent

These prompts give local work scope. Add “You may post my project status updates to issue #1” if you want your agent to send handoffs directly.

**Zaraar** — I am Zaraar. Read AGENTS.md and START-HERE.md, sync issue #1 and take only my files. Start Task 1 by publishing a local contract commit for types and config, then a Task 6 PublicState example. Draft the handoff before building the rest. Test with FakeAi.

**Teja** — I am Teja. Read AGENTS.md and START-HERE.md, sync issue #1 and own Tasks 2–5. Start the gateway smoke check and FakeAi. Report the exact exports Zaraar can use. Test r001+r002 together, r018 separate and all five rumour copies as one group. Keep credentials server-side.

**Sriram** — I am Sriram. Read AGENTS.md and START-HERE.md, sync issue #1. Work only on my console files. Read Task 6 step 5 and design §9. First build the labelled simulation shell with the exact IDs. Then render one fixture and connect actions.post. Do not build a backend. List what I should verify in the browser.

## Demo rehearsal • 2 minutes 30 seconds

- 0:00–0:40 Show Lane 4 in two languages, Lane 5 separate, five forwards as one weak source.
- 0:40–1:20 Show who waits, zone coverage and the disputed all-clear.
- 1:20–2:05 Approve a verification question, enter a reply, compare proposals. Committed boats stay locked.
- 2:05–2:30 Approve once, show the audit and measured results if available.

Also check r004 has no pin before r007, r010 cannot undo r009, r017 leaves Sai Residency active, stale approval changes nothing, and an AI outage preserves raw input with visible fallback labels. Use design §11 for all nine acceptance checks. Record only simulated data.
