# NeeruSignal v2: design for the merged framework

**Statement 4.3, Flood Night: Who Gets Help First?** Domain 4, AI for Smart Cities and Urban Development. Epoch Zero, MIC Club SNIST, 19 December 2026.

The original framework PDF is an offline reference. This specification and the numbered plan contain the implementation rules. Use START-HERE.md for the three-person split.

## 1. Corrections and additions to the framework

The framework is sound. These are the places where it was wrong, silent or risky, and what this design does about each.

| # | Issue in the framework | What this design does |
|---|---|---|
| 1 | The delivery table (p. 10) spans 8 hours and ends at the 2:00 PM deadline. If building starts at 9:00 AM, only 5 hours exist. | Section 14 gives clock-time gates for 9:00 to 14:00 in the same order. If you can start earlier, keep the order and spread the gates. |
| 2 | Reliability never affects who gets a boat. Urgency bands use danger, vulnerable groups and waiting time only (p. 6), so a forwarded rumour of "hundreds missing" would sit in the top band and take a boat before confirmed cases. | Each incident gets an evidence tier from its best report score. Weak-evidence incidents are planned last and always get a verify question (section 6.3). |
| 3 | Strict urgency bands let one large incident absorb every boat, which the statement's Level Up warns against. | Coverage first: every supported incident gets a first resource before any incident gets a second (section 6.3). |
| 4 | The rubric (p. 5) leaves three things undefined: what counts as a "specific location", what counts as an explicit time, and how per-report scores drive an incident-level decision. | Section 5.2 defines each factor as a rule code can check, and section 5.3 defines evidence groups and tiers. |
| 5 | "Give each visitor an isolated simulation" (p. 8) with a background loop per visitor would multiply Gemini calls on a free key. | Sessions advance only when polled, share one cache and one rate budget, and are capped (section 7.4). Each visitor may type at most 15 live messages. |
| 6 | Reconcile (p. 4) adds a Gemini call for every matched report. | Identical or near-identical text is marked a copy by rule with no AI call. Every other match costs one small cached call, with a rule-based fallback (section 4.3). |
| 7 | The demo depends on typing a reply live (p. 10). If the quota is exhausted at that moment, the centrepiece fails. | Two sample-reply buttons use answers warmed into the cache. A typed reply still goes to live Gemini. |
| 8 | "Export the audit log before reset or restart" (p. 3). A free host restarts without warning. | An Export button downloads the log at any time. The README says state is in memory. |
| 9 | The framework marks the Decision API call as optional. | It is left out. Reconcile already answers "same event or not", and one fewer API surface means one fewer thing to break. |
| 10 | "Reject unsupported figures" (p. 4) has no test. | Every number in a Gemini-written reason must appear in the fact sheet it was given, or the rule-based reason is shown (section 4.3). |

## 2. The idea in brief

One duty officer has three boats, two teams and a stream of conflicting reports. NeeruSignal is a single console with two queues:

1. **Respond:** which resource to send where, with the area it leaves waiting.
2. **Verify:** the question most likely to change an assignment, drafted in the reporter's language.

When evidence changes, NeeruSignal **reassesses**: it shows the old and new reasons side by side and keeps every approved assignment locked. Gemini interprets the evidence. The officer authorises every action. Everything is simulated.

## 3. Architecture

One TypeScript service runs the simulation, calls Gemini and serves the console.

| # | Stage | What it does |
|---|---|---|
| 1 | Intake | Stores the original text, channel, sender code and both timestamps |
| 2 | Gemini gateway | Extracts claims, matches places, proposes evidence links |
| 3 | Evidence record | Keeps every source; flags copies, conflicts and missing facts |
| 4 | Planning engine | Compares feasible allocations and ranks useful questions |
| 5 | Officer review | Inspect evidence, change a proposal, or authorise a simulated action |
| 6 | Audit and feedback | Records the decision; a reply or field update starts a new revision |

Stack: Node.js 24, TypeScript run directly by Node, Express 5, Zod 4, `@google/genai` 3.11, Leaflet 1.9. A static console, one in-memory simulation per visitor, synthetic data from JSON.

## 4. Gemini integration

### 4.1 Five Gemini tasks, each checked by code

| Stage | Gemini task | Application check |
|---|---|---|
| Read | Extract need, headcount, vulnerable groups, water level, first-hand or forwarded, checkable detail, observation time and all-clear scope from Telugu, Hindi, English or mixed text | One result per report id. Unstated values stay unknown. The original wording is kept. |
| Locate | Choose a known place id or none, extract the landmark phrase, suggest a clarifying question | The phrase must match that place's name or aliases. Flags: ambiguous place, GPS conflict, sender reporting elsewhere. |
| Match | Gemini embeddings find similar reports across languages | Filter by distance and time first. |
| Reconcile | Classify the new report against the incident: copy, independent, update, contradiction or unrelated | The related report id must belong to the candidate incident and the quoted basis must not be empty. Different headcounts stay separate claims. |
| Explain | Describe the allocation trade-off; draft one question in the reporter's language with an English translation | Works from a fixed fact sheet. A reason containing a number that is not in the fact sheet is replaced by the rule-based reason. |

### 4.2 Models and API

Checked against Google's Gemini API documentation on 18 December 2026. Task 2 confirms each call against the live API.

| Purpose | Model id | Call |
|---|---|---|
| Read, Locate, Reconcile, Explain | `gemini-4-hydrogen`, then `gemini-3.5-flash-lite`, then `gemini-3.1-flash-lite` when the one before is rate-limited | `ai.interactions.create({ model, input, system_instruction, generation_config: { thinking_level: "low" }, response_format: { type: "text", mime_type: "application/json", schema }, store: false })`, answer in `interaction.output_text` |
| Match | `gemini-embedding-001` | `ai.models.embedContent({ model, contents: texts, config: { taskType: "SEMANTIC_SIMILARITY", outputDimensionality: 768 } })`, vectors in `response.embeddings[i].values` |

The key is read from `GEMINI_API_KEY` on the server only. Model ids are configurable through `GEMINI_MODELS`. Schemas use strings, integers, booleans, arrays and enums only; "not stated" is a sentinel value that code converts to null. Free-tier request limits are not published in the docs and must be read at `aistudio.google.com/rate-limit`.

### 4.3 Prompts and checks

**Read and Locate (one call, system instruction used as written):**

> You are the intake analyst in a city flood control room. You receive citizen reports sent during a flood, written or transcribed in Telugu, Hindi, English or a mix, often in Latin script. For each report, extract only what the report itself says. Never invent a place, a number of people or a water level.
> 1. `place_id` must be an id from the gazetteer, chosen only when the report names that place or one of its aliases. Otherwise use `none`. Put the reporter's own place words in `location_text`.
> 2. When `place_id` is `none`, write `ask_back`: one short question in the reporter's own language asking for their area and the nearest landmark. Otherwise leave it empty.
> 3. `people_count` is the number of people needing help when stated, otherwise -1.
> 4. `water_level` is one of none, ankle, knee, waist, chest, roof, mapped from the reporter's words, or `unknown`.
> 5. `firsthand` is true only when the reporter is at the scene or speaks about their own household. `forwarded` is true when the message is passed on from someone else, even if its wording is first-person.
> 6. `checkable_detail` is true when the report names a concrete need, group or condition that another source could confirm.
> 7. `observed_minutes_ago` is how long before sending the reporter saw this, when they say so, otherwise -1.
> 8. `need_type` is one of rescue, medical, evacuation, supplies, info, all_clear. Use `all_clear` when the report says danger has passed, and `info` when it asks for nothing or is not about the flood.
> 9. For an all-clear, `all_clear_scope` is `whole_incident` when it says everyone is safe, `household` when it speaks only for the reporter's own family, and `unclear` otherwise. For other reports use `not_applicable`.
> 10. `vulnerable` is true when the report mentions elderly people, children, disabled, pregnant or injured people.
> 11. `english_summary` is one plain English sentence of at most 25 words saying who needs what and where.
> Return exactly one item for each report, with the same `report_id`.

Input: `{ "gazetteer": [{ "id", "name", "aliases" }], "reports": [{ "report_id", "channel", "text" }] }`.

**Reconcile (one call per matched report, system instruction):**

> You compare a new flood report with earlier reports that may describe the same event at the same spot. For each item choose one relation. copy: the same message forwarded or repeated, adding no new observation. independent: a different observer describing the same event. update: newer information about the same event, such as a changed water level, a new headcount or an all-clear. contradiction: it disagrees with the earlier reports about a fact of the same event. unrelated: a different household, building or event. Set `related_report_id` to the earlier report it relates to most. In `basis`, quote the words that justify your choice, at most 20 words. If you are not sure the event is the same, answer unrelated.

**Explain (system instruction):**

> You write for a flood control officer. For each proposal write `reason`: at most 40 English words that name the facts behind it and what it leaves waiting. Use only facts and numbers from the fact sheet. For a verify proposal also write `question_local`, one question of at most 25 words in the given language that would settle the open fact, and `question_en`, its English translation. Otherwise leave both empty.

### 4.4 Keeping the demonstration dependable

- **Capability check first.** `npm run smoke` tests structured extraction and embeddings with the event key before anything is built on them.
- **Replay separate from live input.** Up to 8 reports per Read call. Scripted results are cached per item, keyed by model, prompt version and input. Every AI-derived item is labelled `live`, `cache`, `fallback` or `rule`, and the console shows the label. A judge-typed report always goes through the live gateway.
- **Bounded retries.** 3 attempts per model with backoff, then the next model, then a clear failure.
- **Outage behaviour.** Failed reports stay in the feed as "Not processed". Uncertain merges pause and wait for officer review. The last valid plan stays on screen with its time.
- **Budget.** One shared rate budget (8 calls a minute by default) and at most 15 typed messages per visitor.

### 4.5 Proof of functional AI

Selecting any report opens its trace: the raw message, the fields Gemini extracted, the incident link with its relation and quoted basis, its evidence score, and the proposal it changed.

### 4.6 Thirty-second explanation for the judges

"Gemini does five jobs and code checks each one. It reads every message, in Telugu, Hindi, English or a mix, into structured facts. It picks a place only from our known list, and code checks the reporter's words against that place. Its embeddings find similar reports across languages. It then classifies each match as a copy, an independent observation, an update or a contradiction, which is what stops five forwards of one rumour counting as five witnesses. Finally it explains each proposal and drafts the one question that could change the plan, in the reporter's language. Scores and boat allocation are plain code, so the officer can audit every number."

## 5. Evidence and uncertainty

### 5.1 Three separate signals

- **Urgency:** how dangerous the reported situation is.
- **Reliability:** how well a report's claim is supported.
- **Location confidence:** `exact` (GPS or a named landmark), `area` (only a locality is named), or `unknown`.

### 5.2 Reliability score for each report (0 to 100)

A report that could not be analysed has no score.

| Factor | Points | Rule |
|---|---|---|
| Direct observation | 25 | `firsthand` is true and `forwarded` is false |
| Specific location | 20 | The report itself gives an exact location: GPS, or a named place of kind `landmark`. A locality name, sender history or a linked reply does not count. |
| Time of observation | 15 | The report states when it was observed |
| Checkable detail | 15 | `checkable_detail` is true and at least one of headcount, water level or vulnerable group was extracted |
| Independent support | 25 | The incident has at least two evidence groups making the same kind of claim (need, or all-clear) |

The framework's worked example holds: a direct witness who names the building and describes a trapped group scores 25 + 20 + 15 = 60. This is an evidence score, not a probability.

### 5.3 Evidence groups and tiers

- Reports from the same sender, and reports linked as a copy of one another, form one **evidence group**. Five forwards of one post are one group.
- An incident's **evidence tier** comes from the best score among its need reports: **strong** 60 and above, **moderate** 35 to 59, **weak** below 35.

### 5.4 Claims and disputes

- **Headcount.** One count per evidence group (from its best-scored report). The supported range is the largest set of counts in which the highest is at most 1.5 times the lowest; ties go to the set holding the best-scored report. Other counts are listed as disputed. Counts 12, 13, 14 and 150 give a supported range of 12 to 14 and a disputed claim of 150. Counts are never added or averaged. A count given in a recorded callback reply replaces the range.
- **Water level.** Two need reports within 20 minutes whose levels differ by two steps or more are a dispute.
- **Time.** Reports are ordered by observation time when stated, otherwise sent time, then by arrival. A report that arrives 10 minutes or more after that time is marked late and cannot overwrite newer information.
- **Location.** A report with no place stays in Needs location. Sender history is shown only as a suggestion the officer can accept. A later message from the same sender within 30 minutes that names a place is a linked reply: it places the earlier report and the link is shown.

### 5.5 An all-clear is a claim

Only all-clears at least as recent as the newest need report count. The incident's resolution is:

| Resolution | When | Effect |
|---|---|---|
| none | No such all-clear | Planned normally |
| claimed | An all-clear exists but is unverified: from a different sender, or of household or unclear scope | Still planned as needing help. A resolution dispute is shown and a verify question is raised. |
| confirmed | A whole-incident all-clear from a sender who reported the need, or given as a recorded callback reply | No longer planned. A close proposal is raised. |
| closed | The officer approved the close proposal | Its units are released, with an audit entry for each |

A household all-clear never reduces the need. A callback reply saying people still need help settles the dispute and its headcount stands. A gauge reading is shown as context and never settles a dispute.

## 6. Resource planning

### 6.1 Feasibility

- Approved assignments are locked. A dispatched resource is never proposed, moved or released in the background.
- A resource is free when its status is available and its `available_from` time has passed.
- Water at waist or deeper needs a boat. Shallower or unknown water takes a team first, and a boat when no team is free.
- An incident with no place cannot be a destination.
- Travel time in minutes = distance in km ÷ speed × 60, rounded. Boats 8 km/h, teams 15 km/h.

### 6.2 Urgency and bands

Water steps: none 0, ankle 1, knee 2, waist 3, chest 4, roof 5.

| Part | Points |
|---|---|
| Water level | none 0, ankle 5, knee 12, waist 22, chest 32, roof 40, unknown 15 |
| Need | rescue 25, medical 25, evacuation 15, supplies 5, info 0 |
| People | the top of the supported range, or 4 when unknown, at most 20 |
| Vulnerable people | +15 |
| Waiting | +1 for every 5 minutes with no resource dispatched, at most +10 |

Urgency is the sum, at most 100. Bands: **critical** 70 and above, **high** 45 to 69, **moderate** below 45. Outstanding need = people − capacity already dispatched.

### 6.3 Building the plan

Eligible incidents have a place, a need other than info, resolution none or claimed, and outstanding need above zero.

1. **First resource.** Strong and moderate incidents, band by band from critical down. Within a band, choose the next incident by: its zone has no resource yet, then higher urgency, then larger outstanding need, then shorter travel time, then earlier first report. Give it the nearest suitable free resource.
2. **Top-up.** If resources remain, the same incidents with need still outstanding, band by band, largest need first.
3. **Unverified.** If resources still remain, weak-evidence incidents in the critical and high bands, highest urgency first, one resource each, marked "unverified: verify first".

Every eligible incident left with outstanding need is listed as waiting with a reason: no suitable resource free, lower band than the cases served, held until verified, or N people still without a seat.

The framework's example (p. 6) holds: with three boats and cases A 92, B 89, C 87 in Moosarambagh and D 85 in Malakpet, the plan serves A, B and D and reaches 2 of 2 zones; C waits.

### 6.4 Showing the trade-off

The planner also runs **rank only** (the same passes without the zone preference). When the two plans differ, the console shows one line, for example "Zone-aware plan reaches 2 of 2 zones; C waits. Rank only would serve C and leave Malakpet uncovered." A third strategy, **first come first served**, exists only for the measurement in section 12.

### 6.5 Which question to ask

- A verify question is raised for an incident with a resolution dispute, a headcount dispute, or weak evidence in the critical or high band. At most one open question per incident.
- For each candidate the planner runs twice: once as if the need were confirmed, once as if the incident were resolved. If any *other* incident would receive more or fewer resources, the question **changes the plan**.
- Questions that change the plan come first, then higher urgency. Each shows both outcomes, for example "If confirmed: Boat 3 to Lane 4. If resolved: Boat 3 to Depot."

The framework's worked example (p. 7) holds: with two boats committed, Lane 4 (12 people, unverified all-clear) and Depot (8 people) both waiting, the question about Lane 4 changes where Boat 3 goes.

## 7. Officer actions

### 7.1 Proposals and revisions

- An incident's **revision** rises whenever its facts change materially: need, water level, headcount range or disputes, resolution, number of evidence groups, or place. A new copy does not change it.
- A proposal id contains the incident revision, for example `respond:INC-2:boat-3@4`. When the revision changes, the old id is dead: the console drops the old button, and the server answers 409 to it.
- Kinds: `respond` (send a resource), `verify` (ask a question), `close` (confirm an incident is resolved).

### 7.2 What the server enforces

| Control | Rule |
|---|---|
| Approve | The session, proposal id, incident revision and resource availability must all match. A repeated or outdated approval changes nothing and returns 409. |
| Reject | Saved with its reason and revision. The same pairing is not proposed again until the incident's revision changes. |
| Assign by hand | The officer may send any free, suitable resource to any open incident. Feasibility is rechecked and the note is saved. |
| Verify | The question must be approved before a reply can be recorded. The reply is linked to the question and the incident. Unanswered questions stay visible. |
| Close | A separate approval. Closing releases that incident's units and writes an audit entry for each. |

### 7.3 Reassessment

After every step or officer action that changes the pending plan, NeeruSignal stores a plan change: the cause, and the proposals before and after with their reasons. The console shows the last five side by side.

### 7.4 Sessions

- Each browser gets its own simulation, identified by a random id it stores and sends in the `x-session-id` header.
- A session advances only when its console polls, so idle sessions cost nothing.
- At most 40 sessions are kept; one idle for 30 minutes is dropped.
- All sessions share the Gemini cache and rate budget.

### 7.5 Audit

Every approval, rejection, hand assignment, placement, link, reply, closure and release is recorded with simulated time, wall-clock time, target, incident revision, evidence ids and note. Export downloads the log as JSON.

## 8. Simulated data

All data is invented. Senders are codes such as `c-07`.

- **Gazetteer:** at least 16 places in four zones along the Musi river in Hyderabad (Chaderghat, Malakpet, Moosarambagh, Amberpet), each a `landmark` or a `locality`, with aliases. Coordinates are approximate and should be checked on openstreetmap.org. A locality's point is at least 0.5 km from every landmark.
- **Resources:** Boats 1 and 2 and Team 1 at Depot A (Chaderghat). Boat 3 and Team 2 at Depot B (Amberpet). Boats carry 8, teams 15. Boat 3 is away on an earlier run and becomes available at minute 28.
- **Gauges:** one per zone. Malakpet's goes offline at minute 10 and is labelled unavailable.
- **Scenario:** 24 reports over 40 simulated minutes.

| Id | Sent | Channel, sender | Content (sample wording) | What it shows |
|---|---|---|---|---|
| r019, r020 | 00:02, 00:03 | Call c-50; app with GPS a-09 | Chaderghat riverside huts, 10 people, waist-deep | First boat proposal |
| r021, r022 | 00:04, 00:05 | Field f-02; call c-61 | Amberpet government school shelter, 15 people with children, chest-deep | Critical band; second boat |
| r003 | 00:06 | Social s-90 | "BREAKING!!! Entire Amberpet under 10 feet water, hundreds missing, share max!!!" | Rumour |
| r012 to r015 | 00:07 to 00:11 | s-91, w-40, w-41, s-92 | The same post, forwarded | One evidence group; no support; weak tier |
| r004 | 00:08 | SMS m-33 | "Help. My grandmother cannot walk and water is at our door. 8 of us are stuck." | No location; ask-back |
| r005, r006 | 00:10, 00:12 | App with GPS a-02; call c-19 | Shanti old-age home near Chaderghat bridge, 20 residents, knee-deep | Vulnerable; teams, not boats |
| r023 | 00:13 | SMS m-70 | "At 12:05 am water entered the ground floor of the riverside huts in Chaderghat." | Explicit observation time |
| r007 | 00:14 | SMS m-33 | "We are in Malakpet, behind the bus depot." | Linked reply places r004 |
| r011 | 00:16 | Field f-01 | "Field unit 1: Malakpet bus depot back lane waist deep, about 8 people including an elderly woman need evacuation." | Independent support; no boat free, so it waits |
| r001 | 00:18 | WhatsApp w-11 | "Moosarambagh lane 4 lo neellu intloki vachesayi. 3 families terrace meeda unnaru. Please boat pampandi." | Telugu and English |
| r002 | 00:20 | Call c-07 | "Moosarambagh lane number 4 se bol raha hoon, chhat par 12 log phanse hain, paani seene tak hai, jaldi boat bhejo." | Hindi; same incident as r001 |
| r018 | 00:21 | Call c-23 | "Moosarambagh lane 5, 3 people on the roof of the corner house, water chest high." | Nearby but a different event; stays separate |
| r016 | 00:22 | Call c-30 | "Sai Residency Moosarambagh ground floor, 5 of us trapped, water waist high." | Sets up partial resolution |
| r008 | 00:24 | WhatsApp w-11 | "3rd time I am messaging!! Lane 4 Moosarambagh, still no boat!" | Same sender; same evidence group |
| r017 | 00:26 | WhatsApp w-52 | "Sai Residency second floor, my family is safe, we do not need help." | Household all-clear; the incident stays active |
| r009 | 00:30 | Call c-41 | "Moosarambagh lane 4, water has gone down now, the families came down, we are fine." | Unverified all-clear; verify question |
| r010 | sent 00:05, received 00:35 | SMS m-52 | "Lane 4 Moosarambagh, children stuck on roof, water chest high." | Late; cannot overwrite the all-clear |
| r024 | 00:15 | SMS m-80 | "Hello, is this helpline working?" | Off-topic; no incident |

Two sample replies for the Lane 4 question are also warmed into the cache: "Abhi bhi 12 log chhat par hain, boat nahi aayi." (still 12 on the roof) and "Sab log neeche aa gaye hain, 12 ke 12 safe hain." (all 12 are down and safe). A Telugu or Hindi speaker on the team should correct the sample wording.

At minute 28, Boat 3 becomes free with Lane 4 and Depot both waiting. At minute 30 the all-clear arrives. That is the framework's page 7 situation.

## 9. Officer console

One page, no login, every action labelled as simulated.

- **Top bar:** simulated clock; Start, Pause, Reset; resources free; Gemini status (live, cached, fallback counts, model, a warning when degraded, and the time of the last valid plan).
- **Report feed (left):** channel, time, original text, English summary, score or "pending", late and review tags, and the label live, cache or fallback.
- **Situation map (centre):** incidents and resources. Reports with no place are listed beside the map, never pinned.
- **Decisions (right):** the Verify queue, then the Respond queue, then waiting incidents with reasons, the trade-off line and the Needs location tray.
- **Tabs (bottom):** Incident evidence (the trace in section 4.5, claims, disputes), Proposal changes (before and after), Resource status, Audit log with Export.
- **Add a report:** a text box for any language.

Selecting a report, a marker or a proposal opens the same incident.

## 10. Server API

Every `/api` route needs the `x-session-id` header.

| Method and path | Purpose |
|---|---|
| `GET /api/state` | Everything the console shows; also advances this session |
| `POST /api/scenario/start`, `/pause`, `/resume`, `/reset` | Replay controls |
| `POST /api/reports` | Add a report: `{ text, channel?, sender_id? }`, text 1 to 500 characters |
| `POST /api/proposals/:id/approve`, `/reject` | Officer decision; reject takes `{ note }` |
| `POST /api/assign` | Assign by hand: `{ resource_id, incident_id, note }` |
| `POST /api/questions/:id/reply` | Record a callback reply: `{ text }` |
| `POST /api/unplaced/:reportId/place` | Set a place: `{ place_id }` |
| `POST /api/reports/:id/link` | Merge a report held for review: `{ incident_id }` |
| `GET /api/audit/export` | The audit log as JSON |
| `GET /healthz` | Health check |

## 11. Acceptance tests

The framework's nine tests (p. 9), each automated in the plan.

| Challenge | Pass condition | Plan task |
|---|---|---|
| Cross-language match | r001 and r002 form one incident holding both originals; r018 stays separate | 4, 6 |
| Forwarded rumour | Five senders, one evidence group, no independent support | 4, 5 |
| Missing location | No pin for r004 until r007 places it; the link is shown | 6 |
| Time conflict | r010 is flagged late and does not undo r009 | 5 |
| Partial resolution | After r017, Sai Residency is still active with a resolution dispute | 5 |
| Zone coverage | The p. 6 example, then a raised urgency, with the exception explained | 7 |
| Verification reply | Both replies on p. 7; committed boats stay locked | 9 |
| Stale approval | One assignment succeeds; the stale request changes nothing | 8 |
| AI outage | Raw reports kept, failures flagged, cached, live and fallback labelled | 6, 10 |

## 12. Measuring impact

`npm run eval` prints a table for the README. It reports observed numbers only, with denominators.

- **Matching,** on a separate labelled set of 20 unseen reports (`data/eval.json`): false merges out of system-merged pairs, and missed duplicates out of true duplicate pairs.
- **Planning,** on the scripted night's incidents at minute 28 with the same resources: urgent zones reached and urgent cases waiting under first come first served and under the zone-aware plan.
- **Safety invariants,** over a full replay: double assignments (must be 0) and actions without approval (must be 0).

## 13. Scope

**Core:** sections 3 to 11.

**Cut in this order if time runs short:** voice and photo intake, the measurement script, assign by hand, review-and-link for uncertain merges, the rank-only trade-off line, the ambiguous-place flag. **Never cut:** Read and Locate, embedding match, Reconcile, per-report scores, coverage-first planning, the verify question with its two outcomes, revision-checked approval.

**Out of scope:** flood prediction, road routing, a database, logins, real messaging integrations, a mobile app. A real emergency system would need independent validation.

## 14. Schedule

The order follows the framework's checkpoints. Times assume building starts at 9:00 on 19 December.

| By | Gate | Plan tasks |
|---|---|---|
| 09:45 | Record shapes agreed, data loads, Gemini key passes a live check | 1, 2 |
| 11:00 | One complete workflow: type a report, see Gemini's fields, see the scored incident on the map | 3, 4, 5, 6 |
| 12:15 | Coverage plan, approve with revision check, verify and reply change a proposal | 7, 8, 9 |
| 12:45 | Gemini reasons, failure cases, deployed and tested on a second device | 10, 12 |
| 13:15 | Feature freeze. Measured outcomes in the README. Demo recorded. | 11, 12 |
| 13:40 | Google Form and MLH portal submitted | 12 |
| 14:00 | Deadline | |

With two people: one owns Gemini and evidence (Tasks 2, 3, 4, 5, 10), the other owns the data, server, console and planner (Tasks 1, 6, 7), and both pair on the approval and verify flow (Tasks 8, 9).

## 15. Submission pack

- [ ] Domain, statement and approach
- [ ] Solution description with AI models and why
- [ ] Public GitHub repo with README (stack, setup, Gemini section, measured outcomes)
- [ ] Deployed link, opened from a second device, no login
- [ ] Demo video, 2 to 3 minutes, YouTube unlisted or Drive with open access
- [ ] Google Form and MLH portal, both, by 13:40

**Draft, theme and approach:** "Domain 4, statement 4.3, Flood Night. NeeruSignal is a console for one flood duty officer with three boats, two teams and conflicting reports. It shows which neighbourhood needs help first and which question could change that decision. Gemini interprets the evidence. The officer authorises every action."

**Draft, solution description:** "Gemini reads each report (Telugu, Hindi, English or mixed) into structured claims and picks a place only from a known list. Gemini embeddings match reports across languages, and Gemini classifies each match as a copy, an independent observation, an update or a contradiction, so forwarded rumours do not count as extra witnesses. Each report gets a transparent 100-point evidence score. A planner in code gives every supported incident a first resource, reaches unserved zones first within an urgency band, and lists who is left waiting. It also runs the plan under both answers to an open question and surfaces the question that would change an assignment, which Gemini drafts in the reporter's language. Every approval is checked against the incident's current revision and logged. Stack: Node.js, TypeScript, Express, @google/genai, Zod, Leaflet."

**Demo video (2 minutes 30 seconds), following the framework:**

| Time | Show |
|---|---|
| 0:00 to 0:40 | Two languages become one incident (r001, r002). Five forwards of the rumour become one evidence group with a weak score. |
| 0:40 to 1:20 | The zone coverage line and the waiting list. The unverified all-clear on Lane 4 and its dispute. |
| 1:20 to 2:05 | Approve the question. Type a reply live. Gemini's reading of it, then the old and new proposals side by side. |
| 2:05 to 2:30 | Approve once. Open the audit entry. Show the measured outcomes. |

## 16. Risks

| Risk | Response |
|---|---|
| The merged scope is larger than the first design and the window is 5 hours | The plan builds one complete workflow by 11:00 and adds layers; section 13 gives the cut order |
| Free-tier quota runs out | Per-item cache, fallback models, shared budget, typed-message cap, sample-reply buttons |
| The live SDK differs from the documentation | Task 2 runs a live check before anything depends on it |
| Similarity thresholds do not fit real embeddings | Task 4 calibrates them on the scenario |
| Reconcile mislabels a pair | Code checks the related id and basis; "unsure means unrelated"; the officer can link by hand |
| The free host sleeps after 15 minutes and loses memory on restart | Open the link before judging; sessions are disposable; Export saves the audit log |
| The API key leaks through the public repo | The key lives only in `.env` (ignored by git) and the host's settings |
| Sample Telugu or Hindi wording is wrong | A native speaker corrects `data/scenario.json` |
