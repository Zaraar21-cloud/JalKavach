# JalKavach

JalKavach is a shared flood reporting and rescue coordination app. It opens with an empty database. Every case, crew, assignment and position comes from a user action or an operator's device. Administrators decide when to send help.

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

## Map and flood reports

The map starts at Sreenidhi Institute of Science and Technology. Use the area menu to jump to the Musi River or the Hyderabad overview. Use the expand button to see the map full screen. The local data includes campus buildings, the river corridor, and major roads and waterways connecting them. The regional layer has less street detail. A location outside these extracts can still be submitted as coordinates.

**Flood map** shows open reports from the last six hours. Each cell is approximately 220 m across. Report density counts each browser once per cell. Reported water depth shows the highest observation in each cell, excluding unknown depths. Selecting **Hide heatmap** clears the overlay. Unshaded areas may still be flooded. Colour is a summary of reports, not a surveyed boundary or a depth prediction.

The map refreshes every ten seconds while visible. The public layer contains only grid centres, counts and depth categories. Use the map information button to view data attribution. The source data and derived geometry are © [OpenStreetMap contributors](https://www.openstreetmap.org/copyright), licensed under the ODbL.

## Hosting and data

- One Node process owns one SQLite database. It defaults to `var/jalkavach.sqlite`. Keep this file outside Git, restrict access and define deletion, retention and backup procedures before collecting sensitive information. Report text, contact information, positions and a limited GPS trail are stored on disk.
- The default bind address is `127.0.0.1`. To share one desk across devices, configure a private `JALKAVACH_ADMIN_KEY` of at least 12 characters, `HOST=0.0.0.0`, a persistent `JALKAVACH_DB` path, and an HTTPS endpoint. Hosted instances require the key. The blueprint's free filesystem is unsuitable for persistent records. No deployment is performed by local startup.
- Staff tokens are held in the current tab and expire after eight hours or a server restart. The server checks the operator's assigned unit for every mutation. Use separate browser profiles on shared devices.
- Desk updates occur roughly every 3.5 seconds when visible. GPS accuracy and frequency depend on the device and browser. The app uses the browser [Geolocation API](https://developer.mozilla.org/en-US/docs/Web/API/Geolocation/getCurrentPosition). All map geometry is served from this installation.
- Map credit and asset licenses are in [public/LICENSES.txt](public/LICENSES.txt). Base landmarks include [MGBS](https://en.wikipedia.org/wiki/Mahatma_Gandhi_Bus_Station) and [Malakpet Metro](https://en.wikipedia.org/wiki/Malakpet_metro_station).

## Development

`src/start.ts` starts the shared service in `src/operations.ts`. The current interface lives in `public/`. Run `node --test tests/operations.test.ts` for the shared-service checks. The older scripted pipeline remains available for regression tests and research. Its reports, AI outputs and controls are excluded from the running service. No API key is needed for the app's reporting and dispatch functions.

Read [the handoff](START-HERE.md), [the design](DESIGN.md) and [team updates](https://github.com/Zaraar21-cloud/JalKavach/issues/1) before changing shared interfaces. Never paste private operational data into GitHub.
