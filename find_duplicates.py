"""Find 3D buildings that are modeled more than once, and write a list to review.

Run it from the project folder, with the project's Python:

    .venv/bin/python find_duplicates.py                  # every tile of the web page (web/data/manifest.json)
    .venv/bin/python find_duplicates.py BOS_I_6          # only some tiles (quick test)

It READS the tiles' catalogs and buildings (the cache in data/cache/ if a tile still has it, otherwise the
exported web file) and WRITES one file: data/duplicates_review.csv. Open it in a spreadsheet, look at the
rows (the Google Maps link shows the place), and write a decision in "your_decision" if you disagree.

What the web page does with it (export_web.py, dropped_duplicates): for "same_building" and "two_versions"
rows, model b (the older one) is left out of the map, and anything only it has (a name, a parcel, ...) is
copied to model a. "your_decision" changes that for one row: "keep both" (or "not a duplicate") leaves both
in, "drop a" leaves out a instead of b. The other categories are only listed.

Run again, it keeps your decisions, and keeps the rows of models the map leaves out already (they aren't in
the web files any more, so they couldn't be found again).

Every building's outline is its 3D model seen from above (like footprints.model_shape): all its triangles
flattened onto the ground and merged into one shape. Two models are compared by how much their outlines
overlap, never by name or address (the city writes the same address in many ways, and many have no name).

Categories (one row per pair, or per complex):

    same_building       the two outlines are (almost) the same ground and the roofs are at the same height:
                        one building modeled twice. Suggestion: keep the newer model, drop the other.
    two_versions        the same ground, but the roofs are at different heights: two surveys of one building
                        (or one model includes a part the other doesn't). Suggestion: keep the newer; review.
    complex_model       one model covers 2 or more other, separate buildings that are also modeled on their
                        own (e.g. a whole housing development as one model). Suggestion: drop the big model,
                        keep the single buildings; review.
    small_piece_inside  a small model that lies inside a bigger building (an annex, a rooftop part, or a
                        leftover). No suggestion: review.

Two buildings of the same size in different places (a row of identical houses) are never listed: only
outlines that cover the same ground are compared.
"""
import argparse
import csv
import functools
import json
import sys
import time

import numpy as np
import shapely

import export_web
from citymap import config, loading, lookup

OUT_PATH = loading.DATA_DIR / "duplicates_review.csv"

SAME_GROUND_IOU = 0.8         # overlap / combined area of the two outlines: at least this = the same ground
SAME_CENTRE_FT = 5.0          # ... or centres this close, if the sizes are alike (area ratio below)
SAME_CENTRE_AREA_RATIO = 0.5  # smaller area / larger area, for the centre rule
SAME_CENTRE_MIN_IOU = 0.5     # ... and still overlapping at least this much (small pieces side by side, like a
                              # row of columns, have close centres but hardly overlap: they aren't duplicates)
SAME_HEIGHT_FT = 5.0          # roofs within max(5 ft, 10% of the height) = the same height
SAME_HEIGHT_SHARE = 0.10
INSIDE_SHARE = 0.9            # at least 90% of a model's outline under another one = inside it
INSIDE_MAX_AREA_RATIO = 0.5   # ... and at most half its size (bigger ones are pairs, above)
SEPARATE_MIN_AREA_SQFT = 400  # a contained model counts as a separate building (for complex_model) if it is
SEPARATE_MAX_RAISE_FT = 10.0  # at least this big and starts on the ground (not more than this above the big one)
CRACK_FT = 1.0                # gaps narrower than this between a model's triangles are closed (as model_shape)

COLUMNS = ["category", "confidence", "needs_review", "suggestion", "your_decision",
           "overlap_iou", "centre_distance_ft", "contained_count", "contained_names", "contained_ids"]
SIDE = ["tile", "model_id", "name", "address", "parcel_id", "height_ft", "roof_top_ft", "model_dt", "survey_dt", "lod",
        "area_sqft", "google_maps"]
COLUMNS += [f"a_{c}" for c in SIDE] + [f"b_{c}" for c in SIDE]


def read_catalog_rows(tile):
    """The tile's Current catalog rows, one per Model_ID (the first one, as loading.load_building_meshes)."""
    rows = {}
    lowercase = 0
    for model_id, row in loading.read_catalog(tile).items():   # read_catalog keeps one row per Model_ID
        if row["Status"] == "Current":
            rows[model_id] = row
        elif row["Status"].strip().lower() == "current":
            lowercase += 1                                     # not "Current" exactly: not in the cache/page
    return rows, lowercase


@functools.cache
def exported_tiles():
    """The tiles of the web page (export_web.previous_export), read once."""
    return export_web.previous_export(export_web.OUT_DIR)


def outlines(tile):
    """Every Current model of a tile seen from above: {Model_ID: (shape, z_min, z_max)}, from the cache."""
    path = loading.cache_path(tile)
    if not path.exists():                                     # the export deletes it: use the web file
        exported = exported_tiles().get(tile)
        if exported is None:
            print(f"  {tile}: no cache file and not exported (run export_web.py first): skipped")
            return {}
        return export_web.tile_outlines(export_web.OUT_DIR / exported["entry"]["file"], exported["layers"]["current"][0])
    with np.load(path) as data:
        if not np.array_equal(data["origin"], loading.GLOBAL_ORIGIN):
            print(f"  {tile}: the cache was made with another origin: skipped")
            return {}
        ids = [str(i) for i in data["building_ids"]]
        point_counts, face_counts = data["building_point_counts"], data["building_face_counts"]
        points, faces = data["building_points"], data["building_faces"]
    shapes = {}
    p0 = f0 = 0
    for model_id, pc, fc in zip(ids, point_counts, face_counts):
        pts = points[p0:p0 + pc]
        triangles = faces[f0:f0 + fc]
        p0 += pc
        f0 += fc
        outline = outline_of(pts, triangles)
        if outline is not None:
            shapes[model_id] = outline
    return shapes


def outline_of(pts, triangles):
    """One model seen from above: (shape, z_min, z_max), or None if it has no roof or floor area.
    pts: (points, 3) in feet; triangles: (triangles, 3) numbers of points in pts."""
    if len(pts) == 0 or len(triangles) == 0:
        return None
    tri = pts[triangles][:, :, :2]                               # (triangles, 3, x/y)
    # Area seen from above of each triangle: walls are ~0 and are left out.
    a = 0.5 * np.abs((tri[:, 1, 0] - tri[:, 0, 0]) * (tri[:, 2, 1] - tri[:, 0, 1])
                     - (tri[:, 2, 0] - tri[:, 0, 0]) * (tri[:, 1, 1] - tri[:, 0, 1]))
    tri = tri[a > 0.01]
    if len(tri) == 0:
        return None
    flat = shapely.polygons(np.concatenate([tri, tri[:, :1]], axis=1))
    shape = shapely.union_all(shapely.make_valid(flat))
    shape = shape.buffer(CRACK_FT / 2, join_style="mitre").buffer(-CRACK_FT / 2, join_style="mitre")
    if shape.is_empty:
        return None
    return shape, float(pts[:, 2].min()), float(pts[:, 2].max())


def parcel_addresses(tiles):
    """{(tile, Model_ID): the parcel's street address} from the property records, as the web page shows for
    buildings the catalog doesn't name (export_web.parcel_address). The first catalog row of each Model_ID."""
    catalog = lookup.add_assessment(lookup.load_catalog(tiles), lookup.load_assessment())
    catalog["Address"] = export_web.parcel_address(catalog)
    addresses = {}
    for tile, model_id, address in zip(catalog["tile"], catalog["Model_ID"], catalog["Address"]):
        addresses.setdefault((tile, model_id), address if isinstance(address, str) else "")
    return addresses


def label(b):
    """A building's name, else its parcel address, for the list of buildings inside a complex."""
    return b["row"]["Name"].strip() or b["address"] or "(no name)"


def number(text):
    try:
        return float(text)
    except (TypeError, ValueError):
        return None


def describe(b):
    """One side's columns."""
    row = b["row"]
    height = number(row["Height_Ft"])
    if height is None and number(row["Z_Max_Ft"]) is not None:
        height = number(row["Z_Max_Ft"]) - (number(row["Z_MIn_Ft"]) or 0.0)
    lat, lon = row["Centr_Lat"], row["Centr_Lon"]
    return {
        "tile": b["tile"], "model_id": b["id"], "name": row["Name"].strip(), "address": b["address"],
        "parcel_id": row["Parcel_ID"],
        "height_ft": None if height is None else round(height), "roof_top_ft": round(b["top"]),
        "model_dt": row["Model_Dt"], "survey_dt": row["Survey_Dt"], "lod": row["Model_LOD"],
        "area_sqft": round(b["area"]),
        "google_maps": f"https://www.google.com/maps/search/?api=1&query={lat},{lon}" if lat and lon else "",
    }


def newer_first(a, b):
    """(keep, drop): the newer model (Model_Dt), then the more detailed (LOD), then the named one."""
    def rank(x):
        row = x["row"]
        return (row["Model_Dt"] or "", number(row["Model_LOD"]) or 0.0, bool(row["Name"].strip()))
    return (b, a) if rank(b) > rank(a) else (a, b)


def find(tiles):
    buildings = []
    lowercase = 0
    addresses = parcel_addresses(tiles)
    for tile in tiles:
        start = time.perf_counter()
        rows, low = read_catalog_rows(tile)
        lowercase += low
        shapes = outlines(tile)
        for model_id, (shape, z_min, z_max) in shapes.items():
            if model_id not in rows:
                continue
            buildings.append({"tile": tile, "id": model_id, "row": rows[model_id], "shape": shape,
                              "address": addresses.get((tile, model_id), ""),
                              "area": shape.area, "bottom": z_min, "top": z_max, "centre": shape.centroid})
        print(f"  {tile}: {len(shapes)} models ({time.perf_counter() - start:.0f} s)")
    print(f"{len(buildings)} Current models with an outline"
          + (f" ({lowercase} more are written 'current' in lower case: not in the page, not checked)" if lowercase else ""))

    tree = shapely.STRtree([b["shape"] for b in buildings])
    left, right = tree.query([b["shape"] for b in buildings], predicate="intersects")
    pairs, inside = [], {}                                    # inside: big index -> [(small index, share)]
    for i, j in zip(left, right):
        if i >= j:
            continue
        a, b = buildings[i], buildings[j]
        common = a["shape"].intersection(b["shape"]).area
        if common <= 0:
            continue
        iou = common / (a["area"] + b["area"] - common)
        centre = a["centre"].distance(b["centre"])
        ratio = min(a["area"], b["area"]) / max(a["area"], b["area"])
        if iou >= SAME_GROUND_IOU or (centre <= SAME_CENTRE_FT and ratio >= SAME_CENTRE_AREA_RATIO
                                      and iou >= SAME_CENTRE_MIN_IOU):
            height = max(a["top"] - a["bottom"], b["top"] - b["bottom"], 1.0)
            same = abs(a["top"] - b["top"]) <= max(SAME_HEIGHT_FT, SAME_HEIGHT_SHARE * height)
            pairs.append((i, j, iou, centre, same))
        elif ratio <= INSIDE_MAX_AREA_RATIO:
            big, small = (i, j) if a["area"] >= b["area"] else (j, i)
            share = common / buildings[small]["area"]
            if share >= INSIDE_SHARE:
                inside.setdefault(big, []).append((small, share))

    out = []
    for i, j, iou, centre, same in pairs:
        keep, drop = newer_first(buildings[i], buildings[j])
        row = {"category": "same_building" if same else "two_versions", "confidence": round(iou, 3),
               "needs_review": "no" if same else "yes", "overlap_iou": round(iou, 3),
               "centre_distance_ft": round(centre, 1),
               "suggestion": f"keep {keep['id']}, drop {drop['id']}"}
        out.append(row | side("a", keep) | side("b", drop))

    for big, smalls in inside.items():
        B = buildings[big]
        separate = [(s, share) for s, share in smalls if buildings[s]["area"] >= SEPARATE_MIN_AREA_SQFT
                    and buildings[s]["bottom"] <= B["bottom"] + SEPARATE_MAX_RAISE_FT]
        if len(separate) >= 2:
            covered = shapely.union_all([buildings[s]["shape"] for s, _ in separate]).intersection(B["shape"]).area
            names = [label(buildings[s]) for s, _ in separate]
            out.append({"category": "complex_model", "confidence": round(covered / B["area"], 3),
                        "needs_review": "yes", "contained_count": len(separate),
                        "contained_names": "; ".join(names),
                        "contained_ids": " ".join(buildings[s]["id"] for s, _ in separate),
                        "suggestion": f"drop {B['id']} (the whole complex), keep the {len(separate)} single buildings"}
                       | side("a", B))
            listed = {s for s, _ in separate}
        else:
            listed = set()
        for s, share in smalls:
            if s in listed:
                continue
            out.append({"category": "small_piece_inside", "confidence": round(share, 3), "needs_review": "yes",
                        "suggestion": "", "overlap_iou": None}
                       | side("a", B) | side("b", buildings[s]))

    order = {"same_building": 0, "two_versions": 1, "complex_model": 2, "small_piece_inside": 3}
    out.sort(key=lambda r: (order[r["category"]], -r["confidence"]))
    return out


def pair_key(row):
    """A row's two models, in either order: (tile, Model_ID) of side a and of side b."""
    return frozenset([(row.get("a_tile"), row.get("a_model_id")), (row.get("b_tile"), row.get("b_model_id"))])


def carry_over(rows):
    """Keep what an earlier data/duplicates_review.csv had that this run can't know:
    - your_decision, for the same two models;
    - the rows of models the web page leaves out already (manifest "dropped"): they aren't in the web
      files any more, so this run doesn't find them, but the export still needs their rows."""
    if not OUT_PATH.exists():
        return rows
    with open(OUT_PATH, newline="", encoding="utf-8-sig") as f:
        old = list(csv.DictReader(f))
    decisions = {pair_key(row): row["your_decision"] for row in old if (row.get("your_decision") or "").strip()}
    for row in rows:
        if pair_key(row) in decisions:
            row["your_decision"] = decisions[pair_key(row)]
    dropped = {(entry["name"], model_id) for entry in
               json.loads((export_web.OUT_DIR / "manifest.json").read_text(encoding="utf-8"))["tiles"]
               for model_id in entry.get("dropped", [])} if (export_web.OUT_DIR / "manifest.json").exists() else set()
    found = {pair_key(row) for row in rows}
    kept = [row for row in old if pair_key(row) not in found and pair_key(row) & dropped]
    if kept:
        print(f"Kept {len(kept)} row(s) of the earlier list whose model the web page already leaves out.")
    return rows + kept


def side(prefix, building):
    return {f"{prefix}_{k}": v for k, v in describe(building).items()}


def main():
    parser = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    parser.add_argument("tiles", nargs="*", help="tile names (default: every tile of the web page)")
    args = parser.parse_args()
    tiles = args.tiles or list(exported_tiles()) or config.BLOCK_TILES
    rows = find(tiles)
    rows = carry_over(rows)
    with open(OUT_PATH, "w", newline="", encoding="utf-8-sig") as f:   # -sig: Excel reads the accents right
        writer = csv.DictWriter(f, fieldnames=COLUMNS, extrasaction="ignore")
        writer.writeheader()
        writer.writerows(rows)
    counts = {}
    for r in rows:
        counts[r["category"]] = counts.get(r["category"], 0) + 1
    print(f"Wrote {OUT_PATH} ({len(rows)} rows): " + ", ".join(f"{n} {c}" for c, n in counts.items()))


if __name__ == "__main__":
    sys.exit(main())
