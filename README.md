# Storm Desk

Weather model maps for a phone home screen: HRRR, RRFS, NBM, GFS, ECMWF IFS, ICON, GEM, UKMO and the AI models (ECMWF AIFS, NOAA AIGFS, DWD AICON), for any US state, US region or world region. Pick the latest run or any run from the past 24 hours and scrub through the forecast hours. The Point tab compares every model at one spot.

Open the site in Safari on an iPhone, then tap Share › Add to Home Screen.

## How it works

- No server. The page asks [Open-Meteo](https://open-meteo.com/) for a grid of points across the visible map (all nine fields in one request, so switching fields costs nothing), then paints the grid onto a canvas with state and country borders on top.
- Latest runs come from `api.open-meteo.com`; past runs come from `single-runs-api.open-meteo.com` (Open-Meteo keeps at most one run every 3 hours per model). Past runs never change, so the app saves them on the phone and reuses them.
- Open-Meteo's free tier is for non-commercial use, about 10,000 calls a day; each map point counts as one call. Settings › Map detail trades sharpness for allowance (Fast ≈ 150 points, Balanced ≈ 300, Sharp ≈ 600). Settings shows an estimate of today's use.
- Maps are a sample of each model, not its full grid: about 10–30 km between points over a state. For full-resolution 3 km HRRR maps, see "Full-resolution maps" below.

## Files

- `index.html` — layout and styles (Storm Desk design)
- `app.js` — models, fields, data loading, map painting, point view
- `regions.js` — bounding boxes for 50 states, DC, Puerto Rico, US regions and world regions
- `data/` — state outlines (us-atlas) and country outlines (world-atlas, Natural Earth)
- `vendor/` — d3-geo, d3-array, topojson-client
- `sw.js` — offline support and the past-run cache

## Full-resolution maps (possible later step)

A scheduled GitHub Actions workflow could download NOAA's own GRIB2 files (NOMADS or the NOAA buckets on AWS), cut out chosen regions, render PNG map frames, and publish them to a `data` branch the app reads, the same pattern NWScast uses for its station relay.

Data: Open-Meteo.com (CC BY 4.0), from NOAA, ECMWF, DWD, Environment Canada, the Met Office, Météo-France and JMA. Not affiliated with any of these agencies.
