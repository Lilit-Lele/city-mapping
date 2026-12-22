"""Find 3D models that cover several separate buildings (a whole block or a row of houses in one model),
and test whether they could be split into those buildings by mesh connectivity.

    .venv/bin/python find_block_models.py              # every tile in web/data/manifest.json
    .venv/bin/python find_block_models.py BOS_H_5 ...  # only these tiles

Reads the exported web files (web/data/tiles/), so run export_web.py first; the downloads aren't needed.
Writes data/block_models_review.csv, one row per candidate, the most buildings first.

How:
1. Candidate: at least MIN_BUILDINGS different SAM buildings (main address points, citymap/addresses.py)
   inside the model's outline seen from above.
2. Pieces: the model's triangles split into connected pieces. Small pieces mostly on top of a bigger one
   (roof parts, chimneys) join it; pieces under SLIVER_SQFT are dropped.
3. Verdict, from how many of the SAM buildings end up alone in a piece:
   "splits cleanly" (80% or more), "splits partly" (30% or more), else "not by connectivity"
   (those need another source to split them, e.g. the city's building footprints or the DXF parcels).
First made on 2026-12-16 for the 15 central tiles (it read data/cache/ then).
"""
import argparse
import csv
import sys
import time
from collections import Counter, defaultdict

import numpy as np
import shapely

import export_web
import find_duplicates
from citymap import addresses, loading

OUT = loading.DATA_DIR / "block_models_review.csv"
MIN_BUILDINGS = 3          # different SAM building ids inside the outline to be a candidate
SLIVER_SQFT = 100          # pieces smaller than this seen from above are dropped
MERGE_SHARE = 0.5          # a piece with this share of its area over a bigger piece joins it (roof parts)


def flat_shape(triangles_2d):
    """Triangles (n, 3, 2) seen from above -> one shape (or None if they have no area from above)."""
    area = 0.5 * np.abs((triangles_2d[:, 1, 0] - triangles_2d[:, 0, 0]) * (triangles_2d[:, 2, 1] - triangles_2d[:, 0, 1])
                        - (triangles_2d[:, 2, 0] - triangles_2d[:, 0, 0]) * (triangles_2d[:, 1, 1] - triangles_2d[:, 0, 1]))
    triangles_2d = triangles_2d[area > 0.01]
    if not len(triangles_2d):
        return None
    rings = np.concatenate([triangles_2d, triangles_2d[:, :1]], axis=1)
    shape = shapely.union_all(shapely.make_valid(shapely.polygons(rings)))
    shape = shape.buffer(0.5, join_style="mitre").buffer(-0.5, join_style="mitre")    # close hairline gaps
    return None if shape.is_empty else shape


def pieces_of(points, triangles):
    """The model's connected pieces seen from above, small or overlapping ones merged.
    Out: (number of raw pieces, list of shapes). Points are already one per position in the web file."""
    # Label spreading: every point takes the smallest label among the triangles it's in, until nothing changes.
    point_piece = np.arange(len(points))
    corners = triangles.ravel()
    while True:
        smallest = np.repeat(point_piece[triangles].min(axis=1), 3)
        spread = point_piece.copy()
        np.minimum.at(spread, corners, smallest)
        spread = spread[spread]                                 # jump ahead along the labels: fewer rounds
        if np.array_equal(spread, point_piece):
            break
        point_piece = spread
    triangle_piece = point_piece[triangles[:, 0]]
    shapes = []
    for piece in np.unique(triangle_piece):
        shape = flat_shape(points[triangles[triangle_piece == piece]][:, :, :2])
        if shape is not None:
            shapes.append(shape)
    raw = len(shapes)
    shapes.sort(key=lambda shape: -shape.area)
    merged = []
    for shape in shapes:
        for number, bigger in enumerate(merged):
            if shape.intersection(bigger).area >= MERGE_SHARE * shape.area:
                merged[number] = bigger.union(shape)
                break
        else:
            merged.append(shape)
    return raw, [shape for shape in merged if shape.area >= SLIVER_SQFT]


def buildings_of_tile(path, model_ids):
    """Each building of a web tile file: {Model_ID: (points in feet, triangles numbered within the building)}."""
    header, arrays = export_web.read_tile_file(path)
    low, high = np.array(header["low"]), np.array(header["high"])
    feet = low + arrays["positions"].astype(np.float64) / export_web.LARGEST_UINT16 * (high - low)
    triangles = arrays["triangles"].astype(np.int64)
    triangle_building = arrays["building"][triangles[:, 0]].astype(np.int64)
    order = np.argsort(triangle_building, kind="stable")
    starts = np.searchsorted(triangle_building[order], np.arange(len(model_ids) + 1))
    buildings = {}
    for number, model_id in enumerate(model_ids):
        its_triangles = triangles[order[starts[number]:starts[number + 1]]]
        used = np.unique(its_triangles)
        buildings[model_id] = (feet[used], np.searchsorted(used, its_triangles))
    return buildings


def tile_candidates(tile, model_ids, main, main_points):
    """The review rows of one tile's candidates."""
    catalog = loading.read_catalog(tile)
    buildings = buildings_of_tile(export_web.OUT_DIR / "tiles" / f"{tile}.bin.gz", model_ids)
    outlines = {}
    for model_id, (points, triangles) in buildings.items():
        outline = find_duplicates.outline_of(points, triangles)
        if outline is not None:
            outlines[model_id] = outline
    ids = list(outlines)
    tree = shapely.STRtree([outlines[model_id][0] for model_id in ids])
    point_numbers, shape_numbers = tree.query(main_points, predicate="intersects")
    inside = defaultdict(list)
    for point, shape in zip(point_numbers, shape_numbers):
        inside[ids[shape]].append(point)

    rows = []
    for model_id, hits in inside.items():
        addresses_inside = main.iloc[hits]
        building_ids = set(addresses_inside["building_id"]) - {""}
        if len(building_ids) < MIN_BUILDINGS:
            continue
        shape, z_min, z_max = outlines[model_id]
        raw, pieces = pieces_of(*buildings[model_id])
        per_piece = []
        for piece in pieces:
            within = shapely.contains_xy(piece.buffer(1.0), addresses_inside["x"].to_numpy(), addresses_inside["y"].to_numpy())
            per_piece.append(set(addresses_inside["building_id"][within]) - {""})
        alone = {next(iter(ids_in)) for ids_in in per_piece if len(ids_in) == 1}
        share_alone = len(alone) / len(building_ids)
        verdict = ("not by connectivity" if len(pieces) <= 1 else
                   "splits cleanly" if share_alone >= 0.8 else
                   "splits partly" if share_alone >= 0.3 else "not by connectivity")
        row = catalog.get(model_id, {})
        min_x, min_y, max_x, max_y = shape.bounds
        streets = sorted(set(addresses_inside["full_street_name"]))
        rows.append({
            "model_id": model_id, "name": (row.get("Name") or "").strip(), "tile": tile,
            "size_ft": f"{max_x - min_x:.0f} x {max_y - min_y:.0f}", "footprint_sqft": round(shape.area),
            "height_ft": round(z_max - z_min), "sam_buildings_inside": len(building_ids),
            "sam_main_addresses_inside": len(set(addresses_inside["street"])), "streets": len(streets),
            "addresses": "; ".join(sorted(set(addresses_inside["street"]))[:40]),
            "pieces_raw": raw, "pieces": len(pieces),
            "pieces_with_one_building": sum(1 for ids_in in per_piece if len(ids_in) == 1),
            "pieces_with_several": sum(1 for ids_in in per_piece if len(ids_in) > 1),
            "pieces_with_none": sum(1 for ids_in in per_piece if not ids_in),
            "buildings_alone_in_a_piece": len(alone), "verdict": verdict,
            "google_maps": f"https://www.google.com/maps/search/?api=1&query={row.get('Centr_Lat', '')},{row.get('Centr_Lon', '')}",
        })
    return rows


def main():
    parser = argparse.ArgumentParser(description="Find 3D models that cover several buildings (see the top of this file).")
    parser.add_argument("tiles", nargs="*", help="tile names (default: every exported tile)")
    arguments = parser.parse_args()
    start = time.perf_counter()
    exported = export_web.previous_export(export_web.OUT_DIR)
    tiles = arguments.tiles or list(exported)
    missing = [tile for tile in tiles if tile not in exported]
    if missing:
        sys.exit(f"Not exported to web/data yet: {', '.join(missing)}")

    sam = addresses.load_sam()
    if sam is None:
        sys.exit(f"No SAM address file ({addresses.SAM_FILE.name}) in data/.")
    main_addresses = sam[(sam["relationship_type"].str.strip() == "1") & (sam["unit"].str.strip() == "")].reset_index(drop=True)
    main_points = shapely.points(main_addresses["x"].to_numpy(), main_addresses["y"].to_numpy())

    rows = []
    for tile in tiles:
        model_ids = exported[tile]["layers"]["current"][0]
        found = tile_candidates(tile, model_ids, main_addresses, main_points)
        rows += found
        print(f"{tile}: {len(found)} candidates  ({time.perf_counter() - start:.0f} s)")

    rows.sort(key=lambda row: -row["sam_buildings_inside"])
    with open(OUT, "w", newline="", encoding="utf-8") as file:
        writer = csv.DictWriter(file, fieldnames=list(rows[0]))
        writer.writeheader()
        writer.writerows(rows)
    print(f"\n{OUT.name}: {len(rows)} models over {len(tiles)} tiles")
    for verdict, count in Counter(row["verdict"] for row in rows).most_common():
        print(f"  {verdict:20} {count}")


if __name__ == "__main__":
    main()
