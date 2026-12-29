# SL departure viewer

Small web app for showing Stockholm public transport (SL) on a wall tablet or
a Home Assistant dashboard. Every view is configured by URL parameters, so one
server can feed many dashboard cards.

- **Hub** (`/hub.html`): your saved views.
- **Live map** (`/index.html`, set up via `/setup.html`): live vehicle
  positions for one or more lines, with the route and next departures.
- **Departure board** (`/departures.html`, set up via `/departures-setup.html`).
- **Journey** (`/journey.html`, set up via `/journey-setup.html`): next trips
  from stop A to stop B.
- **Boats** (`/boats.html`, set up via `/boats-setup.html`): boats to and from an
  island for the next five days, with the ship's name and when to book.
  As a list or as a live map (`/boat-map.html`) with the boats' positions.

Data comes from the SL Transport API and SL Journey Planner (no key needed),
plus Trafiklab GTFS Regional static and realtime feeds for the live maps.

## Run it

- **Next to Home Assistant:** see [docs/home-assistant.md](docs/home-assistant.md)
  (Webpage cards, kiosk mode for wall tablets).
- **On an ESP32 panel (Tessera / ESP Screens):** see [docs/esp-screens.md](docs/esp-screens.md).
- **Locally:**

  ```sh
  cp .env.example .env   # add your Trafiklab keys
  npm install
  npm start              # http://localhost:3000
  ```

- **Docker, from this checkout:** `docker compose up --build`

## Test

```sh
npm test          # API tests (SL calls are mocked)
npm run test:ui   # Playwright UI tests
```

## Release

See [docs/releasing.md](docs/releasing.md).
