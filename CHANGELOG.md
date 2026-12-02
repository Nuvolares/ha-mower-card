# Changelog

## 0.2.0 — 2026-12-02

- Map size is now a fixed height in pixels (`map_height`, default 220 px) instead of a percentage. The whole map is fitted into that box and centred, so cards line up no matter the map's shape. `map_size` is no longer used — set `map_height` instead.

## 0.1.0 — 2026-12-02

- First version: zone map drawn from the Lymow Map GeoJSON sensor (zones, no-go zones, mowed area, dock, live position and heading), zone selection with "Mow N zones", inline-scaled or popup map, controls (mow/pause/resume, stop, dock, camera), status and alert banner, mowing settings, schedules, mower info, visual editor.
