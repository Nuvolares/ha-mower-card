# Mower Control Card

A Lovelace card for robot lawn mowers that run on the [Lymow](https://github.com/d3dfantasy99/Lymow-HA) custom integration. It draws its own zone map from the integration's **Map GeoJSON** sensor and only uses the integration's public entities and services.

## Features

- **Zone map** drawn from the integration's GeoJSON: lawn zones (labelled), no-go zones, the area already mowed this session, the dock, and the live mower position with its heading.
  - On the card the whole map is fitted into a box `map_height` pixels tall (default 220), whatever its shape, so several cards line up. The expand button opens it large in a popup with its own Mow / Stop / Dock buttons; `map_display: popup` hides the map and adds a **Map** button instead.
  - `map_rotation` turns the map so it matches how you look at your garden.
  - Session mowed area, duration and progress sit on top of the map.
- **Zones:** tap zones on the map or in the chip row (numbered in the order you pick them). The main button then reads "Mow 2 zones" (`lymow.start_zones`); with nothing selected it is "Mow all".
- **Controls:** Mow all / Mow zones / Pause / Resume, Stop (cancel task), Dock (keeps the task to resume after charging), and Camera (opens the live view) — or "End & dock" if there is no camera.
- **Status:** state, current zone, battery (with charging icon), and a banner for errors, theft lock, lifted, warnings and rain delay.
- **Mowing settings:** every select, number and switch of the mower (mow mode, blade height, return-to-dock route, auto-recharge levels, headlights, dock on error, …).
- **Schedules:** each schedule with its time and zones, and a button to start it now.
- **Mower info:** total mowed area and time, lawn area, RTK, satellites, WiFi/4G signal, blade height, firmware.

## Install

### HACS (custom repository)

1. HACS → ⋮ → **Custom repositories** → add this repo's URL, type **Dashboard**.
2. Install **Mower Control Card** and reload the browser.

### Manual

1. Copy `mower-control-card.js` to `/config/www/mower-control-card.js`.
2. Settings → Dashboards → ⋮ → **Resources** → add `/local/mower-control-card.js` as a **JavaScript module**.
3. Reload the browser.

## Configuration

Add the card from the card picker ("Mower Control Card") and use the visual editor, or in YAML:

```yaml
type: custom:mower-control-card
entity: lawn_mower.my_lymow
# optional:
title: Garden
map_display: inline        # inline = scaled map on the card, popup = only a Map button
map_height: 220            # map height on the card, in pixels
map_rotation: 0            # degrees, counter-clockwise
show_mowed: true           # shade the area mowed this session
show_settings: true
show_schedules: true
show_info: true
map_entity: sensor.my_lymow_map_geojson   # found automatically
camera_entity: camera.my_lymow_live_camera # found automatically
settings:                                  # override which select/number/switch entities appear
  - select.my_lymow_mow_mode
  - number.my_lymow_blade_height
```

## How it works

- Entities are found on the same device as `entity`, by their names in the integration (Battery, Status, Current Zone, Map GeoJSON, Mower Position, …). Renaming entity IDs doesn't break this; renaming the entities' display names does — then use `map_entity`, `camera_entity` and `settings`.
- The map uses the GeoJSON sensor's `geojson` attribute. With a GPS origin (RTK base) the coordinates are WGS84 and the live position comes from the **Mower Position** device tracker; without one they are local metres and the card falls back to the position inside the GeoJSON.
- The **Heading** sensor (disabled by default in the integration) makes the direction arrow live. Without it the arrow uses the heading from the GeoJSON, which only updates when the map changes.

## Known limits

- The integration has no services to edit zones or send the mower to a point, so there is no map editing or "go to".
- The **Error** and **Warning** sensors are disabled by default in the integration. Enable them for readable error texts; otherwise the banner only says that there is an error.

## Updating

Each version is a GitHub release. In HACS, update the card (or **Redownload** and pick the newest version), then hard-refresh the browser (Ctrl+Shift+R; in the companion app: Settings → Companion app → Debugging → Reset frontend cache). The card shows its version in the bottom-right corner.

## Development

The card is a single ES module with no build step. Unit tests cover the map geometry:

```sh
node --check mower-control-card.js
node --test
```
