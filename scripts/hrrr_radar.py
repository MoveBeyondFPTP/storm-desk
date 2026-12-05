"""Build Storm Desk's forecast-radar tiles from NOAA's HRRR files.

Runs in GitHub Actions. For each HRRR run it downloads only five fields per forecast hour
(composite reflectivity and the four precipitation-type flags) from NOAA's public bucket on
AWS, using the .idx files to fetch byte ranges instead of whole 100+ MB files. It regrids them
onto a plain latitude/longitude grid and writes:

  runs/<YYYYMMDDHH>/t_<lat>_<lon>.bin.gz  4°x4° tile at 0.025°, all forecast hours
  runs/<YYYYMMDDHH>/conus.bin.gz           whole domain at 0.1°, all forecast hours
  manifest.json                            what's available, newest run first

Each byte is one grid cell: 0 = no echo; otherwise 1 + type*80 + (dBZ - 5),
type 0 = rain, 1 = snow, 2 = mix (freezing rain or sleet). Rows run north to south.

Usage: python3 hrrr_radar.py OUT_DIR
"""
import gzip
import json
import os
import shutil
import sys
import time
import urllib.request
from datetime import datetime, timedelta, timezone

import numpy as np
import eccodes
from pyproj import Proj

BUCKET = "https://noaa-hrrr-bdp-pds.s3.amazonaws.com"
UA = {"User-Agent": "Storm Desk radar tiles (github.com/MoveBeyondFPTP/storm-desk)"}
LAT0, LAT1, LON0, LON1 = 21, 53, -134, -58  # tiled domain (whole degrees)
TILE_DEG, FINE, COARSE = 4, 0.025, 0.1
TPX = int(round(TILE_DEG / FINE))  # 160 cells per tile side
MIN_DBZ = 5
KEEP_HOURS = 24          # keep runs from the last 24 h ...
KEEP_EVERY = 3           # ... every 3rd hour, plus the newest run
MAX_RUNS_PER_JOB = 3     # backfill a little at a time so a job stays short
FIELDS = [("REFC", "entire atmosphere"), ("CRAIN", "surface"), ("CSNOW", "surface"), ("CFRZR", "surface"), ("CICEP", "surface")]


def log(*a):
    print(time.strftime("%H:%M:%S"), *a, flush=True)


def http(url, rng=None, tries=4):
    for a in range(tries):
        try:
            h = dict(UA)
            if rng:
                h["Range"] = "bytes=%d-%s" % (rng[0], "" if rng[1] is None else rng[1])
            with urllib.request.urlopen(urllib.request.Request(url, headers=h), timeout=60) as r:
                return r.read()
        except urllib.error.HTTPError as e:
            if e.code in (403, 404):
                return None
            err = e
        except Exception as e:  # network hiccup: retry
            err = e
        time.sleep(3 * (a + 1))
    raise RuntimeError("failed %s: %s" % (url, err))


def run_hours(hh):
    return 48 if hh % 6 == 0 else 18


def file_url(init, fh):
    return "%s/hrrr.%s/conus/hrrr.t%02dz.wrfsfcf%02d.grib2" % (BUCKET, init.strftime("%Y%m%d"), init.hour, fh)


def run_complete(init):
    return http(file_url(init, run_hours(init.hour)) + ".idx") is not None


def fetch_fields(init, fh):
    """Return {name: bytes of one GRIB message} for the five fields at one forecast hour."""
    url = file_url(init, fh)
    idx = http(url + ".idx")
    if idx is None:
        raise RuntimeError("missing idx " + url)
    lines = [l.split(":") for l in idx.decode().strip().splitlines()]
    out = {}
    for k, parts in enumerate(lines):
        name, level = parts[3], parts[4]
        for fname, flevel in FIELDS:
            if fname == name and flevel == level and fname not in out:
                start = int(parts[1])
                end = int(lines[k + 1][1]) - 1 if k + 1 < len(lines) else None
                out[fname] = http(url, (start, end))
    missing = [f for f, _ in FIELDS if f not in out]
    if missing:
        raise RuntimeError("fields not found %s in %s" % (missing, url))
    return out


def decode(msg):
    h = eccodes.codes_new_from_message(msg)
    try:
        nx, ny = eccodes.codes_get(h, "Nx"), eccodes.codes_get(h, "Ny")
        vals = eccodes.codes_get_values(h).reshape(ny, nx)
        meta = {k: eccodes.codes_get(h, k) for k in (
            "LoVInDegrees", "Latin1InDegrees", "Latin2InDegrees", "latitudeOfFirstGridPointInDegrees",
            "longitudeOfFirstGridPointInDegrees", "DxInMetres", "DyInMetres", "jScansPositively")}
        meta["nx"], meta["ny"] = nx, ny
        missing = eccodes.codes_get(h, "missingValue")
        vals = np.where(vals == missing, np.nan, vals)
        return vals, meta
    finally:
        eccodes.codes_release(h)


class Regridder:
    """Nearest-neighbour lookup from the HRRR Lambert grid to lat/lon cells."""

    def __init__(self, meta):
        lon0 = meta["LoVInDegrees"]
        lon0 = lon0 - 360 if lon0 > 180 else lon0
        self.p = Proj(proj="lcc", lat_1=meta["Latin1InDegrees"], lat_2=meta["Latin2InDegrees"], lat_0=meta["Latin1InDegrees"],
                      lon_0=lon0, a=6371229, b=6371229)
        la1, lo1 = meta["latitudeOfFirstGridPointInDegrees"], meta["longitudeOfFirstGridPointInDegrees"]
        lo1 = lo1 - 360 if lo1 > 180 else lo1
        self.x0, self.y0 = self.p(lo1, la1)
        self.dx, self.dy = meta["DxInMetres"], meta["DyInMetres"]
        self.nx, self.ny, self.jpos = meta["nx"], meta["ny"], meta["jScansPositively"]

    def index(self, res):
        nlat, nlon = int(round((LAT1 - LAT0) / res)), int(round((LON1 - LON0) / res))
        lats = LAT1 - res * (np.arange(nlat) + 0.5)  # north to south, cell centres
        lons = LON0 + res * (np.arange(nlon) + 0.5)
        LON, LAT = np.meshgrid(lons, lats)
        x, y = self.p(LON, LAT)
        i = np.rint((x - self.x0) / self.dx).astype(np.int64)
        j = np.rint((y - self.y0) / self.dy).astype(np.int64)
        if not self.jpos:
            j = -j
        ok = (i >= 0) & (i < self.nx) & (j >= 0) & (j < self.ny)
        flat = np.where(ok, j * self.nx + np.clip(i, 0, self.nx - 1), 0)
        return flat, ok


def encode(refc, rain, snow, frz, ice):
    dbz = np.nan_to_num(refc, nan=-99)
    t = np.zeros(dbz.shape, np.int32)  # rain by default (also for echo aloft with no surface type)
    t[(np.nan_to_num(frz) > 0.5) | (np.nan_to_num(ice) > 0.5)] = 2
    t[np.nan_to_num(snow) > 0.5] = 1
    lvl = np.clip(np.floor(dbz) - MIN_DBZ, 0, 74).astype(np.int32)
    code = 1 + t * 80 + lvl
    return np.where(dbz >= MIN_DBZ, code, 0).astype(np.uint8)


def process_run(init, out_dir):
    rid = init.strftime("%Y%m%d%H")
    hours = run_hours(init.hour)
    log("run", rid, "hours", hours)
    rg = fine_idx = coarse_idx = None
    fine_frames, coarse_frames = [], []
    for fh in range(hours + 1):
        msgs = fetch_fields(init, fh)
        dec = {k: decode(v) for k, v in msgs.items()}
        if rg is None:
            rg = Regridder(dec["REFC"][1])
            fine_idx, coarse_idx = rg.index(FINE), rg.index(COARSE)
        grid = encode(*(dec[f][0].ravel() for f, _ in FIELDS))
        for (flat, ok), frames in ((fine_idx, fine_frames), (coarse_idx, coarse_frames)):
            frames.append(np.where(ok, grid[flat], 0).astype(np.uint8))
        if fh % 12 == 0:
            log("  f%02d echo cells %d" % (fh, int((grid > 0).sum())))
    fine = np.stack(fine_frames)      # (hours, rows, cols)
    coarse = np.stack(coarse_frames)
    d = os.path.join(out_dir, "runs", rid)
    os.makedirs(d, exist_ok=True)
    with gzip.open(os.path.join(d, "conus.bin.gz"), "wb", 6) as f:
        f.write(coarse.tobytes())
    tiles = []
    for ty, lat in enumerate(range(LAT1 - TILE_DEG, LAT0 - 1, -TILE_DEG)):
        for tx, lon in enumerate(range(LON0, LON1, TILE_DEG)):
            block = fine[:, ty * TPX:(ty + 1) * TPX, tx * TPX:(tx + 1) * TPX]
            if block.shape[1] != TPX or block.shape[2] != TPX or not block.any():
                continue
            name = "%d_%d" % (lat, lon)
            with gzip.open(os.path.join(d, "t_%s.bin.gz" % name), "wb", 6) as f:
                f.write(np.ascontiguousarray(block).tobytes())
            tiles.append(name)
    log("  wrote", len(tiles), "tiles")
    return {"id": rid, "init": int(init.timestamp()), "hours": hours, "tiles": tiles}


def main(out_dir):
    os.makedirs(out_dir, exist_ok=True)
    mpath = os.path.join(out_dir, "manifest.json")
    manifest = json.load(open(mpath)) if os.path.exists(mpath) else {"runs": []}
    have = {r["id"] for r in manifest["runs"]}
    now = datetime.now(timezone.utc).replace(minute=0, second=0, microsecond=0)

    latest = None
    for back in range(1, 7):
        t = now - timedelta(hours=back)
        if t.strftime("%Y%m%d%H") in have or run_complete(t):
            latest = t
            break
    if latest is None:
        log("no complete run found")
        return False
    wanted = [latest] + [latest - timedelta(hours=h) for h in range(1, KEEP_HOURS + 1)
                         if (latest - timedelta(hours=h)).hour % KEEP_EVERY == 0]
    todo = [t for t in wanted if t.strftime("%Y%m%d%H") not in have][:MAX_RUNS_PER_JOB]
    if not todo:
        log("up to date; latest", latest.strftime("%Y%m%d%H"))
        return False
    runs = {r["id"]: r for r in manifest["runs"]}
    for t in todo:
        if not run_complete(t):
            log("not complete yet", t.strftime("%Y%m%d%H"))
            continue
        try:
            r = process_run(t, out_dir)
            runs[r["id"]] = r
        except Exception as e:
            log("FAILED", t.strftime("%Y%m%d%H"), e)
    keep = {t.strftime("%Y%m%d%H") for t in wanted}
    for rid in list(runs):
        if rid not in keep:
            del runs[rid]
    runs_dir = os.path.join(out_dir, "runs")
    if os.path.isdir(runs_dir):
        for rid in os.listdir(runs_dir):
            if rid not in runs:
                shutil.rmtree(os.path.join(runs_dir, rid))
    manifest = {
        "updated": int(time.time()),
        "tile": {"deg": TILE_DEG, "res": FINE, "px": TPX},
        "coarse": {"res": COARSE, "w": int(round((LON1 - LON0) / COARSE)), "h": int(round((LAT1 - LAT0) / COARSE))},
        "domain": [LON0, LAT0, LON1, LAT1],
        "code": {"min_dbz": MIN_DBZ, "types": ["rain", "snow", "mix"], "per_type": 80},
        "runs": sorted(runs.values(), key=lambda r: -r["init"]),
    }
    with open(mpath, "w") as f:
        json.dump(manifest, f, separators=(",", ":"))
    log("manifest runs:", [r["id"] for r in manifest["runs"]])
    return True


if __name__ == "__main__":
    changed = main(sys.argv[1])
    with open(os.environ.get("GITHUB_OUTPUT", os.devnull), "a") as f:
        f.write("changed=%s\n" % ("true" if changed else "false"))
