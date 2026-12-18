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
- **Rate limits.** Each client gets 300 API requests and 60 board pictures a
  minute (`RATE_LIMIT_API`, `RATE_LIMIT_IMAGE`), so nobody can use the app to
  hammer SL or keep the Pi busy rendering. Behind a reverse proxy, set
  `TRUST_PROXY=1` so the limits see each visitor's address instead of the
  proxy's. Without it, all internet visitors share one limit, which still
  works for a personal site.
- **Input checks.** Stop ids must be plain numbers before they go into an SL
  request.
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

## Saved views are personal

Saved views are stored in `data/views.json` on the server. They hold stop
names, lines and the names you give them, nothing about visitors.

Each browser makes a random **personal key** the first time it opens the app
and keeps it in its own storage. Every view belongs to the key that saved it
(the server stores only a hash of the key):

- The hub only lists the views of this browser's key. Other visitors see
  their own list, or an empty one.
- Only the same key can change or delete a view.
- To see your list on another device, copy the key from **Din nyckel** at the
  bottom of the hub and enter it on the other device.
- View links stay open: `/v/<id>`, `/v/<id>/image.png` and
  `/api/views/<id>/state`. The ids are random, so a stranger can't guess them,
  and Home Assistant and ESP screens need no key.
- Each key can hold 100 views and the server 5,000 in all.

If every device loses the key, the list can't be shown again, but the view
links keep working.

### Moving views from before personal lists

Views saved before this change have no owner and show up in no list. Move
them to one key with the app stopped:

```sh
docker compose stop
docker compose run --rm sl-departures node scripts/claim-views.js
docker compose up -d
```

It prints a new key (or pass your own as an argument). Enter it under
**Din nyckel** on each of your devices.
