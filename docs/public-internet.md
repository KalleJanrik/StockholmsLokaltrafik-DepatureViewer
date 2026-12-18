# Running the app on the public internet

The app is built for a home network, but it can sit behind a reverse proxy on a
public hostname. This page lists what it does to keep visitors' data and your
API keys safe, and what it still sends to other services.

## What the server protects

- **API keys stay on the server.** The Trafiklab keys are only used for
  server-side requests. Error messages have `?key=…` stripped before they are
  logged or returned, so a failing upstream request can't leak a key.
- **No cross-site API calls.** The server sends no CORS headers, so other
  websites can't read the API or change saved views from a visitor's browser.
  Home Assistant and ESP screens are unaffected: they fetch server-side or show
  the page in an iframe.
- **Headers.** `Referrer-Policy: strict-origin`, `X-Content-Type-Options:
  nosniff` and a restrictive `Permissions-Policy` are sent on every response.
- **The server keeps no visitor log.** It does not log IP addresses, set
  cookies or use analytics. Your reverse proxy may log requests; check its
  settings if that matters to you.

## What visitors' browsers still contact

| Service | Why | What it learns |
|---|---|---|
| Map tiles (OpenStreetMap, or Carto with `CARTO_API_KEY`) | Map background on the map view | The visitor's IP, the area of the map they look at, and this site's origin (not the full page URL). |

Leaflet (the map library) and the fonts are served by this app, not by a CDN.
The departure boards, journey views and board pictures load nothing from other
sites.

The Carto key is sent to the browser by design, because tile requests carry it.
Restrict it to your hostnames in the Carto dashboard.

## Saved views

Saved views are stored in `data/views.json` on the server. They hold stop
names, lines and the names you give them, nothing about visitors.
