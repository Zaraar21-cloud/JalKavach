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

1. Open [Administrator](http://127.0.0.1:3000/admin) on the host machine. Set a private passphrase of at least 12 characters. Local setup is available only on the initial loopback installation.
2. In **Fleet**, register a boat or ground team. Set its name, passenger capacity excluding crew, starting position and a separate operator passphrase. Share the credentials privately with that crew. Add offices or landmarks in **Places**.
3. Open [Operator](http://127.0.0.1:3000/operator) and sign in with that unit's name and passphrase. Use **Share GPS** to send fixes while the page is open. Stop sharing when off duty. Manual positions work without GPS.
4. Open [Resident](http://127.0.0.1:3000/). Allow location access or use **Set pin**. Check for reports nearby, request rescue or report flooding. **My reports** uses a private browser identifier. Clearing site data removes access from that browser. Staff use the separate links above. There is no public role switcher.
5. Review requests in order of urgency. Choose a crew, reserve seats and set a stop. A partial pickup leaves room to add other stops up to the unreserved capacity. Crews confirm arrival, boarding and landing. Closing a case requires an explicit reason.

A dashed line connects planned stops and manually entered route points. A solid line joins recent operator GPS fixes. Neither establishes navigability, road access or water depth. Nearby counts include open reports made within the last six hours and one kilometre of the selected point. A count of zero gives no assurance of safety.

## Show it to someone

1. Open [Administrator](http://127.0.0.1:3000/admin), sign in and press **Demo**, then **Start the demo**.
2. Five reports are already waiting. A new one arrives every 25 seconds to 2 minutes. Each is based on a recorded Hyderabad flood, from October 2020 to September 2025, and links to its source.
3. Approve the suggestions. Demo boats follow real streets to the people, then to a relief point, faster than a real boat would.
4. Open the resident page on a phone and send a real report. It joins the same desk.
5. **Clear demo data** removes every demo record and keeps real ones. Demo boats are not real, so never run the demo during an actual flood.

The people and messages in the demo are invented. The places, dates and what happened there come from the news reports in `data/hyderabad.json`. The five shelters marked September 2025 were really used. Their map positions are approximate. Relief points marked Demo are not official shelters.

## Gemini

Put `GEMINI_API_KEY` in `.env` and restart. Gemini then reads each report, translates it, finds repeats and conflicts, and writes the reason for each suggestion. `src/desk-ai.ts` connects it to the desk through the tested pipeline in `src/pipeline`. Code scores the proof and plans the crews. Without a key, rules do the same steps and the page says **Rules, no Gemini key**.

## Cities and administrators

[Super administrator](http://127.0.0.1:3000/super) adds cities and sets a passphrase for each city administrator. The first passphrase you set up opens every city. A city passphrase opens only its own desk.

## Map and flood reports

The resident page asks for location and centres on the person. Before that, and on the desks, the map shows the city. Online, streets for any place come from OpenFreeMap in our own colours, which shows that service the area being viewed. Offline, the bundled map of Hyderabad takes over.

**Flood map** shows open reports from the last six hours, as water depth or number of reports. Colour spreads along nearby streets from each 220 m cell. Forwarded rumours are left out until an administrator reviews them. **Past floods** marks where the recorded floods happened. Selecting **Hide heatmap** clears the overlay. Unshaded areas may still be flooded. Colour is a summary of reports, not a surveyed boundary or a depth prediction.

The map refreshes every ten seconds while visible. The public layer contains only grid centres, counts and depth categories. Use the map information button to view data attribution. The source data and derived geometry are © [OpenStreetMap contributors](https://www.openstreetmap.org/copyright), licensed under the ODbL.

## Hosting and data

- One Node process owns one SQLite database. It defaults to `var/jalkavach.sqlite`. Keep this file outside Git, restrict access and define deletion, retention and backup procedures before collecting sensitive information. Report text, contact information, positions and a limited GPS trail are stored on disk.
- The default bind address is `127.0.0.1`. To share one desk across devices, configure a private `JALKAVACH_ADMIN_KEY` of at least 12 characters, `HOST=0.0.0.0`, a persistent `JALKAVACH_DB` path, and an HTTPS endpoint. Hosted instances require the key. The blueprint's free filesystem is unsuitable for persistent records. No deployment is performed by local startup.
- Staff tokens are held in the current tab and expire after eight hours or a server restart. The server checks the operator's assigned unit for every mutation. Use separate browser profiles on shared devices.
- Desk updates occur roughly every 3.5 seconds when visible. GPS accuracy and frequency depend on the device and browser. The app uses the browser [Geolocation API](https://developer.mozilla.org/en-US/docs/Web/API/Geolocation/getCurrentPosition). The bundled map is served from this installation.
- Map credit and asset licenses are in [public/LICENSES.txt](public/LICENSES.txt). Base landmarks include [MGBS](https://en.wikipedia.org/wiki/Mahatma_Gandhi_Bus_Station) and [Malakpet Metro](https://en.wikipedia.org/wiki/Malakpet_metro_station).

## Development

`src/start.ts` starts the shared service in `src/operations.ts`. The current interface lives in `public/`. Run `node --test tests/operations.test.ts` for the shared-service checks. The older scripted pipeline remains available for regression tests and research. Its reports, AI outputs and controls are excluded from the running service. No API key is needed for the app's reporting and dispatch functions.

Read [the handoff](START-HERE.md), [the design](DESIGN.md) and [team updates](https://github.com/Zaraar21-cloud/JalKavach/issues/1) before changing shared interfaces. Never paste private operational data into GitHub.
