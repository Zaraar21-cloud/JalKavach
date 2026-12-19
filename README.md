# JalKavach

JalKavach is a shared flood reporting and rescue coordination app. Residents report from their phones, Gemini helps the control room work out who needs help first, and an administrator sends every crew.

**Important** • Requests reach the administrator of this installation only. The app has no connection to public emergency services. In India, call [112](https://112.gov.in/) for immediate help. This project has been tested locally and needs field validation before operational use.

## Run locally

Use Node 24 or later.

```sh
npm ci
npm run check
npm test
npm start
```

## Three-device Hyderabad demo

A clean local `npm start` opens the disposable demo. Use `npm run demo` to request it explicitly on a laptop with existing private configuration. The demo keeps its own in-memory database. Restarting removes every demo request and position. Join a trusted private Wi-Fi network or hotspot before startup.

1. On the laptop, open [Administrator](http://127.0.0.1:3000/admin) and choose **Hyderabad**. The local demo uses a built-in rehearsal code automatically. Five reports, six automated boats, two ground teams and one phone-operated boat share the desk. Boat 1 has an opening rescue in progress.
2. Choose **Connect phones**. Scan the Resident QR code with one phone and the Operator code with the other. Both must be on the same network as the laptop. Select any available boat and choose **Open operator desk**. Anyone who can reach this demo can join the crew.
3. On the resident phone, choose **Sample pin** or **Set pin**, then **Request rescue**. Use a fictional landmark and four people. Submit the request. Regular HTTP on a phone uses manual pins. GPS requires a secure context.
4. On the laptop, open the new phone report banner or **Emergencies → Phone**. Review the pin, relief point and available seats. Select **Assign crew**. Only Boat 7 can handle participating phones. The scenario timer cannot confirm anyone’s arrival, boarding or landing for this boat.
5. On the operator phone, confirm arrival and board four people. Show the laptop’s 4/8 count. Send a second distinct request to reserve the other four places or record landing. The resident can follow each change in **My reports**.
6. The desk header shows no scenario button while the scenario runs. Restart the demo for a fresh run. This also removes participant reports and resets the fleet.

Rehearsal codes are public examples. Use fictional details only. The host serves participant pages on one private network interface. If phones cannot connect, check that the network allows device-to-device traffic, or switch to a personal hotspot and restart the demo. You can rehearse on the laptop using [Resident](http://127.0.0.1:3000/) and [Operator](http://127.0.0.1:3000/operator) in separate tabs.

## Private desk

Use `npm run desk` for the persistent service. A configured database, admin key, host or production environment also selects this service on `npm start`. Demo codes cannot access it.

1. Open [Administrator](http://127.0.0.1:3000/admin) on the host machine. Set a private passphrase of at least 12 characters. Local setup is available only on the initial loopback installation.
2. In **Fleet**, register a boat or ground team. Set its name, passenger capacity excluding crew, starting position and a separate operator passphrase. Share the credentials privately with that crew. Add offices or landmarks in **Relief**.
3. Open [Operator](http://127.0.0.1:3000/operator) and sign in with that unit's name and passphrase. Use **Share GPS** to send fixes while the page is open. Stop sharing when off duty. Manual positions work without GPS.
4. Open [Resident](http://127.0.0.1:3000/). Allow location access or use **Set pin**. Check for reports nearby, request rescue or report flooding. **My reports** uses a private browser identifier. Clearing site data removes access from that browser. Staff use the separate links above. There is no public role switcher.
5. Review requests in order of urgency. Choose a crew, reserve seats and set a stop. A partial pickup leaves room to add other stops up to the unreserved capacity. Crews confirm arrival, boarding and landing. Closing a case requires an explicit reason.

A dashed line connects planned stops and manually entered route points. A solid line joins recent operator GPS fixes. Neither establishes navigability, road access or water depth. Nearby counts include open reports made within the last six hours and one kilometre of the selected point. A count of zero gives no assurance of safety.

## Scenario sources

The demonstration draws on Hyderabad floods from October 2020 to September 2025. After the opening reports, more arrive every 25 seconds to two minutes. Approve a suggested crew to show an accelerated rescue along the street network. The route illustrates the exercise only.

The people and messages in the demo are invented. The places, dates and what happened there come from the news reports in `data/hyderabad.json`. The five shelters marked September 2025 were really used. Their map positions are approximate. Relief points marked Simulated are not official shelters.

## How JalKavach uses Google Gemini

Set `GEMINI_API_KEY` in `.env` and restart the server. The startup log confirms whether Gemini is enabled. Keep the key on the server.

- **Gemini Live** guides residents through a spoken report in English, Hindi or Telugu. When a phone position is available, callers can use it or choose a different location. Choosing “Custom location” skips the address question and moves to the people count. If no other place is supplied, the voice report goes to the desk without a pin.
- **Gemini at the desk** translates reports, identifies possible duplicates, flags conflicting accounts and explains its suggestions. See [the desk integration](src/desk-ai.ts) and [the Gemini gateway](src/ai/gateway.ts).
- **Dispatch decisions** stay with the administrator. Application code scores the evidence and proposes crew assignments for review.

Without a key, reporting and dispatch still work using rules. Gemini Live requires a key. Automated tests use simulated AI responses so they can run offline.

## Voice and messages

**Speak to report.** The resident page has a voice line in English, Hindi and Telugu. Gemini Live asks where, how many and how deep, fills the report in on screen and sends it. The phone talks to Gemini with a pass that works for one call. The rules are locked into the pass (`src/voice.ts`) and the key stays on the server. The voice never says that help is coming.

Phones allow the microphone and GPS only over https. Run `npm run link` once, then `npm run share` to open the demo with a free public link. The QR codes under Connect phones use it. The control room still opens only on the laptop.

**Messages.** Telegram, WhatsApp, SMS and Bluesky share one inbox (`src/intake.ts`). Gemini reads text, voice notes and photos. A report with a known place goes on the map. Without one it is a report with no location, and the sender is asked for it. Each new report is also answered once with what to do meanwhile, based on NDMA India and ready.gov advice. Replies are fixed sentences in `src/replies.ts`, spoken as well for people who sent a voice note. Each service starts when its keys are in `.env` (see `.env.example`).

- Telegram: `TELEGRAM_BOT_TOKEN` from @BotFather. One running copy per bot.
- SMS: an Android phone with SMS Gateway in cloud mode. Gemini reads any text with a hint of water, danger or people in need, in English, Hindi, Telugu or Urdu. If it turns out to be an everyday text, it is deleted, never shown and never answered. `SMS_KEYWORD` can be your own word instead, or `all` to let Gemini read every text. Answers need no keyword. Every text on that phone still passes through this server, so use a spare SIM if you can. The app cannot see RCS chats: on the receiving phone, turn RCS off in Google Messages. Names, short numbers, login codes and texts without the keyword are dropped: not stored and not sent to Gemini.
- Phone calls: people dial `TWILIO_NUMBER`. In the Twilio console open **Try out Voice → Inbound → Custom** and paste the address from **Messages → Connect → Copy call address**. The first part of it changes when the public link does, unless `PUBLIC_HOOK_URL` is set to a fixed one. **Call my phone** rings the one number in `TWILIO_CALL_TO` instead. Anyone can also text the single word CALL to the SMS phone and be rung back, which costs the caller nothing. A trial account only rings verified phones; others are asked to write instead. It asks in English, Hindi or Telugu, writes down each answer and Gemini reads it (`src/calls.ts`). Built for the free trial, which blocks live audio and ends a call after ten steps. Not yet tried with a real account.
- WhatsApp: prints its callback URL at startup. Not yet tried with a real number.
- Bluesky: not yet tried with a real account.

SMS, WhatsApp and phone calls need a public address. Some networks block the free link. A phone hotspot works. They use a separate port that serves nothing else.

Place names come from `data/places-hyderabad.json` and over 10,000 landmarks from `data/landmarks-hyderabad.json` (© OpenStreetMap contributors, ODbL), rebuilt with `node scripts/build-places.ts` and `node scripts/build-landmarks.ts`. A name that fits two places is asked about, never guessed.

## Cities and administrators

[Super administrator](http://127.0.0.1:3000/super) adds cities and sets a passphrase for each city administrator. The first passphrase you set up opens every city. A city passphrase opens only its own desk.

## Emergencies

Select **Recent** to see the 10 newest matching reports and reminders across all priority levels, newest first.

The administrator desk opens on **Dashboard**, with the map, the report numbers and the top critical reports. Tap a number to open that list in **Emergencies**, or **Search critical reports** to search the critical ones.

Open **Emergencies** on the administrator desk. The rings count every report received, as two pairs that each add up to the total: **Verified** and **Unverified**, **Location** and **No location**. Verified means the administrator approved the report or sent a crew to it. A ring pulses and shows what was added when its count goes up. Tap a ring to list its reports, and tap it again to clear it. While the demo runs, **Next report now** brings in the next report without waiting. Choose **Open**, **Closed**, **All** or, in the demo, **Phone** to see the priority totals for that group. Tap a priority to filter the list and highlight matching open pins. Tap it again to clear it. Search by place, report text, crew name or the six-character report reference. The match count changes as you type. **Dispatch suggestions** expands the crew recommendations.

Critical reports appear first, followed by High, Moderate and Info. The desk keeps the higher of the submitted priority and the automated assessment. A standard flood observation with no pickup request starts as Info. A report with weak evidence keeps its priority and carries a separate warning until it is approved. The counters count submitted records, including possible repeats awaiting review.

## Reports without a location

A resident can tick **I don’t know where I am**. The report reaches the desk, stays off the map and cannot get a crew until it has a pin. The administrator sees a question to ask and sets the pin from the report. The resident can also add it in **My reports**. Nothing is placed by guesswork.

## Map and flood reports

The resident page asks for location and centres on the person. Before that, and on the desks, the map shows the city. Online, streets for any place come from OpenFreeMap in our own colours, which shows that service the area being viewed. Offline, the bundled map of Hyderabad takes over.

Select an emergency or zoom in to see buildings where footprints are available. **2D** keeps the overhead view until you choose **3D** again. Pin placement always uses the overhead view. Devices without WebGL 2 keep the flat map. Heights are approximate and unsuitable for assessing water level or evacuation access. Bundled outlines cover the Sreenidhi campus and selected areas near the Musi, Tolichowki and Hafiz Baba Nagar. To refresh the district geometry, run the Overpass query in `scripts/buildings.mjs` and pass its JSON export to `node scripts/buildings.mjs <export.json>` using the actual file path.

**Flood map** shows open reports from the last six hours, as water depth or number of reports. Colour spreads along nearby streets from each 220 m cell. Forwarded rumours are left out until an administrator reviews them. **Past floods** marks where the recorded floods happened. Selecting **Hide heatmap** clears the overlay. Unshaded areas may still be flooded. Colour is a summary of reports, not a surveyed boundary or a depth prediction.

The map refreshes every ten seconds while visible. The public layer contains only grid centres, counts and depth categories. Use the map information button to view data attribution. The source data and derived geometry are © [OpenStreetMap contributors](https://www.openstreetmap.org/copyright), licensed under the ODbL.

## Hosting and data for the private desk

- One Node process owns one SQLite database. It defaults to `var/jalkavach.sqlite`. Keep this file outside Git, restrict access and define deletion, retention and backup procedures before collecting sensitive information. Report text, contact information, positions and a limited GPS trail are stored on disk.
- The default bind address is `127.0.0.1`. To share one desk across devices, configure a private `JALKAVACH_ADMIN_KEY` of at least 12 characters, `HOST=0.0.0.0`, a persistent `JALKAVACH_DB` path, and an HTTPS endpoint. Hosted instances require the key. The blueprint's free filesystem is unsuitable for persistent records. No deployment is performed by local startup.
- Staff tokens are held in the current tab and expire after eight hours or a server restart. The server checks the operator's assigned unit for every mutation. Use separate browser profiles on shared devices.
- Desk updates occur roughly every 3.5 seconds when visible. GPS accuracy and frequency depend on the device and browser. The app uses the browser [Geolocation API](https://developer.mozilla.org/en-US/docs/Web/API/Geolocation/getCurrentPosition). The bundled map is served from this installation.
- Map credit and asset licenses are in [public/LICENSES.txt](public/LICENSES.txt). Base landmarks include [MGBS](https://en.wikipedia.org/wiki/Mahatma_Gandhi_Bus_Station) and [Malakpet Metro](https://en.wikipedia.org/wiki/Malakpet_metro_station).

## Development

`src/start.ts` starts the shared service in `src/operations.ts`. The current interface lives in `public/`. Run `node --test tests/operations.test.ts` for the shared-service checks. The older scripted pipeline remains available for regression tests and research. Its reports, AI outputs and controls are excluded from the running service. No API key is needed for the app's reporting and dispatch functions.

Read [the handoff](START-HERE.md), [the design](DESIGN.md) and [team updates](https://github.com/Zaraar21-cloud/JalKavach/issues/1) before changing shared interfaces. Never paste private operational data into GitHub.
