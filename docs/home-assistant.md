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
ghcr.io/kallejanrik/stockholmslokaltrafik-depatureviewer:1.0.0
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
Trafiklab limits downloads of the static feed, and the cache means it is only
fetched about once a week.

## 4. Add views to a dashboard

Open `http://<host>:3000/hub.html`, set up a map, departure board or journey,
and copy the page URL. In HA: edit dashboard → Add card → Webpage, and paste
the URL. YAML equivalent:

```yaml
type: iframe
url: http://192.168.1.10:3000/departures.html?siteId=9192&line=188:1
aspect_ratio: 75%
```

Things to know:

- **https:** if you open HA over https (Nabu Casa, a reverse proxy), the
  browser blocks an `http://` page inside it. Serve the viewer over https
  too, e.g. through the same reverse proxy.
- **Reachability:** the URL must work from every device that shows the
  dashboard. A LAN IP works at home but not on your phone away from home.
- **Saved views** are currently stored in each browser, so set them up on
  the device that shows them, or use the full URL with its query parameters.

## 5. Update or roll back

Change the version in `image:` in your `docker-compose.yml`, then:

```sh
docker compose pull && docker compose up -d
```

To roll back, put the previous version back and run the same command. The
GTFS cache in the `sl-data` volume is kept either way.
