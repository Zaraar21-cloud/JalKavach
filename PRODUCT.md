# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

## Users

A single flood duty officer in Hyderabad, at night, with three boats, two teams and conflicting reports in Telugu, Hindi, English and mixed text. They decide who gets help next and must be able to defend it.

Hackathon judges are the second audience. They watch on a projected laptop and open the link on their own phones, with no login and no training.

## Product Purpose

JalKavach turns conflicting flood reports into one picture: how bad the flood is, where, and who should get help next. Gemini reads and matches reports. Code scores evidence and plans coverage. The officer approves every action. Success is a first-time viewer understanding the state of the flood in five seconds and the next decision right after.

## Positioning

It does not trust the loudest report. Five forwards of one rumour count once, a disputed all-clear cannot close a case, and the app shows which single question would change where a boat goes.

## Operating Context

Simulated night from 00:00 to 00:44 in four zones along the Musi River: Chaderghat, Malakpet, Moosarambagh and Amberpet. State refreshes every 1.5 seconds. The scripted night replays from saved Gemini answers. Typed reports call Gemini live.

## Capabilities and Constraints

- Every API action must be reachable: start, pause, resume, reset, add a report, place an unplaced report, link a report for review, approve, reject with a note, assign by hand, reply to a verification question, export the audit log.
- Always visible: the word Simulation, and a warning with the last valid plan time when AI is degraded. AI output is labelled live, cache, fallback or rule.
- A report with no known place is never pinned.
- Road closures are simulated from zone water gauges. They are display only and never change travel times.
- Vanilla browser JavaScript, no build step. MapLibre GL replaces Leaflet, approved by Zaraar on 19 December 2026.
- Dynamic text is written with textContent.
- The river and main roads ship with the app so the map survives poor venue internet.

## Brand Commitments

Name: JalKavach (जल कवच, "shield against water"). Light theme. Professional, calm and easy to use. Very little text. Real icons in one consistent style. Phone first, with a full laptop layout for the projector.

## Evidence on Hand

Simulated reports, gauges, places and resources in `data/`. OpenStreetMap geometry for the Musi River, roads and bridges. No real incident data, users or testimonials. Do not invent any.

## Product Principles

1. The flood first, then the decision.
2. Show it on the map before saying it in words.
3. Doubt is visible. Weak or disputed evidence never looks certain.
4. Nothing happens without the officer.

## Accessibility & Inclusion

WCAG AA contrast. Touch targets of at least 44px. Severity is never shown by colour alone. Full keyboard use, visible focus and reduced motion support. Telugu and Devanagari text must render well.
