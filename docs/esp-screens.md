# Departures on an ESP32 screen (Tessera / ESP Screens)

[Tessera](https://github.com/MaxGramser/homeassistant_espscreen) (formerly ESP
Screens, by MaxGramser) puts Home Assistant on cheap ESP32 touch panels. It
can't show a web page, but it shows Home Assistant **cameras** and **sensors**
as tiles. The viewer gives every saved view two outputs for that:

| Output | URL | Use it as |
| --- | --- | --- |
| Picture of the board | `/v/<id>/image.png` (or `.jpg`) | Generic Camera → camera tile with *Live picture* |
| Next departures as JSON | `/api/views/<id>/state` | REST sensor → sensor tiles (works on every panel) |

Both work for departure boards, live maps (their stop's departures), journeys
and boats to an island. Copy the links from the hub: open **Fler länkar** on a view's card.

Answers from SL are cached for 15 seconds per view, so a camera and a few
sensors polling the same view only cost SL one request.

Tessera is installed as an add-on on HA OS, or with Docker next to HA
Container: see Tessera's [Install with Docker](https://tessera-maxgramser.on-forge.com/docs/docker).

## Picture: a camera tile

The picture shows the stop (or *Till <destination>*), the time, and as many
departures as fit, each with its line colour and a countdown in red, orange or
green. It is drawn on the server, so it looks the same on every panel.

![Board picture at 480 × 320](images/esp-board-480x320.png)

Options, all optional:

| Option | Default | Meaning |
| --- | --- | --- |
| `w`, `h` | `480`, `320` | Size in pixels (64 to 1280). Use your panel's or tile's size. |
| `rows` | as many as fit | Fixed number of rows (1 to 10) |
| `theme` | `dark` | `light` for a white background |
| `header` | `1` | `0` drops the top bar with the stop name and time |

Sizes of common panels: 2.8-inch CYD 320 × 240, 3.5/4-inch 480 × 320, 4-inch
square 480 × 480, 4.3/7-inch 800 × 480, 7/10.1-inch 1024 × 600.

1. In Home Assistant: **Settings → Devices & services → Add integration →
   Generic Camera**.
2. **Still image URL**: `http://192.168.68.105:3050/v/<id>/image.jpg?w=480&h=320`.
   Leave the stream source empty. Save, and check that the preview shows the board.
3. In Tessera, add the new `camera.*` entity as a tile, open its settings and
   choose **Display → Live picture**, with a refresh of 15 or 30 seconds (5
   and 10 s exist too). A tile of the whole page gives the biggest text.

Tessera only shows pictures on panels with PSRAM. The CYD, the Waveshare
3.5-inch and the Hosyond 4-inch can't; use the sensors below on those.

## Sensors: text and numbers on any panel

`/api/views/<id>/state` answers:

```json
{
  "id": "lq3k9a2b",
  "type": "departures",
  "title": "Slussen",
  "state": 3,
  "summary": "188 Telefonplan · 3 min",
  "updated": "2026-12-17T21:10:58.891Z",
  "departures": [
    { "line": "188", "destination": "Telefonplan", "minutes": 3, "time": "22:13",
      "display": "3 min", "cancelled": false, "color": "#1877c8",
      "text": "188 Telefonplan · 3 min" }
  ]
}
```

- `state`: minutes to the next departure that isn't cancelled (`null` when there is none).
- `display`: `Nu`, `3 min`, the clock time when it's an hour or more away, or `Inställd`.
- `text`: a whole row as one line, short enough for a tile.
- Journey views add `legs`, `arrival` and `changes` to each row.

Add to `configuration.yaml` and restart Home Assistant (replace the address and
the view id):

```yaml
rest:
  - resource: http://192.168.68.105:3050/api/views/lq3k9a2b/state
    scan_interval: 30
    sensor:
      - name: "Slussen nästa avgång"
        unique_id: sl_slussen_next
        value_template: "{{ value_json.state }}"
        unit_of_measurement: "min"
        icon: mdi:bus-clock
        json_attributes: [title, summary, departures]
      - name: "Slussen avgång 1"
        unique_id: sl_slussen_1
        value_template: "{{ value_json.departures[0].text if value_json.departures | length > 0 else 'Inga avgångar' }}"
        icon: mdi:bus
      - name: "Slussen avgång 2"
        unique_id: sl_slussen_2
        value_template: "{{ value_json.departures[1].text if value_json.departures | length > 1 else '' }}"
        icon: mdi:bus
```

Then add the sensors as tiles in Tessera. *Slussen nästa avgång* is a number,
so it can also use **Display → Meter**. The same sensors work on any other
dashboard, too.
