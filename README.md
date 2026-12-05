# Storm Desk

Weather model maps for a phone home screen: HRRR, RRFS, NBM, GFS, ECMWF IFS, ICON, GEM, UKMO and the AI models (ECMWF AIFS, NOAA AIGFS, DWD AICON), for any US state, US region or world region. Pick the latest run or any run from the past 24 hours and scrub through the forecast hours. The Point tab compares every model at one spot.

Open the site in Safari on an iPhone, then tap Share › Add to Home Screen.

## How it works

- **Radar (opens by default):** HRRR's simulated radar, colored by precipitation type (rain, snow, mix). The `HRRR radar` GitHub Actions job (`.github/workflows/hrrr-radar.yml`, `scripts/hrrr_radar.py`) runs every 15 minutes, pulls just the reflectivity and precipitation-type fields from NOAA's HRRR files on AWS, cuts them into 4° tiles at 0.025° (plus a 0.1° whole-US layer), and publishes them to the `data` branch. It keeps the newest run plus every 3rd hour's run from the last 24 hours. Radar uses no Open-Meteo calls.
- **GFS radar** (true simulated reflectivity) and **ECMWF radar-style** (the IFS open data has no reflectivity, so precipitation rate is converted to dBZ with Z = 200 R^1.6 and colored by ECMWF's precipitation type) are built by the same job (`scripts/global_radar.py`) as 30° tiles on the models' 0.25° grid, runs from the last 24 hours. GFS: hourly to 120 h, then 3-hourly to 240 h. ECMWF: 3-hourly to 144 h, then 6-hourly to 240 h (00Z/12Z).
- **Full-detail Colorado maps:** for HRRR and ECMWF, total snow, total precip, temperature and precip type come from the models' full grids instead of Open-Meteo whenever the map is inside 111–100.5°W, 34.5–43.5°N (Colorado with margin). `scripts/colorado_fields.py` builds them in the same job: HRRR on its 3 km grid (0.025°), ECMWF from its 0.1° open data. HRRR snow is HRRR's own snowfall; ECMWF snow is its snowfall water at 10:1. These cost no Open-Meteo calls; other fields and areas still use Open-Meteo.
- **Precip type** (every Open-Meteo model, including AIFS, AIGFS and AICON): the average precipitation rate over each step, split into rain, snow or mix by how much fell as snow, drawn radar-style. It comes from data each map already downloads, so it costs nothing extra. AI models have 6-hour steps.

- No server. The page asks [Open-Meteo](https://open-meteo.com/) for a grid of points across the visible map (all nine fields in one request, so switching fields costs nothing), then paints the grid onto a canvas with state and country borders on top.
- Latest runs come from `api.open-meteo.com`; past runs come from `single-runs-api.open-meteo.com` (Open-Meteo keeps at most one run every 3 hours per model). Past runs never change, so the app saves them on the phone and reuses them.
- Open-Meteo's free tier is for non-commercial use, about 10,000 calls a day; each map point counts as one call. Settings › Map detail trades sharpness for allowance (Fast ≈ 150 points, Balanced ≈ 300, Sharp ≈ 600). Settings shows an estimate of today's use.
- Maps are a sample of each model, not its full grid: about 10–30 km between points over a state. For full-resolution 3 km HRRR maps, see "Full-resolution maps" below.

## Files

- `index.html` — layout and styles (Storm Desk design)
- `app.js` — models, fields, data loading, map painting, point view
- `regions.js` — bounding boxes for 50 states, DC, Puerto Rico, US regions and world regions
- `data/` — state and county outlines (us-atlas), country outlines (world-atlas), highways (Natural Earth roads)
- `vendor/` — d3-geo, d3-array, topojson-client
- `sw.js` — offline support and the past-run cache

Map layers: county lines and highways (Natural Earth roads, with Interstate and US highway shields) appear on state-sized and smaller maps.

Data: Open-Meteo.com (CC BY 4.0), from NOAA, ECMWF, DWD, Environment Canada, the Met Office, Météo-France and JMA. Not affiliated with any of these agencies.
