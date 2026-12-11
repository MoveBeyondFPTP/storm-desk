"""Build Storm Desk's radar layers for the global models.

GFS  (NOAA, AWS bucket noaa-gfs-bdp-pds): composite reflectivity (REFC) and the four
     precipitation-type flags, a true simulated radar.
ECMWF IFS (ECMWF open data, AWS bucket ecmwf-forecasts): the open data has no reflectivity,
     so this uses precipitation rate (tprate) and precipitation type (ptype) and turns the rate
     into a radar-style dBZ with the Marshall-Palmer relation Z = 200 R^1.6.

Both are written as 30°x30° tiles on the models' own 0.25° grid (points at multiples of 0.25°),
all forecast steps in one file per tile:

  <model>/runs/<YYYYMMDDHH>/t_<north>_<west>.bin.gz
  <model>/manifest.json

Byte codes are the same as the HRRR layer: 0 = nothing; else 1 + type*80 + (dBZ - 5),
type 0 rain, 1 snow, 2 mix. Rows run north to south, starting at the tile's north edge.

Usage: python3 global_radar.py OUT_DIR [gfs|ecmwf ...]
"""
import gzip
import json
import os
import shutil
import sys
import time
from datetime import datetime, timedelta, timezone

import numpy as np
import eccodes

sys.path.insert(0, os.path.dirname(__file__))
from hrrr_radar import http, log, MIN_DBZ  # noqa: E402

RES, TILE = 0.25, 30
TPX = int(TILE / RES)          # 120 points per tile side
NLAT, NLON = int(180 / RES), int(360 / RES)  # 720 rows (90 .. -89.75), 1440 cols (-180 .. 179.75)
KEEP_HOURS = 24
MAX_RUNS_PER_JOB = 2


# ---------- decoding a regular lat/lon GRIB message onto the standard global grid ----------
_index_cache = {}


def decode_ll(msg):
    h = eccodes.codes_new_from_message(msg)
    try:
        ni, nj = eccodes.codes_get(h, "Ni"), eccodes.codes_get(h, "Nj")
        la1 = eccodes.codes_get(h, "latitudeOfFirstGridPointInDegrees")
        lo1 = eccodes.codes_get(h, "longitudeOfFirstGridPointInDegrees")
        di = eccodes.codes_get(h, "iDirectionIncrementInDegrees")
        dj = eccodes.codes_get(h, "jDirectionIncrementInDegrees")
        jpos = eccodes.codes_get(h, "jScansPositively")
        vals = eccodes.codes_get_values(h).reshape(nj, ni)
        missing = eccodes.codes_get(h, "missingValue")
        vals = np.where(vals == missing, np.nan, vals)
    finally:
        eccodes.codes_release(h)
    key = (ni, nj, la1, lo1, di, dj, jpos)
    if key not in _index_cache:
        lats = 90 - RES * np.arange(NLAT)
        lons = -180 + RES * np.arange(NLON)
        r = np.rint(((lats - la1) if jpos else (la1 - lats)) / dj).astype(np.int64)
        c = np.rint(((lons - lo1) % 360) / di).astype(np.int64)
        ok_r, ok_c = (r >= 0) & (r < nj), (c >= 0) & (c < ni)
        _index_cache[key] = (np.clip(r, 0, nj - 1), np.clip(c, 0, ni - 1), ok_r[:, None] & ok_c[None, :])
    r, c, ok = _index_cache[key]
    out = vals[r[:, None], c[None, :]]
    return np.where(ok, out, np.nan)


def code_from(dbz, typ):
    dbz = np.nan_to_num(dbz, nan=-99)
    lvl = np.clip(np.floor(dbz) - MIN_DBZ, 0, 74).astype(np.int32)
    return np.where(dbz >= MIN_DBZ, 1 + typ.astype(np.int32) * 80 + lvl, 0).astype(np.uint8)


# ---------- GFS ----------
GFS_BUCKET = "https://noaa-gfs-bdp-pds.s3.amazonaws.com"
GFS_STEPS = list(range(0, 121)) + list(range(123, 241, 3))
GFS_FIELDS = [("REFC", "entire atmosphere"), ("CRAIN", "surface"), ("CSNOW", "surface"), ("CFRZR", "surface"), ("CICEP", "surface")]


def gfs_url(init, fh):
    return "%s/gfs.%s/%02d/atmos/gfs.t%02dz.pgrb2.0p25.f%03d" % (GFS_BUCKET, init.strftime("%Y%m%d"), init.hour, init.hour, fh)


def gfs_complete(init):
    return http(gfs_url(init, GFS_STEPS[-1]) + ".idx") is not None


def gfs_step(init, fh):
    url = gfs_url(init, fh)
    idx = http(url + ".idx")
    if idx is None:
        raise RuntimeError("missing " + url)
    lines = [l.split(":") for l in idx.decode().strip().splitlines()]
    got = {}
    for name, level in GFS_FIELDS:
        cands = [k for k, p in enumerate(lines) if p[3] == name and p[4] == level]
        cands.sort(key=lambda k: "ave" in lines[k][5])  # prefer the instantaneous field
        if not cands:
            got[name] = None
            continue
        k = cands[0]
        end = int(lines[k + 1][1]) - 1 if k + 1 < len(lines) else None
        got[name] = decode_ll(http(url, (int(lines[k][1]), end)))
    if got["REFC"] is None:
        raise RuntimeError("no REFC in " + url)
    z = lambda a: np.zeros((NLAT, NLON)) if a is None else np.nan_to_num(a)
    typ = np.zeros((NLAT, NLON), np.int32)
    typ[(z(got["CFRZR"]) > 0.5) | (z(got["CICEP"]) > 0.5)] = 2
    typ[z(got["CSNOW"]) > 0.5] = 1
    return code_from(got["REFC"], typ)


# ---------- ECMWF IFS (open data) ----------
EC_HOSTS = ["https://ecmwf-forecasts.s3.eu-central-1.amazonaws.com", "https://data.ecmwf.int/forecasts"]


_ec_streams = {}
_bad_hosts = set()


def ec_streams(init):
    # 00/12Z runs are "oper". 06/18Z runs have been published as "scda"; try both names.
    return ["oper"] if init.hour in (0, 12) else ["scda", "oper"]


def ec_steps(init):
    return list(range(0, 145, 3)) + list(range(150, 241, 6)) if init.hour in (0, 12) else list(range(0, 91, 3))


def ec_url(host, init, step, st):
    return "%s/%s/%02dz/ifs/0p25/%s/%s%02d0000-%dh-%s-fc" % (host, init.strftime("%Y%m%d"), init.hour, st, init.strftime("%Y%m%d"), init.hour, step, st)


def ec_get(init, step, suffix, rng=None):
    known = _ec_streams.get(init)
    for st in ([known] if known else ec_streams(init)):
        for host in EC_HOSTS:
            if host in _bad_hosts:
                continue
            try:
                b = http(ec_url(host, init, step, st) + suffix, rng, tries=2)
            except RuntimeError as e:  # e.g. a 503 from one mirror: skip it for the rest of this job
                log("  ecmwf: giving up on", host, "for this job:", e)
                _bad_hosts.add(host)
                continue
            if b is not None:
                _ec_streams[init] = st
                return b
    return None


def ec_complete(init):
    ok = ec_get(init, ec_steps(init)[-1], ".index") is not None
    if not ok:
        log("  ecmwf: no index yet for", init.strftime("%Y%m%d%H"), "step", ec_steps(init)[-1])
    return ok


def ec_step(init, step):
    idx = ec_get(init, step, ".index")
    if idx is None:
        raise RuntimeError("missing ECMWF index %s step %d" % (init, step))
    entries = [json.loads(l) for l in idx.decode().strip().splitlines()]
    got = {}
    for p in ("tprate", "ptype"):
        e = next((e for e in entries if e.get("param") == p), None)
        got[p] = None if e is None else decode_ll(ec_get(init, step, ".grib2", (e["_offset"], e["_offset"] + e["_length"] - 1)))
    if got["tprate"] is None:
        return np.zeros((NLAT, NLON), np.uint8)  # step 0 has no rate
    rate = np.nan_to_num(got["tprate"]) * 3600.0  # kg m-2 s-1 -> mm/h
    with np.errstate(divide="ignore"):
        dbz = np.where(rate >= 0.05, 10 * np.log10(200 * np.power(np.maximum(rate, 1e-6), 1.6)), -99)
    pt = np.nan_to_num(got["ptype"]) if got["ptype"] is not None else np.zeros_like(rate)
    typ = np.zeros(rate.shape, np.int32)
    typ[np.isin(pt, (3, 4, 7, 8, 12))] = 2   # freezing rain, mixed ice, rain/snow mix, ice pellets, freezing drizzle
    typ[np.isin(pt, (5, 6))] = 1             # snow, wet snow
    return code_from(dbz, typ)


MODELS = {
    "gfs": {"every": 6, "complete": gfs_complete, "steps": lambda init: GFS_STEPS, "step": gfs_step, "lag": 3},
    "ecmwf": {"every": 6, "complete": ec_complete, "steps": ec_steps, "step": ec_step, "lag": 6},
}


def write_tiles(frames, d):
    os.makedirs(d, exist_ok=True)
    tiles = []
    for ty, north in enumerate(range(90, -90, -TILE)):
        for tx, west in enumerate(range(-180, 180, TILE)):
            block = frames[:, ty * TPX:(ty + 1) * TPX, tx * TPX:(tx + 1) * TPX]
            if not block.any():
                continue
            name = "%d_%d" % (north, west)
            with gzip.open(os.path.join(d, "t_%s.bin.gz" % name), "wb", 6) as f:
                f.write(np.ascontiguousarray(block).tobytes())
            tiles.append(name)
    return tiles


def build(model, out_root, deadline):
    cfg = MODELS[model]
    out = os.path.join(out_root, model)
    os.makedirs(out, exist_ok=True)
    mpath = os.path.join(out, "manifest.json")
    manifest = json.load(open(mpath)) if os.path.exists(mpath) else {"runs": []}
    runs = {r["id"]: r for r in manifest["runs"]}
    now = datetime.now(timezone.utc)
    base = now.replace(hour=now.hour - now.hour % cfg["every"], minute=0, second=0, microsecond=0)
    latest = None
    for k in range(0, 4):
        t = base - timedelta(hours=cfg["every"] * k)
        if t > now - timedelta(hours=cfg["lag"]):
            continue
        if t.strftime("%Y%m%d%H") in runs or cfg["complete"](t):
            latest = t
            break
    if latest is None:
        log(model, "no complete run found")
        return False
    wanted = [latest - timedelta(hours=h) for h in range(0, KEEP_HOURS + 1, cfg["every"])]
    todo = [t for t in wanted if t.strftime("%Y%m%d%H") not in runs][:MAX_RUNS_PER_JOB]
    changed = False
    for t in todo:
        if time.time() > deadline:
            log(model, "out of time; the rest next job")
            break
        if not cfg["complete"](t):
            log(model, "not complete", t.strftime("%Y%m%d%H"))
            continue
        rid, steps = t.strftime("%Y%m%d%H"), cfg["steps"](t)
        log(model, "run", rid, "steps", len(steps))
        try:
            frames = np.zeros((len(steps), NLAT, NLON), np.uint8)
            for i, s in enumerate(steps):
                if time.time() > deadline:
                    raise RuntimeError("out of time mid-run; it will be redone next job")
                frames[i] = cfg["step"](t, s)
                if i % 24 == 0:
                    log("  %s +%dh echo cells %d" % (model, s, int((frames[i] > 0).sum())))
            tiles = write_tiles(frames, os.path.join(out, "runs", rid))
            runs[rid] = {"id": rid, "init": int(t.timestamp()), "steps": steps, "tiles": tiles}
            log("  wrote", len(tiles), "tiles")
            changed = True
        except Exception as e:
            log(model, "FAILED", rid, e)
    keep = {t.strftime("%Y%m%d%H") for t in wanted}
    if runs:  # keep the newest run that built, even if a newer one failed
        keep.add(max(runs.values(), key=lambda r: r["init"])["id"])
    for rid in list(runs):
        if rid not in keep:
            del runs[rid]
            changed = True
    rd = os.path.join(out, "runs")
    if os.path.isdir(rd):
        for rid in os.listdir(rd):
            if rid not in runs:
                shutil.rmtree(os.path.join(rd, rid))
    if changed:
        with open(mpath, "w") as f:
            json.dump({"updated": int(time.time()), "grid": {"res": RES, "tile": TILE, "px": TPX, "points": True},
                       "code": {"min_dbz": MIN_DBZ, "types": ["rain", "snow", "mix"], "per_type": 80},
                       "runs": sorted(runs.values(), key=lambda r: -r["init"])}, f, separators=(",", ":"))
        log(model, "manifest runs:", sorted(runs, reverse=True))
    else:
        log(model, "up to date; latest", latest.strftime("%Y%m%d%H"))
    return changed


if __name__ == "__main__":
    out_root = sys.argv[1]
    which = sys.argv[2:] or list(MODELS)
    deadline = time.time() + 22 * 60
    changed = False
    for m in which:
        try:
            changed = build(m, out_root, deadline) or changed
        except Exception as e:
            log(m, "FAILED", e)
    with open(os.environ.get("GITHUB_OUTPUT", os.devnull), "a") as f:
        f.write("changed=%s\n" % ("true" if changed else "false"))
