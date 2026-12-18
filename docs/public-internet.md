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

## Saved views and the edit key

Saved views are stored in `data/views.json` on the server. They hold stop
names, lines and the names you give them, nothing about visitors. Together
they hint at where you live and travel, so don't leave them open.

Set `EDIT_KEY` in `.env` to a long random value:

```
node -e "console.log(require('crypto').randomBytes(18).toString('base64url'))"
```

With a key set:

- The hub asks for the key once per browser and keeps it in that browser.
- Listing, creating, changing and deleting views need the key
  (`X-Edit-Key` header on `/api/views`).
- View links stay open: `/v/<id>`, `/v/<id>/image.png` and
  `/api/views/<id>/state`. The ids are random, so a stranger can't guess them,
  and Home Assistant and ESP screens need no key.
- After 20 wrong keys in a minute the server refuses key checks for the rest
  of that minute.

Without `EDIT_KEY` anyone who can reach the app can see and edit every view.
The server says which mode it runs in when it starts.
