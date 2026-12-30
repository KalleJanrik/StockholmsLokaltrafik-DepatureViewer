# Running next to Home Assistant (HA Container)

HA Container has no add-ons, so the viewer runs as its own container on the
same host, and its pages are shown on dashboards as Webpage cards.

## 1. Get the image

Images are published to GitHub Container Registry for `linux/amd64` and
`linux/arm64`, so they run on a PC, NUC, Raspberry Pi or HA Green style
hardware.

| Tag | What it is | Use it for |
| --- | --- | --- |
| `1.2.3` | One exact release | **Your HA host.** Upgrade on purpose. |
| `1.2`, `1` | Newest release in that line | Auto-updating within a version line |
| `latest` | Newest release | Quick tries |
| `main`, `sha-abc1234` | Unreleased build of `main` | Testing before a release |

```
ghcr.io/kallejanrik/stockholmslokaltrafik-depatureviewer:1.5.1
```

Each release also has a page with notes on
[GitHub Releases](https://github.com/KalleJanrik/StockholmsLokaltrafik-DepatureViewer/releases).
`http://<host>:3000/api/health` shows which version is running.

The repository is private, so the package is private too. Pick one:

- **Make the package public.** On GitHub: your profile → Packages →
  `stockholmslokaltrafik-depatureviewer` → Package settings → Change
  visibility → Public. No login needed on the HA host afterwards.
- **Keep it private.** Create a classic personal access token with only the
  `read:packages` scope, then log in once on the HA host:

  ```sh
  echo <token> | docker login ghcr.io -u KalleJanrik --password-stdin
  ```

## 2. Configure

On the HA host, make a folder (e.g. `~/sl-departures`) and put two files in it:

- `docker-compose.yml`: copy [`deploy/docker-compose.yml`](../deploy/docker-compose.yml).
- `.env`: copy [`.env.example`](../.env.example) and fill in at least
  `TRAFIKLAB_REALTIME_KEY` and `TRAFIKLAB_STATIC_KEY` (needed for the live map).
  The departure board and journey views work without any keys.

Change the left side of `ports:` (e.g. `"8095:3000"`) if port 3000 is taken.

## 3. Start

```sh
docker compose up -d
docker compose ps        # STATUS should become "healthy" after ~20 s
docker compose logs -f   # first start downloads the SL GTFS zip (a minute or two)
```

Health check: `http://<host>:3000/api/health`.

The GTFS cache is kept in the `sl-data` volume. Don't delete it casually:
Trafiklab limits downloads of the static feed. The app fetches it about every
second night, so the maps keep working when SL changes its timetable.

## 4. Add views to a dashboard

Open `http://<host>:3000/hub.html` (**Mina vyer**) and create a view: a
departure board, live map, journey A → B or boats to an island. Saved views are stored on the
server (`views.json` in the `sl-data` volume), so every browser and dashboard
sees the same list.

Each view has a short, fixed link like `http://<host>:3000/v/lq3k9a2b`. Click
**Kopiera** on its card, then in HA: edit dashboard → Add card → Webpage, and
paste the link. YAML equivalent:

```yaml
type: iframe
url: http://192.168.1.10:3000/v/lq3k9a2b
aspect_ratio: 75%
```

The link always opens the view's current settings, so editing a view in the
hub updates every dashboard showing it. Deleting a view breaks its link.

### Card sizes

The view pages adapt to the card they sit in, so pick any `aspect_ratio`:

- **Small cards** (under about 380 × 340 px): tighter rows, no status bar, and
  only whole rows, no scrolling inside the card.
- **Tiny cards** (under about 260 × 200 px): only the departures, no top bar.
- **Narrow cards** (under 480 px wide): the live maps drop their side panel.
  The boat map keeps a line of text above the map with the boat that is out, or
  the next one to leave.

Add `?compact=1` to the link to force the small layout, or `?compact=0` to
keep the normal one.

### Wall tablets and kiosk screens

Add `?kiosk=1` to a view's link, e.g. `http://<host>:3000/v/lq3k9a2b?kiosk=1`
(the hub has it under **Fler länkar** on each view):

- no buttons, no status bar and no scrolling: as many whole rows as fit;
- text scales with the screen, from a phone to a TV; `&scale=1.3` makes it
  bigger, `&scale=0.8` smaller;
- the cursor hides when idle, the screen is kept awake where the browser
  allows it, and the first tap switches to full screen.

To get rid of the browser's own bars for good, open the kiosk link on the
tablet and choose **Add to Home screen** (Chrome/Edge on Android, Safari on
iPad). It then opens straight into the view, full screen. A kiosk browser
such as Fully Kiosk Browser works too: use the kiosk link as its start URL.

For ESP32 panels that can't show web pages, see
[esp-screens.md](esp-screens.md).

Things to know:

- **https:** if you open HA over https (Nabu Casa, a reverse proxy), the
  browser blocks an `http://` page inside it. Serve the viewer over https
  too, e.g. through the same reverse proxy.
- **Reachability:** the URL must work from every device that shows the
  dashboard. A LAN IP works at home but not on your phone away from home.

## 5. Update or roll back

Change the version in `image:` in your `docker-compose.yml`, then:

```sh
docker compose pull && docker compose up -d
```

To roll back, put the previous version back and run the same command. The
GTFS cache in the `sl-data` volume is kept either way.
