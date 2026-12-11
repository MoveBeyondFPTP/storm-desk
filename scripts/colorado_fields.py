"""Full-detail HRRR and ECMWF maps for a Colorado area: total snow, total precip, temperature.

Open-Meteo maps are a sample of a few hundred points. For the home area this builds the models'
full grids instead, so the app can draw them as sharply as the radar:

  HRRR (NOAA, 3 km): 0.025° grid, every hour; newest run plus every 3rd hour's run, last 24 h
  ECMWF IFS (0.1° open data, ~9 km): every 3 h (6 h after 144 h); runs from the last 24 h

Output, per model (hrrr, ecmwf):
  co/<model>/runs/<YYYYMMDDHH>/{temp,precip,snow}.bin.gz   all steps, rows north to south
  co/<model>/manifest.json

Encodings (values are US units, totals count from the start of the run):
  temp   uint8   °F + 60 (255 = missing)
  precip uint16  hundredths of an inch (65535 = missing)
  snow   uint16  tenths of an inch of snow; HRRR's own snowfall, ECMWF's snowfall water x 10

Usage: python3 colorado_fields.py OUT_DIR [hrrr|ecmwf ...]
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
import hrrr_radar as HR  # noqa: E402
import global_radar as GR  # noqa: E402
from hrrr_radar import http, log  # noqa: E402

DOMAIN = (-111.0, 34.5, -100.5, 43.5)  # west, south, east, north: Colorado with room around it
KEEP_HOURS = 24
FIELDS = {
    "temp": {"dtype": "u1", "scale": 1, "offset": -60, "missing": 255},
    "precip": {"dtype": "u2", "scale": 0.01, "offset": 0, "missing": 65535},
    "snow": {"dtype": "u2", "scale": 0.1, "offset": 0, "missing": 65535},
}


def point_grid(res):
    w, s, e, n = DOMAIN
    nx, ny = int(round((e - w) / res)) + 1, int(round((n - s) / res)) + 1
    lons = w + res * np.arange(nx)
    lats = n - res * np.arange(ny)
    return lats, lons


def encode(name, a):
    f = FIELDS[name]
    q = np.rint((a - f["offset"]) / f["scale"])
    hi = f["missing"] - 1
    q = np.where(np.isfinite(q), np.clip(q, 0, hi), f["missing"])
    return q.astype(np.uint8 if f["dtype"] == "u1" else "<u2")


def write_run(out, rid, frames):
    d = os.path.join(out, "runs", rid)
    os.makedirs(d, exist_ok=True)
    for name, arr in frames.items():
        with gzip.open(os.path.join(d, name + ".bin.gz"), "wb", 6) as f:
            f.write(np.ascontiguousarray(encode(name, arr)).tobytes())


# ---------- HRRR ----------
HRRR_RES = 0.025
_hrrr_idx = None


def hrrr_step(init, fh):
    global _hrrr_idx
    url = HR.file_url(init, fh)
    idx = http(url + ".idx")
    if idx is None:
        raise RuntimeError("missing " + url)
    lines = [l.split(":") for l in idx.decode().strip().splitlines()]

    def grab(name, level, want_acc):
        for k, p in enumerate(lines):
            if p[3] == name and p[4] == level and (not want_acc or (p[5].startswith("0-") and "acc" in p[5])):
                end = int(lines[k + 1][1]) - 1 if k + 1 < len(lines) else None
                return HR.decode(http(url, (int(p[1]), end)))
        return None

    t = grab("TMP", "2 m above ground", False)
    if t is None:
        raise RuntimeError("no 2 m temperature in " + url)
    vals, meta = t
    if _hrrr_idx is None:
        rg = HR.Regridder(meta)
        lats, lons = point_grid(HRRR_RES)
        LON, LAT = np.meshgrid(lons, lats)
        x, y = rg.p(LON, LAT)
        i = np.rint((x - rg.x0) / rg.dx).astype(np.int64)
        j = np.rint((y - rg.y0) / rg.dy).astype(np.int64)
        ok = (i >= 0) & (i < rg.nx) & (j >= 0) & (j < rg.ny)
        _hrrr_idx = (np.where(ok, j * rg.nx + np.clip(i, 0, rg.nx - 1), 0), ok)
    flat, ok = _hrrr_idx
    pick = lambda v: np.where(ok, v.ravel()[flat], np.nan)
    out = {"temp": (pick(vals) - 273.15) * 9 / 5 + 32}
    ap = grab("APCP", "surface", True)
    out["precip"] = pick(ap[0]) / 25.4 if ap else np.zeros(flat.shape)
    sn = grab("ASNOW", "surface", True)
    if sn:
        out["snow"] = pick(sn[0]) * 39.37
    else:
        we = grab("WEASD", "surface", True)
        out["snow"] = pick(we[0]) * 10 / 25.4 if we else np.zeros(flat.shape)
    return out


def hrrr_wanted():
    now = datetime.now(timezone.utc).replace(minute=0, second=0, microsecond=0)
    for back in range(1, 7):
        t = now - timedelta(hours=back)
        h = HR.hours_available(t)
        if h >= HR.FIRST_PUBLISH:
            return t, h, [t] + [t - timedelta(hours=k) for k in range(1, KEEP_HOURS + 1) if (t - timedelta(hours=k)).hour % 3 == 0]
    return None, -1, []


# ---------- ECMWF (0.1°) ----------
EC_RES = 0.1
_ec_cache = {}


def ec01_url(host, init, step, st):
    return "%s/%s/%02dz/ifs/0p1/%s/%s%02d0000-%dh-%s-fc-sfc" % (host, init.strftime("%Y%m%d"), init.hour, st, init.strftime("%Y%m%d"), init.hour, step, st)


def ec01_get(init, step, suffix, rng=None):
    known = GR._ec_streams.get(("0p1", init))
    for st in ([known] if known else GR.ec_streams(init)):
        for host in GR.EC_HOSTS:
            if host in GR._bad_hosts:
                continue
            try:
                b = http(ec01_url(host, init, step, st) + suffix, rng, tries=2)
            except RuntimeError as e:
                log("  ecmwf 0.1°: giving up on", host, e)
                GR._bad_hosts.add(host)
                continue
            if b is not None:
                GR._ec_streams[("0p1", init)] = st
                return b
    return None


def ec_extract(msg, lats, lons):
    h = eccodes.codes_new_from_message(msg)
    try:
        ni, nj = eccodes.codes_get(h, "Ni"), eccodes.codes_get(h, "Nj")
        la1 = eccodes.codes_get(h, "latitudeOfFirstGridPointInDegrees")
        lo1 = eccodes.codes_get(h, "longitudeOfFirstGridPointInDegrees")
        di, dj = eccodes.codes_get(h, "iDirectionIncrementInDegrees"), eccodes.codes_get(h, "jDirectionIncrementInDegrees")
        jpos = eccodes.codes_get(h, "jScansPositively")
        vals = eccodes.codes_get_values(h).reshape(nj, ni)
    finally:
        eccodes.codes_release(h)
    r = np.clip(np.rint(((lats - la1) if jpos else (la1 - lats)) / dj).astype(int), 0, nj - 1)
    c = np.clip(np.rint(((lons - lo1) % 360) / di).astype(int), 0, ni - 1)
    return vals[r[:, None], c[None, :]]


def ec_step(init, step):
    idx = ec01_get(init, step, ".index")
    if idx is None:
        raise RuntimeError("missing 0.1° index %s +%dh" % (init, step))
    entries = [json.loads(l) for l in idx.decode().strip().splitlines()]
    lats, lons = point_grid(EC_RES)

    def grab(p):
        e = next((e for e in entries if e.get("param") == p), None)
        if e is None:
            return None
        return ec_extract(ec01_get(init, step, ".grib2", (e["_offset"], e["_offset"] + e["_length"] - 1)), lats, lons)

    t2 = grab("2t")
    if t2 is None:
        raise RuntimeError("no 2t at +%dh" % step)
    tp, sf = grab("tp"), grab("sf")
    z = np.zeros(t2.shape)
    return {
        "temp": (t2 - 273.15) * 9 / 5 + 32,
        "precip": (tp * 1000 / 25.4) if tp is not None else z,      # m of water -> inches
        "snow": (sf * 1000 / 25.4 * 10) if sf is not None else z,   # m of water -> inches of snow at 10:1
    }


def ec_wanted():
    now = datetime.now(timezone.utc)
    base = now.replace(hour=now.hour - now.hour % 6, minute=0, second=0, microsecond=0)
    for k in range(0, 5):
        t = base - timedelta(hours=6 * k)
        if t > now - timedelta(hours=8):  # 0.1° arrives ~2 h after the 0.25° data
            continue
        last = GR.ec_steps(t)[-1]
        if ec01_get(t, last, ".index") is not None:
            return t, last, [t - timedelta(hours=h) for h in range(0, KEEP_HOURS + 1, 6)]
    return None, -1, []


# ---------- shared driver ----------
def build(model, out_root, deadline):
    out = os.path.join(out_root, "co", model)
    os.makedirs(out, exist_ok=True)
    mpath = os.path.join(out, "manifest.json")
    manifest = json.load(open(mpath)) if os.path.exists(mpath) else {"runs": []}
    runs = {r["id"]: r for r in manifest["runs"]}
    if model == "hrrr":
        latest, latest_last, wanted = hrrr_wanted()
        steps_for = lambda t, last: list(range(0, last + 1))
        full_for = lambda t: HR.run_hours(t.hour)
        avail = lambda t: latest_last if t == latest else HR.hours_available(t)
        step_fn, res = hrrr_step, HRRR_RES
    else:
        latest, latest_last, wanted = ec_wanted()
        steps_for = lambda t, last: GR.ec_steps(t)
        full_for = lambda t: GR.ec_steps(t)[-1]
        avail = lambda t: full_for(t) if ec01_get(t, full_for(t), ".index") is not None else -1
        step_fn, res = ec_step, EC_RES
    if latest is None:
        log(model, "detail: no run ready")
        return False
    changed = False
    done_runs = 0
    for t in wanted:
        rid = t.strftime("%Y%m%d%H")
        have = runs.get(rid)
        if have and have["steps"][-1] >= have.get("full", have["steps"][-1]):
            continue
        if done_runs >= 3 or time.time() > deadline:
            break
        last = avail(t)
        min_last = HR.FIRST_PUBLISH if model == "hrrr" else full_for(t)
        if last < min_last or (have and have["steps"][-1] >= last):
            continue
        steps = [s for s in steps_for(t, last) if s <= last]
        log(model, "detail run", rid, "steps", len(steps))
        try:
            frames = {k: [] for k in FIELDS}
            done_steps = []
            for s in steps:
                if time.time() > deadline:
                    raise RuntimeError("out of time mid-run; it will be redone next job")
                try:
                    st = step_fn(t, s)
                except RuntimeError as e:
                    # HRRR hours can arrive out of order: keep what's unbroken, fill in later.
                    if model != "hrrr" or s <= HR.FIRST_PUBLISH:
                        raise
                    log("  stopping at +%dh (%s)" % (s, e))
                    break
                done_steps.append(s)
                for k in FIELDS:
                    frames[k].append(st[k])
            steps = done_steps
            lats, lons = point_grid(res)
            frames = {k: np.stack(v).reshape(len(steps), len(lats), len(lons)) for k, v in frames.items()}
            write_run(out, rid, frames)
            runs[rid] = {"id": rid, "init": int(t.timestamp()), "steps": steps, "full": full_for(t)}
            changed = True
            done_runs += 1
            log("  max snow %.1f in, max precip %.2f in, temp %d..%d F" % (np.nanmax(frames["snow"]), np.nanmax(frames["precip"]),
                                                                          np.nanmin(frames["temp"]), np.nanmax(frames["temp"])))
        except Exception as e:
            log(model, "detail FAILED", rid, e)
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
        lats, lons = point_grid(res)
        with open(mpath, "w") as f:
            json.dump({"updated": int(time.time()), "domain": DOMAIN,
                       "grid": {"lon0": float(lons[0]), "lat0": float(lats[0]), "d": res, "nx": len(lons), "ny": len(lats)},
                       "fields": FIELDS, "runs": sorted(runs.values(), key=lambda r: -r["init"])}, f, separators=(",", ":"))
        log(model, "detail manifest:", sorted(runs, reverse=True))
    else:
        log(model, "detail up to date")
    return changed


if __name__ == "__main__":
    out_root = sys.argv[1]
    which = sys.argv[2:] or ["hrrr", "ecmwf"]
    deadline = time.time() + 15 * 60
    changed = False
    for m in which:
        try:
            changed = build(m, out_root, deadline) or changed
        except Exception as e:
            log(m, "detail FAILED", e)
    with open(os.environ.get("GITHUB_OUTPUT", os.devnull), "a") as f:
        f.write("changed=%s\n" % ("true" if changed else "false"))
