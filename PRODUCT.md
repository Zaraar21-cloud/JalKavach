# JalKavach

## Platform

The resident page opens at the root. Ground and boat crews open /operator. City administrators open /admin. Super administrators open /super to add cities. All pages share the same server. The resident page asks for the person's location in a pop-up and centres the map on them. Until then it shows Hyderabad.

## Goals

Residents can submit an exact location and group size under pressure, check nearby reports and see whether a crew has been assigned. Operators can send a GPS position, see the next pickup, record boarding and confirm landing. Administrators can prioritize reports, manage boats, teams and offices, change stops, and reconcile capacity.

## Local rehearsal

The local demo opens an illustrated city directory. Only Hyderabad is enabled. Selecting it signs the laptop into a separate in-memory exercise and opens an in-progress rescue. Two locally generated QR codes link participant phones to the same process. Boat 7 belongs to the operator phone. Requests submitted from devices are marked as practice and wait for explicit assignment. The countdown and automated crews handle only historical examples. Clearing the exercise also clears participant reports and resets the phone crew.

## Operating limits

One installation serves one organization with a desk per city. Hyderabad is set up with the shelters used in September 2025 and a record of past floods. No automatic dispatch or guessed locations. The demo is the only synthetic activity. An administrator starts it, every record it makes is marked Demo, and clearing it leaves real records alone. The service requires an actively monitored desk. A report counts as a user submission until reviewed. A location marker represents a measured or manually supplied point. Route geometry records operator positions and dispatcher intent only.

## Gemini

On the resident side, Gemini listens and asks questions on the voice line, and reads incoming messages. It never promises help or sends a crew. Inside the administrator page it reads reports in any language, matches repeats, points out conflicts and suggests which crew to send. The administrator approves every crew. Without `GEMINI_API_KEY` the same steps run on rules and the page says so. Forwarded rumours wait for a check and never colour the public map.

## Access and privacy

The device's precise location is requested after an explicit action. Use a manual pin if permission is denied. Nearby warnings provide aggregate counts. Only assigned operators and administrators receive private report data. Keep operational records and credentials out of source control, screenshots and public team discussions. Use isolated synthetic inputs for tests.

## Design

Follow [DESIGN.md](DESIGN.md). Preserve legibility across phone, laptop and projector layouts. Make stale data, GPS uncertainty, missing reports and unavailable permissions visible.
