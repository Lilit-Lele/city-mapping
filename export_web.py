"""Turn the project's data into small files that a web browser can load (for the web page in web/).

Run it from the project folder, with the project's Python:

    .venv/bin/python export_web.py                      # all tiles of config.BLOCK_TILES, into web/data/
    .venv/bin/python export_web.py --out web_n6/data    # the same files for the older Notebook 6 page
    .venv/bin/python export_web.py BOS_F_6              # only some tiles (quick test)
    .venv/bin/python export_web.py --table-only         # only rewrite the building tables (their columns changed)
    .venv/bin/python export_web.py --rebuild            # make every tile's 3D file and photo again

It WRITES the output folder (default web/data/). A tile whose 3D file and photo are already there is not
made again (that is the slow part): only its building table is rewritten. Add --rebuild after changing how
tiles are made. Files of tiles that are no longer exported are deleted. Nothing in the folder should be
edited by hand: change this script and run it again.

From data/ it reads the downloaded tiles, and it also adds to it, so no notebook is needed for new tiles:
    data/tile_catalogs/<TILE>_catalog.csv.gz   a copy of each tile's catalog.csv
    data/floor_counts.csv                      the floor counts of buildings it doesn't have yet (Notebook 7, Step 1a)
    data/streets/street_segments.geojson       downloaded again when it doesn't cover every tile (Notebook 8, Step 7.2)
The cache files a new tile needs (data/cache/) are deleted once the tile is made.

After a tile is exported, its downloaded folder data/<TILE>/ is only needed again for --rebuild,
--with-annotations or the notebooks: everything else comes from web/data/ and the files above
(data/README.md, "After exporting").

What it writes (all coordinates in feet, Z up, centered on loading.GLOBAL_ORIGIN, like the notebooks):

    data/manifest.json          the list of tiles and the files of each one
    data/search.json            every building of every tile, only what search and Saved need (name, address,
                                tile, height), so the page can find a building whose tile it hasn't loaded
    data/tiles/BOS_F_6.json     the building table of one tile: name, height, land use, ... and each box
    data/tiles/BOS_F_6.bin.gz   buildings + terrain heights of one tile (our own small binary format)
    data/tiles/BOS_F_6_future.bin.gz   the tile's approved / under-construction buildings
    data/tiles/BOS_F_6.jpg      the tile's aerial photo, made smaller
    data/streets.json           street name labels (Notebook 8, Step 7), if the street data was downloaded
    data/annotations.json       your annotations placed in 3D (Notebook 8, Steps 5-6): ONLY with --with-annotations,
                                because they may be personal and anyone who can open the page can read them
    data/building_units.json    extra details, unit positions and known mismatches for buildings in data/buildings/
                                (e.g. Ora Seaport): ONLY with --with-units, because the units come from the
                                building's own floor plates

Why each step exists, and how big things get, is explained next to each function.
"""
import argparse
import gzip
import json
import re
import shutil
import time
from pathlib import Path

import numpy as np
import pandas as pd
import pyvista as pv
import shapely
import shapely.geometry
from PIL import Image

from citymap import addresses, annotations, config, floors, loading, lookup, streets

OUT_DIR = Path(__file__).resolve().parent / "web" / "data"   # web_n6 uses the same files: --out web_n6/data

FUTURE_STATUSES = {"Board Approved", "Under Construction"}   # as in Notebook 6, Step 6.6

TERRAIN_SPACING = 10.0       # feet between two terrain heights (see terrain_heights)
TEXTURE_SIZE = 2048          # pixels per side of each aerial photo on the web (the originals have 5000)
TEXTURE_QUALITY = 80         # JPEG quality, 0-100

LARGEST_UINT16 = 65_535      # the biggest whole number that fits in 2 bytes


# ---------------------------------------------------------------- 1. numbers -> fewer bytes

def quantize(values, low, high):
    """Store numbers between low and high as whole numbers 0 ... 65,535 (2 bytes each instead of 8).

    In:  values (any numpy array, in feet) and the range they lie in.
    Out: an array of the same shape, dtype uint16. low becomes 0, high becomes 65,535.

    The browser turns them back with:  feet = low + whole_number / 65,535 * (high - low).
    Precision: a tile is about 5,000 ft wide, so one step is 5,000 / 65,535 = 0.08 ft (about 2 cm).
    Much finer than the models themselves, and a quarter of the size of float64 numbers.
    """
    scaled = (values - low) / (high - low) * LARGEST_UINT16
    return np.round(scaled).astype(np.uint16)


# ---------------------------------------------------------------- 2. buildings

def building_geometry(tile, statuses, drop=frozenset()):
    """Return one tile's buildings, made as small as possible for the browser.

    In:  the tile name and which statuses to load (Current, or the future ones).
    Out: None if the tile has no such buildings, otherwise a dict:
        "model_ids"   list of Model_IDs; building number i in the arrays below is model_ids[i]
        "low", "high" the corners of the box around all points (feet), used by quantize
        "positions"   (points, 3) uint16: every corner point, quantized
        "building"    (points,)   uint16: which building each point belongs to (its number i)
        "triangles"   (triangles, 3) uint32: three point numbers per triangle
        "boxes"       (buildings, 6): x_min, y_min, z_min, x_max, y_max, z_max per building, in feet

    Starts from loading.load_tile_geometry(merged=True), the same data the notebooks show (from the cache).
    Then two things make it smaller:

    1. The OBJ files repeat corner points: a corner shared by 3 walls is stored 3 times. We keep each
       distinct point once *per building*, and renumber the triangles. That removes about 2/3 of the points.
       Points stay per building, so every point still belongs to exactly one building, which is what the
       browser needs to color one building (the same idea as cell_data["building_index"], but per point,
       because WebGL colors points, not triangles).
    2. quantize: 2 bytes per coordinate.
    """
    _, merged, model_ids = loading.load_tile_geometry(tile, statuses, merged=True)
    if len(model_ids) == 0:
        return None
    points = np.asarray(merged.points, dtype=np.float64)
    triangles = merged.regular_faces                         # (triangles, 3) point numbers
    triangle_building = np.asarray(merged.cell_data["building_index"])   # which building each triangle is part of

    # Models left out (drop: duplicates of another model, dropped_duplicates): their triangles go, and the
    # others are numbered again without gaps. Their points go too, below (only corners of kept triangles stay).
    leave_out = [number for number, model_id in enumerate(model_ids) if model_id in drop]
    if leave_out:
        keep = np.ones(len(model_ids), dtype=bool)
        keep[leave_out] = False
        renumber = np.cumsum(keep) - 1
        kept_triangles = keep[triangle_building]
        triangles, triangle_building = triangles[kept_triangles], renumber[triangle_building[kept_triangles]]
        model_ids = [model_id for model_id, kept in zip(model_ids, keep) if kept]
    if len(model_ids) == 0:
        return None
    if len(model_ids) > LARGEST_UINT16:
        raise ValueError(f"{tile}: {len(model_ids)} buildings don't fit in a uint16 building number")

    low = points.min(axis=0)
    high = points.max(axis=0)
    positions = quantize(points, low, high)

    # Every triangle corner, as one row: (x, y, z, building). Two corners with the same row are the same
    # point of the same building, so they can share one entry.
    corner_point = triangles.ravel()                          # point number of every corner
    corner_building = np.repeat(triangle_building, 3)         # each triangle's building, for its 3 corners
    corner_rows = np.column_stack([positions[corner_point], corner_building]).astype(np.uint16)

    # np.unique finds the distinct rows. Its outputs:
    #   distinct_rows  each distinct row once (sorted, which mixes up the order of the file)
    #   first_corner   for each distinct row, where it appeared first among the corners
    #   corner_to_row  for each corner, which distinct row it is
    distinct_rows, first_corner, corner_to_row = np.unique(
        corner_rows, axis=0, return_index=True, return_inverse=True)

    # Put the distinct points back in the order they first appear (building by building, as in the file).
    # Points of one building then sit next to each other, which makes the file compress much better.
    file_order = np.argsort(first_corner)                     # distinct rows, in order of appearance
    new_number = np.empty(len(file_order), dtype=np.int64)
    new_number[file_order] = np.arange(len(file_order))       # distinct row -> its new point number
    new_triangles = new_number[corner_to_row.ravel()].reshape(-1, 3)

    kept = distinct_rows[file_order]                          # (points, 4): x, y, z, building
    point_building = kept[:, 3].astype(np.int64)

    # Box around each building, in feet (for "go to" and the camera). Back from quantized to feet.
    feet = low + kept[:, :3].astype(np.float64) / LARGEST_UINT16 * (high - low)
    box_min = np.full((len(model_ids), 3), np.inf)
    box_max = np.full((len(model_ids), 3), -np.inf)
    np.minimum.at(box_min, point_building, feet)              # .at: "for each point, update its building's row"
    np.maximum.at(box_max, point_building, feet)

    return {
        "model_ids": list(model_ids),
        "low": low,
        "high": high,
        "positions": np.ascontiguousarray(kept[:, :3]),
        "building": np.ascontiguousarray(kept[:, 3]),
        "triangles": new_triangles.astype(np.uint32),
        "boxes": np.hstack([box_min, box_max]),
    }


# ---------------------------------------------------------------- 3. terrain

def terrain_heights(tile, spacing=TERRAIN_SPACING):
    """Return the ground height on a regular grid over the tile, quantized, plus what's needed to read it.

    In:  the tile name and the distance between grid points (feet).
    Out: a dict with
        "heights"     (rows * columns,) uint16, the north row first, west to east in each row
                      (the same order as the pixels of the aerial photo)
        "columns", "rows"   size of the grid (501 x 501 for 10 ft)
        "low", "high"       height range, for quantize
        "bounds"            (left, right, bottom, top) of the tile in scene feet

    Why: the terrain OBJ has ~130,000 points and ~260,000 triangles per tile, placed irregularly. Sent as
    it is, that's ~1.7 MB per tile after compression, more than all of a tile's buildings. A grid of
    heights needs no x, y or triangles at all: the browser builds the flat grid itself (a "plane") and
    only lifts each point to its height. ~0.4 MB per tile.

    How the heights are found: the terrain is flattened (z = 0) and its height is kept as a value on each
    point. pyvista's sample() then finds, for each grid point, the triangle it falls in and averages
    that triangle's corner heights (linear interpolation). The few grid points exactly on the tile's
    edge can fall just outside every triangle; they take the height of their nearest neighbor in the grid.

    The aerial photo covers exactly the tile square (checked for all 12 tiles), so the browser can lay
    the photo on the grid corner to corner.
    """
    terrain, _, _ = loading.load_tile_geometry(tile, merged=True)
    points = np.asarray(terrain.points)

    flat = pv.PolyData.from_regular_faces(np.column_stack([points[:, :2], np.zeros(len(points))]),
                                          terrain.regular_faces)
    flat.point_data["height"] = points[:, 2]

    left, right, bottom, top = loading.tile_grid_bounds(tile)            # file coordinates
    left, right = left - loading.GLOBAL_ORIGIN[0], right - loading.GLOBAL_ORIGIN[0]
    bottom, top = bottom - loading.GLOBAL_ORIGIN[1], top - loading.GLOBAL_ORIGIN[1]
    columns = int(round((right - left) / spacing)) + 1
    rows = int(round((top - bottom) / spacing)) + 1

    grid = pv.ImageData(dimensions=(columns, rows, 1), spacing=(spacing, spacing, 1), origin=(left, bottom, 0))
    sampled = grid.sample(flat)
    heights = np.asarray(sampled.point_data["height"]).reshape(rows, columns)   # south row first
    found = np.asarray(sampled.point_data["vtkValidPointMask"]).reshape(rows, columns).astype(bool)
    heights = fill_missing(heights, found)

    heights = heights[::-1]                                  # north row first, like the photo
    low, high = float(heights.min()), float(heights.max())
    if high - low < 1:                                       # a flat tile: avoid dividing by ~0
        high = low + 1
    return {
        "heights": quantize(heights, low, high).ravel(),
        "columns": columns,
        "rows": rows,
        "low": low,
        "high": high,
        "bounds": [left, right, bottom, top],
    }


def fill_missing(heights, found):
    """Give every grid point that wasn't found the height of the nearest found point in its row or column.

    Only a few points on the tile's edge are missing (0.4% for BOS_F_6), so a simple method is enough:
    copy found values into the gaps, first along rows (left -> right, then right -> left), then columns.
    """
    heights = heights.copy()
    found = found.copy()
    if not found.any():
        raise ValueError("No terrain height found at all: is the tile's terrain inside its grid square?")
    for _ in range(2):                                       # rows, then columns (via transposing)
        for direction in (1, -1):
            for row_heights, row_found in zip(heights, found):
                last = None
                order = range(len(row_heights)) if direction == 1 else range(len(row_heights) - 1, -1, -1)
                for i in order:
                    if row_found[i]:
                        last = row_heights[i]
                    elif last is not None:
                        row_heights[i] = last
                        row_found[i] = True
        heights, found = heights.T, found.T
    return heights


# ---------------------------------------------------------------- 4. the tile file format

def write_tile_file(path, header, arrays):
    """Save some numpy arrays and a description of them in one compressed file the browser can read.

    In:  the file path, a dict of extra information (header), and {name: numpy array}.
    Out: the file size in bytes.

    The file, before compression, is:
        4 bytes            the length N of the description, as a whole number (little-endian uint32)
        N bytes            the description, as JSON text: the header plus, for each array, its type,
                           shape and where its bytes start
        the arrays' bytes  one after another, exactly as numpy holds them in memory

    The browser reads the description, then makes each array with no copying or converting, e.g.
    new Uint16Array(buffer, start, count). That's why every start is a multiple of 4 bytes: JavaScript
    requires it for 4-byte numbers (uint32). The whole file is then gzip-compressed; the browser
    decompresses it itself (DecompressionStream), so it works on any host, including Cloudflare Pages.

    Why not glTF, the standard 3D format? It would work too, but it needs extra rules (extensions) for
    the 2-byte positions and the building numbers. This format is ~30 lines on each side and easy to check.
    """
    descriptions = {}
    start = 0
    blobs = []
    for name, array in arrays.items():
        array = np.ascontiguousarray(array)
        if array.dtype.byteorder == ">":
            raise ValueError("big-endian arrays aren't supported")   # never happens on Intel / Apple chips
        data = array.tobytes()
        descriptions[name] = {"dtype": array.dtype.name, "shape": list(array.shape), "start": start}
        padding = (-len(data)) % 4                           # zeros so the next array starts at a multiple of 4
        blobs.append(data + b"\0" * padding)
        start += len(data) + padding

    text = json.dumps({**header, "arrays": descriptions}).encode("utf-8")
    text += b" " * ((-len(text)) % 4)                        # so the arrays start at a multiple of 4 too
    content = len(text).to_bytes(4, "little") + text + b"".join(blobs)
    compressed = gzip.compress(content, compresslevel=9, mtime=0)   # mtime=0: same input -> same file
    path.write_bytes(compressed)
    return len(compressed)


def read_tile_file(path):
    """Read a file written by write_tile_file. Out: (header, {name: numpy array})."""
    content = gzip.decompress(path.read_bytes())
    length = int.from_bytes(content[:4], "little")
    header = json.loads(content[4:4 + length])
    arrays = {}
    for name, description in header["arrays"].items():
        count = int(np.prod(description["shape"]))
        arrays[name] = np.frombuffer(content, dtype=description["dtype"], count=count,
                                     offset=4 + length + description["start"]).reshape(description["shape"])
    return header, arrays


def as_floats(values, digits=2):
    """numpy numbers -> a plain list of rounded Python floats, so json.dumps can write them."""
    return [round(float(v), digits) for v in values]


def export_buildings(tile, statuses, path):
    """Write one tile's buildings (Current, or future) to path. Returns (model_ids, boxes, bytes) or None."""
    geometry = building_geometry(tile, statuses)
    if geometry is None:
        return None
    header = {"tile": tile, "low": as_floats(geometry["low"]), "high": as_floats(geometry["high"])}
    arrays = {name: geometry[name] for name in ("positions", "building", "triangles")}
    size = write_tile_file(path, header, arrays)
    return geometry["model_ids"], geometry["boxes"], size


def export_terrain_and_buildings(tile, path, drop=frozenset()):
    """Write one tile's terrain heights and today's buildings (without those in drop) into one file.
    Returns (model_ids, boxes, bytes, bounds), bounds = the tile's (left, right, bottom, top) in scene feet."""
    geometry = building_geometry(tile, loading.DEFAULT_STATUSES, drop)
    terrain = terrain_heights(tile)
    header = {
        "tile": tile,
        "low": as_floats(geometry["low"]),
        "high": as_floats(geometry["high"]),
        "terrain": {key: terrain[key] for key in ("columns", "rows", "low", "high", "bounds")},
    }
    arrays = {name: geometry[name] for name in ("positions", "building", "triangles")}
    arrays["terrain_heights"] = terrain["heights"]
    size = write_tile_file(path, header, arrays)
    return geometry["model_ids"], geometry["boxes"], size, header["terrain"]["bounds"]


# ---------------------------------------------------------------- 5. aerial photos

def export_photo(tile, path, size=TEXTURE_SIZE, quality=TEXTURE_QUALITY):
    """Save a smaller copy of the tile's aerial photo. Returns the file size in bytes.

    The originals are 5000 x 5000 pixels (1 pixel = 1 ft) and 20 MB each. Many phones and laptops can't
    use images over 4096 pixels on the GPU, and 12 x 20 MB is too much to download. 2048 pixels (about
    2.4 ft per pixel) is ~1 MB per tile and still shows streets, trees and roofs.
    """
    with Image.open(loading.ground_image_path(tile, "aerial")) as image:
        small = image.convert("RGB").resize((size, size), Image.LANCZOS)   # LANCZOS: sharp downscaling
    small.save(path, quality=quality, optimize=True)
    return path.stat().st_size


# ---------------------------------------------------------------- 6. the building table

# Columns of buildings.json, in order: our name -> catalog column (after lookup.add_assessment).
BUILDING_COLUMNS = {
    "id": "Model_ID",
    "name": "Name",
    "status": "Status",
    "struct_type": "StructType",
    "struct_use": "StructUse",
    "height_ft": "Height_Ft",
    "floors": "Floors",
    "land_use_code": "Land_Use_Code",
    "land_use": "Land_Use",
    "year_built": "Year_Built",
    "lat_lon": "Lat_Lon",          # [latitude, longitude], from the catalog's Google Maps link (lat_lon_of_link)
    # For the page's drawn walls and windows (web/facade.js): the city's assessment values, and our material.
    "ext_finish": "Ext_Finish",
    "structure_class": "Structure_Class",
    "res_units": "Res_Units",
    "com_units": "Com_Units",
    "material": "Material",
    "address": "Address",          # the parcel's street address (for buildings the catalog doesn't name)
    "sam_address": "Sam_Address",  # the city's address points inside the building (citymap/addresses.py)
    "part_of": "Part_Of",          # the main model of the building this model is a part of (building_groups.csv)
}

# Models that are parts of one building (e.g. a building modeled twice, or its low pieces): the page colors,
# selects and describes them as their main model. One row per part: main_model_id, part_model_id, note.
BUILDING_GROUPS_FILE = loading.DATA_DIR / "annotations" / "building_groups.csv"


def building_groups(catalog):
    """The main Model_ID of every catalog row that is a part of another building (building_groups.csv), else None."""
    if not BUILDING_GROUPS_FILE.exists():
        return [None] * len(catalog)
    groups = pd.read_csv(BUILDING_GROUPS_FILE, dtype=str).dropna(subset=["main_model_id", "part_model_id"])
    main_of = dict(zip(groups["part_model_id"].str.strip(), groups["main_model_id"].str.strip()))
    print(f"Building groups: {len(main_of):,} parts joined to {len(set(main_of.values())):,} buildings")
    return [main_of.get(model_id) for model_id in catalog["Model_ID"]]


def sam_addresses(catalog, tiles, outlines):
    """The SAM street address of every catalog row (citymap/addresses.py): "725 Albany St", or None (no address
    point inside, the model covers a whole block or campus, or a future building, which has no outline yet).
    outlines(tile) -> {Model_ID: (shape seen from above, z_min, z_max)} (tile_outlines).
    Without the SAM file (data/live_street_address_management_sam_addresses.csv) every value is None."""
    current = catalog_rows(catalog, loading.DEFAULT_STATUSES)
    chosen, statistics = addresses.building_addresses(tiles, outlines,
                                                      current["Parcel_ID"].to_dict(), current["Name"].to_dict())
    if statistics is None:
        print(f"No SAM address file ({addresses.SAM_FILE.name}): buildings get no sam_address.")
    else:
        found = sum(1 for address, _ in chosen.values() if address)
        print(f"SAM addresses: {found:,} of {statistics['models']:,} buildings; {statistics['points_in_area']:,} address "
              f"points in the area, {statistics['points_in_area_on_no_building']:,} on no building")
    by_id = {model_id: address for model_id, (address, _) in chosen.items()}
    current_ids = set(current.index)
    return [by_id.get(model_id) if model_id in current_ids and status in loading.DEFAULT_STATUSES else None
            for model_id, status in zip(catalog["Model_ID"], catalog["Status"])]


def parcel_address(catalog):
    """The parcel's street address of every catalog row, as the catalog writes names: "205-207 LEXINGTON ST",
    "12A BEACON ST", "COLUMBUS AV" (no number). None without a parcel or a street name."""
    def one(row):
        street = row["St_Name"]
        if not isinstance(street, str) or not street.strip():
            return None
        number = row["St_Num"] if isinstance(row["St_Num"], str) else ""
        number += row["St_Alpha"] if isinstance(row["St_Alpha"], str) else ""
        if isinstance(row["St_Num2"], str) and row["St_Num2"].strip() and number:
            number += f"-{row['St_Num2'].strip()}"
        return f"{number} {street.strip().upper()}".strip()
    return catalog.apply(one, axis=1)

# The assessment's exterior finishes (both its letter codes and its older number codes) -> the few wall
# materials the page draws. "O - Other" and empty finishes are decided by facade_material's fallback.
FINISH_MATERIALS = {
    "brick": ["B - Brick/Stone", "01 - Brick", "V - Brck/Stn Venr", "02 - Stone", "07 - Stone/Marble", "13 - Br Sill/Sash"],
    "siding": ["M - Vinyl", "C - Cement Board", "A - Asbestos", "P - Asphalt", "U - Alum Siding", "10 - Alum/Vinyl",
               "11 - Metal Siding", "15 - Corrug Siding", "16 - Cement Board"],
    "wood": ["W - Wood Shake", "F - Frame/Clapbrd", "09 - Wood Siding"],
    "glass": ["G - Glass", "06 - Metal/Glass", "05 - Concr & Glass"],
    "concrete": ["S - Stucco", "08 - Stucco", "03 - Poured Concr", "04 - Precast Concr", "12 - Conc Block", "K - Concrete",
                 "14 - Hollow Tile"],
}
MATERIAL_OF_FINISH = {finish: material for material, finishes in FINISH_MATERIALS.items() for finish in finishes}
GLASS_TOWER_FT = 150          # without a known finish, offices and commercial buildings taller than this are glass


def facade_material(catalog):
    """The wall material of every catalog row: brick, siding, wood, glass or concrete (None for walls, docks, bridges).

    From the exterior finish when the city has one. Otherwise: a steel frame taller than 100 ft, or an office /
    commercial building taller than GLASS_TOWER_FT, is glass; everything else "unknown" (drawn in the plain
    building color with windows: grey on the page means a recorded concrete finish).
    """
    known = catalog["Ext_Finish"].map(MATERIAL_OF_FINISH)
    land_use = catalog["Land_Use"].fillna("")
    office = land_use.str.contains("OFFICE|COMM|RET/WHSL|HOTEL|BANK", regex=True)
    steel = catalog["Structure_Class"].fillna("").str.startswith("A")
    tall = catalog["Height_Ft"]
    guess = np.where((steel & (tall > 100)) | (office & (tall > GLASS_TOWER_FT)), "glass", "unknown")
    material = known.fillna(pd.Series(guess, index=catalog.index))
    return material.where(catalog["StructType"] == "Building")


def catalog_rows(catalog, statuses):
    """One catalog row per Model_ID, among the rows with a Status in statuses (the first one, by file order).

    The same rule as lookup.get_building: a few Model_IDs have several rows (Notebook 5, Step 2.4).
    Out: a DataFrame indexed by Model_ID.
    """
    rows = catalog[catalog["Status"].isin(statuses)]
    return rows.drop_duplicates("Model_ID").set_index("Model_ID")


def json_value(value):
    """One table value -> something json.dumps can write. Empty values become null."""
    if isinstance(value, (list, tuple)):
        return list(value)
    if value is None or (not isinstance(value, str) and pd.isna(value)):
        return None
    if isinstance(value, (np.integer, int)):
        return int(value)
    if isinstance(value, (np.floating, float)):
        return round(float(value), 1)
    return str(value)


# Each building's floor plan (citymap/floors.py, floor_plan): where floor 1 starts, how many floors, how tall
# floor 1 and the others are, and where the count comes from. With these five numbers the browser can do what
# floors.floor_elevation and floors.floor_at_height do (Notebook 7). Only today's buildings have floor data.
FLOOR_COLUMNS = ["floor_ground", "floor_count", "floor_first", "floor_typical", "floor_source"]


def floor_values(floor_data, model_id):
    """The FLOOR_COLUMNS values of one building, or None for each if it has no floor data (future buildings)."""
    if floor_data is None or model_id not in floor_data["counts"].index:
        return [None] * len(FLOOR_COLUMNS)
    plan = floors.floor_plan(floor_data, model_id)
    return [round(plan["ground"], 2), int(plan["count"]), round(plan["first"], 3), round(plan["typical"], 3), plan["source"]]


GOOGLE_LINK_AT = re.compile(r"@(-?\d+\.\d+),(-?\d+\.\d+)")


def lat_lon_of_link(link):
    """The catalog's Google Maps link ("https://www.google.com/maps/search//@42.3489,-71.1072,263a,...") -> [42.348982,
    -71.10729], or None. The page only needs the two numbers (for its own Google Maps link), not the ~110-character
    link: that link alone was 29% of the building table."""
    found = GOOGLE_LINK_AT.search(link) if isinstance(link, str) else None
    return [round(float(found.group(1)), 6), round(float(found.group(2)), 6)] if found else None


def join_parts_to_main(catalog):
    """A part of a building (building_groups.csv) is drawn in its main model's wall material, so the whole building
    has one look (53 Beacon St, brick, drawn inside 52 Beacon St's concrete, looked like two buildings). Done here
    and not in the page, because the main model can be in a tile the page hasn't loaded."""
    current = catalog_rows(catalog, loading.DEFAULT_STATUSES)
    is_part = (catalog["Part_Of"].notna() & catalog["Status"].isin(loading.DEFAULT_STATUSES)
               & (catalog["StructType"] == "Building") & catalog["Part_Of"].isin(current.index))
    for column in ["Material", "Ext_Finish"]:
        catalog.loc[is_part, column] = catalog.loc[is_part, "Part_Of"].map(current[column]).values


def building_table_rows(layer, model_ids, boxes, rows_by_id, floor_data=None):
    """The building table rows of one tile and layer ("current" or "future").

    Each row: layer, index (the building number in the tile file), the BUILDING_COLUMNS values,
    box (x_min, y_min, z_min, x_max, y_max, z_max in feet), and the FLOOR_COLUMNS values.
    """
    table_rows = []
    for index, model_id in enumerate(model_ids):
        if model_id in rows_by_id.index:
            catalog_row = rows_by_id.loc[model_id]
            values = [model_id] + [json_value(catalog_row[column]) for column in list(BUILDING_COLUMNS.values())[1:]]
        else:                                                # in 3D but not in the catalog (shouldn't happen)
            values = [model_id] + [None] * (len(BUILDING_COLUMNS) - 1)
        table_rows.append([layer, index] + values + [as_floats(boxes[index], 1)] + floor_values(floor_data, model_id))
    return table_rows


TABLE_COLUMNS = ["layer", "index"] + list(BUILDING_COLUMNS) + ["box"] + FLOOR_COLUMNS

# search.json: one row per building of today (future ones aren't searched), every tile. The page searches these
# names, lists the results and opens Saved places without loading the tiles' building tables. tile is a number:
# the tile's place in the file's "tiles" list.
# The rest is for the page's city-wide Highlight / Min. floors count and list (without loading every tile's table):
#   floors  the floor count (buildings only), use  the land use code,
#   flags   1 = a building (not a wall, dock or bridge), 2 = a home the city files under another code (RESIDENTIAL_USES),
#           4 = a part of another building (building_groups.csv: counted and listed as its main model),
#   cx, cy  the middle of the building seen from above, in tens of feet (page coordinates), for its marker.
SEARCH_COLUMNS = ["id", "name", "sam_address", "tile", "index", "height_ft", "floors", "use", "flags", "cx", "cy"]
# As the page's RESIDENTIAL_USES (app.js): homes filed under other land uses.
RESIDENTIAL_USES = {"RES /COMMERCIAL USE", "BOS HOUSING AUTHOR", "DORMITORY  bd", "DORMITORY  rm"}


def clean_text(text):
    """As the page's clean(): words separated by one space, lower case."""
    return " ".join((text or "").split()).lower()


def search_rows(tile_number, table_rows):
    """The search.json rows of one tile's table rows (only today's buildings).

    The name is the catalog name, or the parcel's address for unnamed buildings (as the page shows them). The SAM
    address is left out when it only repeats the name ("6 MARLBOROUGH ST" / "6 Marlborough St"), a third of them.
    """
    at = {column: i for i, column in enumerate(TABLE_COLUMNS)}
    rows = []
    for values in table_rows:
        if values[at["layer"]] != "current":
            continue
        name = values[at["name"]] or values[at["address"]]
        sam = values[at["sam_address"]]
        if sam and clean_text(sam) == clean_text(name):
            sam = None
        height = values[at["height_ft"]]
        building = values[at["struct_type"]] == "Building"
        part = values[at["part_of"]] not in (None, values[at["id"]])
        flags = (1 if building else 0) | (2 if values[at["land_use"]] in RESIDENTIAL_USES else 0) | (4 if part else 0)
        box = values[at["box"]]
        cx, cy = (round((box[0] + box[3]) / 20), round((box[1] + box[4]) / 20)) if box else (None, None)
        rows.append([values[at["id"]], name, sam, tile_number, values[at["index"]], None if height is None else round(height),
                     values[at["floor_count"]] if building else None, values[at["land_use_code"]], flags, cx, cy])
    return rows


# ---------------------------------------------------------------- 7. street names and annotations (Notebook 8)

def export_streets(loaded_tiles, path):
    """Write the street name labels of Notebook 8, Step 7 to path. Returns (labels, bytes), or None without street data.

    The same functions and settings as the notebook (7.5): segments with the same name that touch are joined,
    about one label per 1,000 ft, none on pieces under 150 ft. Each label: name, road class, length of its
    street piece (for the "minimum length" control), x, y, the ground height there and the street's direction
    (angle_deg, so the page can turn the label along the street).
    """
    if not streets.STREETS_FILE.exists():
        print("No street data (data/streets/street_segments.geojson): street names skipped.")
        return None
    named = streets.join_streets(streets.load_streets())
    labels = streets.label_positions(loaded_tiles, named, spacing_ft=1000, min_length_ft=150)
    rows = [[label.name, label.road_class, int(label.length_ft), round(label.x, 1), round(label.y, 1), round(label.ground_ft, 1),
             round(label.angle_deg, 1)]
            for label in labels.itertuples()]
    text = json.dumps({"source": "City of Boston, Boston Street Segments (SAM System), ODC Public Domain (PDDL)",
                       "columns": ["name", "road_class", "length_ft", "x", "y", "ground_ft", "angle_deg"], "rows": rows},
                      separators=(",", ":"))
    path.write_text(text, encoding="utf-8")
    return len(rows), len(text)


def export_annotations(loaded_tiles, floor_data, path):
    """Write your annotations (Notebook 8, Steps 5-6), placed in 3D, to path. Returns (count, bytes).

    Each one is placed with windows.locate, as in the notebook, so the web page gets exactly the notebook's
    spot: its point (2 ft in front of the wall), the wall's bearing and the words ("Floor ~19 of 60, ...").
    Annotations that can't be placed are listed and left out.
    PRIVATE: data/annotations/ is kept out of git because it may hold personal places. Only call this
    when you want them on the web page (export_web.py --with-annotations).
    """
    locations = lookup.building_locations(loaded_tiles)
    placed, problems = annotations.place_annotations(loaded_tiles, locations, floor_data, annotations.load_annotations())
    for annotation, reason in problems:
        print(f"  annotation {annotation['id']} ({annotation['label']}) not placed: {reason}")
    rows = [{"id": annotation["id"], "label": annotation["label"], "note": annotation.get("note", ""),
             "color": annotation.get("color", annotations.DEFAULT_COLOR), "created": annotation.get("created", ""),
             "model_id": annotation["model_id"], "description": spot["description"],
             "floor": int(spot["floor"]), "direction": spot["direction"], "column": int(spot["column"]),
             "point": as_floats(spot["point"], 2), "bearing": round(float(spot["wall"]["bearing"]), 2)}
            for annotation, spot in placed]
    text = json.dumps(rows, indent=1)
    path.write_text(text, encoding="utf-8")
    return len(rows), len(text)


BUILDINGS_DIR = loading.DATA_DIR / "buildings"     # your per-building extras (see export_units)


def issue_list(text, category):
    """ "kind: text | kind: text" (a units-file cell) -> [{"category", "kind", "text"}].
    category: "website" (the website contradicts itself) or "model" (the 3D model can't follow the website)."""
    return [{"category": category, "kind": part.split(":", 1)[0].strip(), "text": part.split(":", 1)[1].strip()}
            for part in str(text).split(" | ") if ":" in part]


def export_units(path):
    """Write the per-building extras of data/buildings/ to path: each building's details and its units.

    For every data/buildings/<Model_ID>_units.csv (one row per unit and wall; start_ft/end_ft measured along
    the wall from its left end seen from outside), it also needs <Model_ID>_walls.csv (each wall's ends in
    view coordinates, written with the units file) and reads <Model_ID>_details.json if there is one
    (name, also_known_as, website, listing_fetched, positions_status, lines, notes). Returns (number of buildings, bytes), or None if there are none.
    The units come from the building's own floor plates: only export them if you may publish that
    (export_web.py --with-units).
    """
    buildings = {}
    for units_file in sorted(BUILDINGS_DIR.glob("*_units.csv")):
        model_id = units_file.name.removesuffix("_units.csv")
        walls_file = BUILDINGS_DIR / f"{model_id}_walls.csv"
        if not walls_file.exists():
            print(f"  {units_file.name}: no {walls_file.name} next to it, skipped")
            continue
        units = pd.read_csv(units_file, dtype={"unit": str, "wall": str})
        for column in ["rent", "max_rent", "available"]:            # units files made before rents were kept
            if column not in units:
                units[column] = None
        text_columns = ["wall", "wall_direction", "status", "note", "bedrooms", "website_issues", "model_notes",
                        "windows_ft", "listed_fetched", "available"]
        units[text_columns] = units[text_columns].astype(object).fillna("").astype(str)
        used_walls = set(units["wall"]) - {""}
        walls = [{"wall": w.wall, "direction": w.direction, "bearing": round(float(w.bearing), 1),
                  "left": [round(float(w.left_x), 2), round(float(w.left_y), 2)],
                  "right": [round(float(w.right_x), 2), round(float(w.right_y), 2)]}
                 for w in pd.read_csv(walls_file).itertuples() if w.wall in used_walls]
        unit_rows = []
        for u in units.itertuples():
            unit_rows.append({
                "unit": u.unit, "floor": int(u.floor), "wall": u.wall, "direction": u.wall_direction,
                "start": json_value(u.start_ft), "end": json_value(u.end_ft), "status": u.status, "note": u.note,
                "bedrooms": u.bedrooms or None, "baths": json_value(u.baths), "listed_sqft": json_value(u.listed_sqft),
                "drawn_sqft": json_value(u.drawn_sqft), "listed_fetched": u.listed_fetched or None,
                "rent": json_value(u.rent), "max_rent": json_value(u.max_rent), "available": u.available or None,
                "notes": [*issue_list(u.website_issues, "website"), *issue_list(u.model_notes, "model")]})
        details_file = BUILDINGS_DIR / f"{model_id}_details.json"
        details = json.loads(details_file.read_text(encoding="utf-8")) if details_file.exists() else {}
        buildings[model_id] = {"details": details, "walls": walls, "units": unit_rows}
        print(f"  {model_id}: {units['unit'].nunique()} units, {len(walls)} walls"
              f"{', details' if details else ''}")
    if not buildings:
        return None
    text = json.dumps({"buildings": buildings}, separators=(",", ":"))
    path.write_text(text, encoding="utf-8")
    return len(buildings), len(text)


# ---------------------------------------------------------------- 8. everything

CLOUDFLARE_FILE_LIMIT = 25 * 1024 * 1024     # Cloudflare Pages refuses files bigger than 25 MiB


DUPLICATES_FILE = loading.DATA_DIR / "duplicates_review.csv"
DROP_CATEGORIES = ("same_building", "two_versions")


def dropped_duplicates():
    """The models left out of the map because another model is the same building (find_duplicates.py).

    For each "same_building" or "two_versions" row of data/duplicates_review.csv: b (the older model) is left
    out and a kept, unless "your_decision" says "keep both" / "not a duplicate" (both stay) or "drop a".
    Out: ({tile: set of Model_IDs to leave out}, [(kept tile, kept id, dropped tile, dropped id), ...]).
    """
    drops, pairs = {}, []
    if not DUPLICATES_FILE.exists():
        return drops, pairs
    review = pd.read_csv(DUPLICATES_FILE, dtype=str, encoding="utf-8-sig").fillna("")
    for row in review[review["category"].isin(DROP_CATEGORIES)].itertuples():
        decision = row.your_decision.strip().lower()
        if "keep both" in decision or "not a duplicate" in decision:
            continue
        keep, drop = ("b", "a") if decision == "drop a" else ("a", "b")
        kept = (getattr(row, f"{keep}_tile"), getattr(row, f"{keep}_model_id"))
        dropped = (getattr(row, f"{drop}_tile"), getattr(row, f"{drop}_model_id"))
        if kept == dropped:
            continue
        drops.setdefault(dropped[0], set()).add(dropped[1])
        pairs.append(kept + dropped)
    return drops, pairs


def fill_from_dropped(rows, pairs):
    """Copy what only a dropped model's catalog row has (a name, a parcel, an address, ...) to the model
    kept in its place, so nothing is lost. rows: catalog rows indexed by Model_ID. Out: how many values."""
    filled = 0
    for _, kept_id, _, dropped_id in pairs:
        if kept_id == dropped_id or kept_id not in rows.index or dropped_id not in rows.index:
            continue
        kept, dropped = rows.loc[kept_id], rows.loc[dropped_id]
        empty = kept.isna() | (kept.astype(str).str.strip() == "")
        has = dropped.notna() & (dropped.astype(str).str.strip() != "")
        columns = list(rows.columns[(empty & has).to_numpy()])
        if columns:
            rows.loc[kept_id, columns] = dropped[columns].to_numpy()
            filled += len(columns)
    return filled


def prepared_catalog(tiles, outlines):
    """The catalog of these tiles with every column the building tables need (BUILDING_COLUMNS)."""
    catalog = lookup.add_assessment(lookup.load_catalog(tiles), lookup.load_assessment())
    catalog["Material"] = facade_material(catalog)
    catalog["Address"] = parcel_address(catalog)
    catalog["Sam_Address"] = sam_addresses(catalog, tiles, outlines)
    catalog["Part_Of"] = building_groups(catalog)
    catalog["Lat_Lon"] = catalog["GoogleLnk"].map(lat_lon_of_link)
    join_parts_to_main(catalog)
    return catalog


def read_table(path):
    """A {"columns", "rows"} JSON file -> a list of dicts, one per row."""
    table = json.loads(path.read_text(encoding="utf-8"))
    return [dict(zip(table["columns"], values)) for values in table["rows"]]


def previous_export(out_dir):
    """The tiles an earlier run already made in out_dir, so they aren't made again.

    Out: {tile: {"entry": its manifest entry, "layers": {layer: (model_ids, boxes)}}}, only for tiles whose 3D file,
    photo (and future file) are all there. The Model_IDs and boxes come from the tile's own table, or from the
    single buildings.json that exports before the per-tile tables wrote.
    """
    manifest_path = out_dir / "manifest.json"
    if not manifest_path.exists():
        return {}
    manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
    old_table = read_table(out_dir / "buildings.json") if (out_dir / "buildings.json").exists() else None
    found = {}
    for entry in manifest["tiles"]:
        files = [entry["file"], entry["photo"]] + ([entry["future_file"]] if entry.get("future_file") else [])
        if not entry.get("bounds") or not all((out_dir / name).exists() for name in files):
            continue
        if entry.get("table") and (out_dir / entry["table"]).exists():
            rows = read_table(out_dir / entry["table"])
        elif old_table is not None:
            rows = [row for row in old_table if row["tile"] == entry["name"]]
        else:
            continue
        by_layer = {}
        for row in rows:
            by_layer.setdefault(row["layer"], {})[row["index"]] = (row["id"], row["box"])
        layers = {}
        for layer, numbered in by_layer.items():
            ordered = [numbered[i] for i in range(len(numbered))]      # building number 0, 1, 2, ... as in the 3D file
            layers[layer] = ([model_id for model_id, _ in ordered], np.array([box for _, box in ordered], dtype=float))
        if "current" in layers:
            found[entry["name"]] = {"entry": entry, "layers": layers}
    return found


def max_floor_count(table_rows):
    """The most floors of any of today's buildings (the page's Min. floors slider goes up to it)."""
    at = {column: i for i, column in enumerate(TABLE_COLUMNS)}
    counts = [values[at["floor_count"]] for values in table_rows if values[at["layer"]] == "current"
              and values[at["floor_count"]] is not None and values[at["struct_type"]] in (None, "Building")]
    return max(counts, default=0)


def remove_stale_files(out_dir, kept):
    """Delete what earlier runs wrote and this one didn't (tiles no longer exported, the old buildings.json)."""
    removed = []
    for path in sorted(out_dir.rglob("*")):
        name = path.relative_to(out_dir).as_posix()
        if path.is_file() and name != "manifest.json" and name not in kept and not name.startswith("."):
            path.unlink()
            removed.append(name)
    if removed:
        print(f"Removed {len(removed)} file(s) no longer exported: {', '.join(removed[:6])}{' ...' if len(removed) > 6 else ''}")


# ---------------------------------------------------------------- 9. what later runs need, without the downloads
#
# Everything a run needs for a tile that is already exported comes from its web files (the terrain grid and
# the buildings in tiles/<TILE>.bin.gz) and a copy of its catalog, so the downloaded folder can be deleted.

def keep_catalog(tile):
    """Save a compressed copy of the tile's catalog.csv in data/tile_catalogs/ (lookup.kept_catalog_path),
    if the download is there and the copy is missing or older. About 0.3 MB per tile."""
    downloaded = loading.tile_folder(tile, f"{tile}_BldgModels_OBJ") / "catalog.csv"
    kept = lookup.kept_catalog_path(tile)
    if downloaded.exists() and (not kept.exists() or kept.stat().st_mtime < downloaded.stat().st_mtime):
        kept.parent.mkdir(parents=True, exist_ok=True)
        with open(downloaded, "rb") as source, gzip.open(kept, "wb", compresslevel=9) as target:
            shutil.copyfileobj(source, target)


def can_export(tile, out_dir):
    """True if the tile is downloaded, or was exported before and its catalog was kept."""
    return loading.tile_is_downloaded(tile) or (
        (out_dir / "tiles" / f"{tile}.bin.gz").exists() and lookup.kept_catalog_path(tile).exists())


class TerrainGrids:
    """The ground height anywhere on the exported tiles, from the terrain grid in each tile's 3D file
    (terrain_heights: one height every 10 ft). Call it like a function: grids(x, y) -> feet, or None off the tiles.
    Used for the floor counts' ground and the street labels' height. ~1 MB of memory per tile."""

    def __init__(self, out_dir, tiles):
        self.grids = {}
        for tile in tiles:
            header, arrays = read_tile_file(out_dir / "tiles" / f"{tile}.bin.gz")
            terrain = header["terrain"]
            heights = terrain["low"] + arrays["terrain_heights"].astype(np.float32) / LARGEST_UINT16 * (terrain["high"] - terrain["low"])
            left, right, bottom, top = terrain["bounds"]
            self.grids[self.cell(left + 1, bottom + 1)] = (left, right, bottom, top, heights.reshape(terrain["rows"], terrain["columns"]))

    @staticmethod
    def cell(x, y):
        """Which tile square a point is in: the tile grid starts at file coordinate 5,000 (tile_grid_bounds)."""
        size = loading.TILE_SIZE
        return (int(np.floor((x + loading.GLOBAL_ORIGIN[0]) / size)), int(np.floor((y + loading.GLOBAL_ORIGIN[1]) / size)))

    def __call__(self, x, y):
        column, row = self.cell(x, y)
        for key in ((column, row), (column - 1, row), (column, row - 1), (column - 1, row - 1)):   # a point on an edge
            if key not in self.grids:
                continue
            left, right, bottom, top, heights = self.grids[key]
            if not (left <= x <= right and bottom <= y <= top):
                continue
            rows, columns = heights.shape
            fx = (x - left) / (right - left) * (columns - 1)
            fy = (top - y) / (top - bottom) * (rows - 1)             # row 0 is the north edge
            c, r = min(int(fx), columns - 2), min(int(fy), rows - 2)
            dx, dy = fx - c, fy - r
            return float(heights[r, c] * (1 - dx) * (1 - dy) + heights[r, c + 1] * dx * (1 - dy)
                         + heights[r + 1, c] * (1 - dx) * dy + heights[r + 1, c + 1] * dx * dy)
        return None


def tile_outlines(path, model_ids):
    """Every building of a tile's 3D file seen from above: {Model_ID: (shape, z_min, z_max)}, for the SAM addresses.
    The same as find_duplicates.outlines (which reads data/cache/), from the web file's points (0.08 ft steps)."""
    import find_duplicates                                    # it imports this file, so not at the top

    header, arrays = read_tile_file(path)
    low, high = np.array(header["low"]), np.array(header["high"])
    feet = low + arrays["positions"].astype(np.float64) / LARGEST_UINT16 * (high - low)
    triangles = arrays["triangles"].astype(np.int64)
    triangle_building = arrays["building"][triangles[:, 0]].astype(np.int64)
    order = np.argsort(triangle_building, kind="stable")
    starts = np.searchsorted(triangle_building[order], np.arange(len(model_ids) + 1))
    shapes = {}
    for number, model_id in enumerate(model_ids):
        its_triangles = triangles[order[starts[number]:starts[number + 1]]]
        used = np.unique(its_triangles)
        outline = find_duplicates.outline_of(feet[used], np.searchsorted(used, its_triangles))
        if outline is not None:
            shapes[model_id] = outline
    return shapes


def update_floor_counts(tiles, out_dir, catalog, layers_of):
    """Add the floor counts of buildings data/floor_counts.csv doesn't have (new tiles), then load the floor
    data (citymap/floors.py). Out: the floor data, or None without the property assessment file."""
    current = catalog[catalog["Status"].isin(loading.DEFAULT_STATUSES)]
    in_3d = set()
    for tile in tiles:
        in_3d.update(layers_of(tile)["current"][0])
    models = current[current["Model_ID"].isin(in_3d)].drop_duplicates("Model_ID")
    if floors.ASSESSMENT_FILE.exists():
        count_start = time.perf_counter()
        added = floors.add_missing_counts(models, TerrainGrids(out_dir, tiles))
        if added:
            print(f"Floor counts: added {added:,} buildings to {floors.FLOOR_COUNTS_FILE.name} "
                  f"({time.perf_counter() - count_start:.0f} s)")
    else:
        print(f"No property assessment file ({floors.ASSESSMENT_FILE.name}): new buildings get no floor counts.")
    if not floors.FLOOR_COUNTS_FILE.exists():
        print("No floor data (data/floor_counts.csv): buildings get no floor plans.")
        return None
    return floors.load_floor_data()


def remove_new_cache(tile, existed):
    """Delete the tile's cache files (data/cache/) that weren't there before this run made the tile:
    they're only needed while making it, and are large."""
    for statuses in (loading.DEFAULT_STATUSES, FUTURE_STATUSES):
        path = loading.cache_path(tile, statuses)
        if path not in existed and path.exists():
            path.unlink()


# ---------------------------------------------------------------- 10. the overview: pictures while tiles load, and
#                                                                       the squares around Boston with no 3D data
#
# 1. Each tile gets a small copy of its aerial photo (tiles/<tile>_thumb.jpg, ~20 KB). The page loads all of them
#    at once and lays them flat at the tile's usual ground height, so the whole city shows within a second or two;
#    a tile's picture is hidden while the tile itself is loaded.
# 2. The grid squares next to the tiles that the city's 3D model doesn't cover (Cambridge, Brookline, the harbor, ...)
#    get the state's aerial photo (MassGIS 2023, public) with the town's name written across it. A click on one
#    says there is no 3D data there. Downloaded once into data/no_data_cells/; the page has no other source.

THUMB_SIZE = 256
NO_DATA_SIZE = 512
NO_DATA_DIR = loading.DATA_DIR / "no_data_cells"
MASSGIS_ORTHO_TILES = "https://tiles.arcgis.com/tiles/hGdibHYSPO59RG1h/arcgis/rest/services/orthos2023/MapServer/tile/{z}/{y}/{x}"
MASSGIS_ORTHO_ZOOM = 15          # ~4.8 m per pixel in Web Mercator, about the 3 m per pixel of a 512-pixel square
MASSGIS_TOWNS = "https://services1.arcgis.com/hGdibHYSPO59RG1h/ArcGIS/rest/services/DPH_WEB_MAP/FeatureServer/1/query"
MASSGIS_CREDIT = "Aerial photos outside Boston: MassGIS 2023 orthoimagery"
WEB_MERCATOR_HALF = 20037508.342789244


def grid_cell(tile):
    """A tile name -> its (column, row) in the tile grid: "BOS_J_3" -> (9, 3)."""
    letter, row = tile.split("_")[1], int(tile.split("_")[2])
    return ord(letter) - ord("A"), row


def cell_file_bounds(column, row):
    """A grid square's (left, right, bottom, top) in file coordinates (as loading.tile_grid_bounds, any square)."""
    left = loading.TILE_SIZE * (column + 1)
    top = 75_000.0 - loading.TILE_SIZE * row
    return left, left + loading.TILE_SIZE, top - loading.TILE_SIZE, top


def no_data_squares(tiles):
    """The grid squares touching a tile (sides or corners) that aren't tiles: [(column, row), ...]."""
    have = {grid_cell(tile) for tile in tiles}
    around = {(column + dc, row + dr) for column, row in have for dc in (-1, 0, 1) for dr in (-1, 0, 1)}
    return sorted(around - have)


def fetch_url(url, timeout=60):
    """The bytes at url, or None if the server has nothing there (404: e.g. open sea outside the photos)."""
    import urllib.error
    import urllib.request
    try:
        with urllib.request.urlopen(urllib.request.Request(url, headers={"User-Agent": "city-mapping export"}),
                                    timeout=timeout) as response:
            return response.read()
    except urllib.error.HTTPError as error:
        if error.code == 404:
            return None
        raise


def town_shapes(squares):
    """The towns around the squares (MassGIS), as [(name, shapely shape in State Plane feet)]. Downloaded once."""
    path = NO_DATA_DIR / "towns.geojson"
    shift = loading.STATE_PLANE_SHIFT
    bounds = np.array([cell_file_bounds(*square) for square in squares])
    box = (bounds[:, 0].min() + shift[0], bounds[:, 2].min() + shift[1], bounds[:, 1].max() + shift[0], bounds[:, 3].max() + shift[1])
    saved = json.loads(path.read_text(encoding="utf-8")) if path.exists() else None
    if saved is None or any(abs(a - b) > 1 for a, b in zip(saved.get("box", []), box)) or len(saved.get("box", [])) != 4:
        import urllib.parse
        query = {"where": "1=1", "geometry": ",".join(f"{v:.0f}" for v in box), "geometryType": "esriGeometryEnvelope",
                 "inSR": 2249, "spatialRel": "esriSpatialRelIntersects", "outFields": "TOWN", "outSR": 2249,
                 "maxAllowableOffset": 20, "geometryPrecision": 0, "f": "geojson"}
        saved = json.loads(fetch_url(MASSGIS_TOWNS + "?" + urllib.parse.urlencode(query)))
        saved["box"] = list(box)
        NO_DATA_DIR.mkdir(parents=True, exist_ok=True)
        path.write_text(json.dumps(saved), encoding="utf-8")
    return [(feature["properties"]["TOWN"].title(), shapely.geometry.shape(feature["geometry"]))
            for feature in saved["features"] if feature.get("geometry")]


def square_town(square, towns):
    """The town covering most of a grid square ("Cambridge"), or None (open water)."""
    left, right, bottom, top = cell_file_bounds(*square)
    shift = loading.STATE_PLANE_SHIFT
    cell = shapely.box(left + shift[0], bottom + shift[1], right + shift[0], top + shift[1])
    areas = {}
    for name, shape in towns:
        areas[name] = areas.get(name, 0.0) + shape.intersection(cell).area
    name, area = max(areas.items(), key=lambda item: item[1], default=(None, 0.0))
    return name if area > 0.02 * cell.area else None


def massgis_photo(square, size=NO_DATA_SIZE, zoom=MASSGIS_ORTHO_ZOOM):
    """The MassGIS 2023 aerial photo of a grid square, size x size pixels, north up (a PIL image).
    Its Web Mercator tiles are downloaded once into data/no_data_cells/tiles/ and reprojected here."""
    import pyproj
    left, right, bottom, top = cell_file_bounds(*square)
    shift = loading.STATE_PLANE_SHIFT
    step = (right - left) / size
    xs = left + shift[0] + (np.arange(size) + 0.5) * step
    ys = top + shift[1] - (np.arange(size) + 0.5) * step                 # row 0 is the north edge
    grid_x, grid_y = np.meshgrid(xs, ys)
    to_mercator = pyproj.Transformer.from_crs("EPSG:2249", "EPSG:3857", always_xy=True)
    mx, my = to_mercator.transform(grid_x, grid_y)
    tile_ft = 2 * WEB_MERCATOR_HALF / 2 ** zoom             # one 256-pixel tile, in Mercator metres
    px = (mx + WEB_MERCATOR_HALF) / tile_ft * 256                        # pixel in the zoom level's whole world
    py = (WEB_MERCATOR_HALF - my) / tile_ft * 256
    first_x, first_y = int(px.min() // 256), int(py.min() // 256)
    last_x, last_y = int(px.max() // 256), int(py.max() // 256)
    mosaic = np.zeros(((last_y - first_y + 1) * 256, (last_x - first_x + 1) * 256, 3), dtype=np.uint8)
    mosaic[:] = (148, 174, 196)                                          # no photo (open sea): the page's water color
    cache = NO_DATA_DIR / "tiles"
    cache.mkdir(parents=True, exist_ok=True)
    for ty in range(first_y, last_y + 1):
        for tx in range(first_x, last_x + 1):
            path = cache / f"{zoom}_{ty}_{tx}.jpg"
            if not path.exists():
                data = fetch_url(MASSGIS_ORTHO_TILES.format(z=zoom, y=ty, x=tx))
                path.write_bytes(data or b"")
            if path.stat().st_size:
                piece = np.asarray(Image.open(path).convert("RGB"))
                mosaic[(ty - first_y) * 256:(ty - first_y + 1) * 256, (tx - first_x) * 256:(tx - first_x + 1) * 256] = piece
    rows = np.clip((py - first_y * 256).astype(int), 0, mosaic.shape[0] - 1)
    columns = np.clip((px - first_x * 256).astype(int), 0, mosaic.shape[1] - 1)
    return Image.fromarray(mosaic[rows, columns])


BOSTON_WATER = (147, 177, 198)   # the flat water color of the city's own aerial photos


def recolor_water(image, square, towns):
    """Paint the water of a MassGIS photo in the city photos' flat blue, so the squares match the tiles next to
    them: everything outside the towns' land (the harbor), and dark blue-green pixels inside them (rivers, ponds)."""
    pixels = np.asarray(image.convert("RGB")).copy()
    size = pixels.shape[0]
    left, right, bottom, top = cell_file_bounds(*square)
    shift = loading.STATE_PLANE_SHIFT
    step = (right - left) / size
    xs = left + shift[0] + (np.arange(size) + 0.5) * step
    ys = top + shift[1] - (np.arange(size) + 0.5) * step
    grid_x, grid_y = np.meshgrid(xs, ys)
    land = np.zeros((size, size), dtype=bool)
    cell = shapely.box(xs[0], ys[-1], xs[-1], ys[0])
    for _, shape in towns:
        if shape.intersects(cell):
            land |= shapely.contains_xy(shape, grid_x, grid_y)
    r, g, b = (pixels[..., i].astype(int) for i in range(3))
    teal = (r < 50) & (g > r + 20) & (b > r + 20) & (np.maximum(g, b) < 130)
    black = np.maximum(np.maximum(r, g), b) < 45              # still inland water (ponds, rivers) photographs black
    # ... but so do tree and building shadows: only large dark areas count (what survives shrinking by 4 pixels).
    from PIL import ImageFilter
    dark = Image.fromarray(((teal | black) * 255).astype(np.uint8))
    dark = np.asarray(dark.filter(ImageFilter.MinFilter(9)).filter(ImageFilter.MaxFilter(9))) > 0
    pixels[~land | dark] = BOSTON_WATER
    return Image.fromarray(pixels)


def label_square(image, town):
    """Write the town's name across the photo (the name marks the squares as
    outside the model). Open water (no town) gets no text; a click on any square says there is no 3D data."""
    from PIL import ImageDraw, ImageEnhance, ImageFont
    image = image.copy()
    draw = ImageDraw.Draw(image)
    size = image.width
    lines = [(town, ImageFont.load_default(size=size // 9))] if town else []
    heights = [draw.textbbox((0, 0), text, font=font)[3] for text, font in lines]
    y = (size - sum(heights) - 10 * (len(lines) - 1)) / 2
    for (text, font), height in zip(lines, heights):
        width = draw.textlength(text, font=font)
        draw.text(((size - width) / 2, y), text, font=font, fill=(255, 255, 255),
                  stroke_width=max(2, size // 128), stroke_fill=(40, 40, 40))
        y += height + 10
    return image


# 3. The city's own aerial photos show a drawn street map (flat grey, roads, pale green parks) outside Boston, so
#    the tiles on the city's edge had pale strips. Those pixels get the state's photo instead (zoom 17, ~4 ft per
#    pixel). A pixel is replaced when it is outside Boston (or within EDGE_FT inside its boundary, which MassGIS
#    draws simplified), perfectly flat (the map is drawn; a photo never is), and not the water blue (the same
#    flat blue as in the city's photos, so it stays).
FILL_ZOOM = 17
EDGE_FT = 100
FILLED_FILE = NO_DATA_DIR / "filled_photos.json"     # tile -> the photo file's size and time after its fill


def boston_shape(towns):
    """Boston's land (State Plane feet), from the MassGIS towns."""
    return shapely.union_all([shape for name, shape in towns if name == "Boston"])


def drawn_map_pixels(pixels, block=16):
    """True where the photo is the city's drawn map, not water blue. The map is flat colors with thin roads: a
    16 x 16 block that is mostly flat (no change over 3 x 3 pixels) is map, roads and all (a photo block never
    is); next to such a block, single flat pixels count too, for the seam where map meets photo."""
    gray = pixels.astype(np.int16).sum(axis=2)
    height, width = gray.shape
    padded = np.pad(gray, 1, mode="edge")
    lowest = highest = gray
    for dy in range(3):
        for dx in range(3):
            window = padded[dy:dy + height, dx:dx + width]
            lowest, highest = np.minimum(lowest, window), np.maximum(highest, window)
    flat = (highest - lowest) <= 6
    blocks = flat.reshape(height // block, block, width // block, block).mean(axis=(1, 3)) > 0.5
    near = blocks.copy()
    near[1:] |= blocks[:-1]; near[:-1] |= blocks[1:]
    near[:, 1:] |= near[:, :-1].copy(); near[:, :-1] |= near[:, 1:].copy()
    expand = lambda b: np.repeat(np.repeat(b, block, axis=0), block, axis=1)
    water = np.abs(pixels.astype(np.int16) - BOSTON_WATER).sum(axis=2) < 30
    return (expand(blocks) | (expand(near) & flat)) & ~water


def fill_outside_boston(tile, path, towns, boston):
    """Replace the drawn map around Boston in a tile's photo (path, as export_photo wrote it) with the state's
    photo. Out: the share of the photo replaced (0 if the tile is all Boston)."""
    from PIL import ImageFilter
    square = grid_cell(tile)
    left, right, bottom, top = cell_file_bounds(*square)
    shift = loading.STATE_PLANE_SHIFT
    cell = shapely.box(left + shift[0], bottom + shift[1], right + shift[0], top + shift[1])
    inner = boston.buffer(-EDGE_FT)
    if inner.contains(cell):
        return 0.0
    image = Image.open(path).convert("RGB")
    pixels = np.asarray(image).copy()
    size = pixels.shape[0]
    step = (right - left) / size
    xs = left + shift[0] + (np.arange(size) + 0.5) * step
    ys = top + shift[1] - (np.arange(size) + 0.5) * step
    grid_x, grid_y = np.meshgrid(xs, ys)
    shapely.prepare(inner)
    outside = ~shapely.contains_xy(inner, grid_x, grid_y)
    replace = outside & drawn_map_pixels(pixels)
    # The map's road and park edges are smoothed over a pixel or two: grow the area a little over them.
    grown = Image.fromarray(replace.astype(np.uint8) * 255).filter(ImageFilter.MaxFilter(5))
    replace = (np.asarray(grown) > 0) & outside
    share = float(replace.mean())
    if share < 0.001:
        return 0.0
    state = np.asarray(recolor_water(massgis_photo(square, size, FILL_ZOOM), square, towns))
    pixels[replace] = state[replace]
    Image.fromarray(pixels).save(path, quality=TEXTURE_QUALITY, optimize=True)
    return share


def tile_ground(path):
    """A tile's usual ground height (ft): the median of its terrain grid in the web file."""
    header, arrays = read_tile_file(path)
    terrain = header["terrain"]
    heights = terrain["low"] + arrays["terrain_heights"].astype(np.float32) / LARGEST_UINT16 * (terrain["high"] - terrain["low"])
    return float(np.median(heights))


def export_overview(tiles, out_dir, manifest_tiles):
    """Write the overview pictures (see above) and add them to the manifest: "thumb" and "ground_ft" on each
    tile entry, and the list of no-data squares. Out: (the no-data list, the files written)."""
    files = set()
    ground = {}
    squares = no_data_squares(tiles)
    try:
        towns = town_shapes(squares)
    except Exception as error:                               # no connection: no squares this time (try again later)
        print(f"Couldn't download the town names ({error}): the squares around Boston are left empty.")
        towns = None

    # The drawn map around Boston in the edge tiles' photos -> the state's photo (once per photo file).
    if towns:
        boston = boston_shape(towns)
        filled = json.loads(FILLED_FILE.read_text(encoding="utf-8")) if FILLED_FILE.exists() else {}
        count = 0
        for entry in manifest_tiles:
            photo = out_dir / entry["photo"]
            stamp = [photo.stat().st_size, photo.stat().st_mtime]
            if filled.get(entry["name"]) == stamp:
                continue
            try:
                share = fill_outside_boston(entry["name"], photo, towns, boston)
            except Exception as error:
                print(f"  {entry['name']}: couldn't fill the map around Boston ({error}): left as it is")
                continue
            if share:
                count += 1
                print(f"  {entry['name']}: {share:.0%} of its photo outside Boston replaced by the state's photo")
            filled[entry["name"]] = [photo.stat().st_size, photo.stat().st_mtime]
            FILLED_FILE.write_text(json.dumps(filled), encoding="utf-8")
        print(f"Photos: {count} edge tile(s) filled outside Boston now")

    for entry in manifest_tiles:
        photo, thumb = out_dir / entry["photo"], out_dir / f"tiles/{entry['name']}_thumb.jpg"
        if not thumb.exists() or thumb.stat().st_mtime < photo.stat().st_mtime:
            Image.open(photo).resize((THUMB_SIZE, THUMB_SIZE), Image.LANCZOS).save(thumb, quality=70)
        entry["thumb"] = f"tiles/{thumb.name}"
        ground[entry["name"]] = entry["ground_ft"] = round(tile_ground(out_dir / entry["file"]), 1)
        files.add(entry["thumb"])

    no_data = []
    if not towns:
        return no_data, files
    cells = {grid_cell(tile): tile for tile in tiles}
    made = 0
    for column, row in squares:
        name = f"nodata_{column}_{row}"
        town = square_town((column, row), towns)
        path = out_dir / f"tiles/{name}.jpg"
        source = NO_DATA_DIR / f"{name}.jpg"
        try:
            if not source.exists():
                massgis_photo((column, row)).save(source, quality=85)
            # Made every time from the saved photo (quick): a change here shows without downloading again.
            label_square(recolor_water(Image.open(source), (column, row), towns), town).save(path, quality=75)
            made += 1
        except Exception as error:
            print(f"  square {name} ({town}): couldn't get its photo ({error}): left empty")
            continue
        neighbours = [ground[cells[(column + dc, row + dr)]] for dc in (-1, 0, 1) for dr in (-1, 0, 1)
                      if (column + dc, row + dr) in cells]
        left, right, bottom, top = cell_file_bounds(column, row)
        origin = loading.GLOBAL_ORIGIN
        no_data.append({"name": name, "town": town, "image": f"tiles/{name}.jpg",
                        "bounds": as_floats([left - origin[0], right - origin[0], bottom - origin[1], top - origin[1]]),
                        "ground_ft": round(float(np.median(neighbours)), 1) if neighbours else 0.0})
        files.add(f"tiles/{name}.jpg")
    named = sorted({square["town"] for square in no_data if square["town"]})
    print(f"Overview: {len(manifest_tiles)} tile pictures; {len(no_data)} squares without 3D data around them "
          f"({made} made now): {', '.join(named)}")
    return no_data, files


def export(tiles, out_dir=OUT_DIR, with_annotations=False, with_units=False, rebuild=False, table_only=False):
    """Write out_dir (normally web/data/) for these tiles. Prints what it does and how big each file is.

    rebuild: make every tile's 3D file and photo again, even if they are already there.
    table_only: only the building tables and search.json (every tile must have been exported before);
    street names, annotations and building units are kept as they are.
    """
    start = time.perf_counter()
    if out_dir.exists() and not (out_dir / "manifest.json").exists() and any(out_dir.iterdir()):
        raise SystemExit(f"{out_dir} has files that weren't made by this script: not writing into it")
    (out_dir / "tiles").mkdir(parents=True, exist_ok=True)
    old_manifest = json.loads((out_dir / "manifest.json").read_text(encoding="utf-8")) \
        if (out_dir / "manifest.json").exists() else {}
    previous = {} if rebuild else previous_export(out_dir)
    if table_only:
        missing = [tile for tile in tiles if tile not in previous]
        if missing:
            raise SystemExit(f"--table-only: {', '.join(missing)} not exported yet. Run without --table-only first.")

    # 1. The 3D file, future file and photo of each tile not exported yet (the slow part: ~1 minute a tile).
    # A tile is also made again when the duplicates it leaves out changed (data/duplicates_review.csv).
    drops, duplicate_pairs = dropped_duplicates()
    changed = [tile for tile in tiles if tile in previous
               and sorted(previous[tile]["entry"].get("dropped", [])) != sorted(drops.get(tile, set()))]
    if changed:
        if table_only:
            raise SystemExit(f"--table-only: the duplicates left out changed in {', '.join(changed)}. Run without it.")
        missing = [tile for tile in changed if not loading.tile_is_downloaded(tile)]
        if missing:
            raise SystemExit(f"The duplicates left out changed in {', '.join(missing)}, but its download isn't in data/ "
                             "(needed to make it again). Put it back, or undo the change in duplicates_review.csv.")
        print(f"Duplicates left out changed in {len(changed)} tile(s): making them again.")
        for tile in changed:
            del previous[tile]
    made = {}                                                # tile -> {"layers", "bounds", "future_file", "seconds"}
    cache_before = set(loading.CACHE_DIR.glob("*.npz")) if loading.CACHE_DIR.exists() else set()
    for tile in tiles:
        keep_catalog(tile)
        if tile in previous:
            continue
        tile_start = time.perf_counter()
        model_ids, boxes, _, bounds = export_terrain_and_buildings(tile, out_dir / f"tiles/{tile}.bin.gz",
                                                                   drops.get(tile, frozenset()))
        layers = {"current": (model_ids, boxes)}
        future_file = f"tiles/{tile}_future.bin.gz"
        future = export_buildings(tile, FUTURE_STATUSES, out_dir / future_file)
        if future is None:
            future_file = None
        else:
            layers["future"] = future[:2]
        export_photo(tile, out_dir / f"tiles/{tile}.jpg")
        remove_new_cache(tile, cache_before)
        made[tile] = {"layers": layers, "bounds": bounds, "future_file": future_file,
                      "seconds": time.perf_counter() - tile_start}
        print(f"{tile}: made in {made[tile]['seconds']:.0f} s ({len(made)} of {len(tiles) - len(previous)} new tiles)")

    def layers_of(tile):
        return made[tile]["layers"] if tile in made else previous[tile]["layers"]

    # 2. What the tables need from every tile: the catalog with SAM addresses (from the buildings' outlines in
    # the web files) and floor counts (new tiles' buildings are added to data/floor_counts.csv).
    outline_start = time.perf_counter()
    catalog = prepared_catalog(tiles, lambda tile: tile_outlines(out_dir / f"tiles/{tile}.bin.gz", layers_of(tile)["current"][0]))
    print(f"Catalog and SAM addresses: {time.perf_counter() - outline_start:.0f} s")
    rows_by_layer = {"current": catalog_rows(catalog, loading.DEFAULT_STATUSES),
                     "future": catalog_rows(catalog, FUTURE_STATUSES)}
    if duplicate_pairs:
        filled = fill_from_dropped(rows_by_layer["current"], duplicate_pairs)
        print(f"Duplicates: {len(duplicate_pairs)} model(s) left out (data/duplicates_review.csv); "
              f"{filled} value(s) only they had copied to the model kept in their place")
    floor_data = update_floor_counts(tiles, out_dir, catalog, layers_of)

    # 3. Each tile's building table, the search list and the manifest.
    manifest_tiles = []
    search = []
    kept = set()
    most_floors = 0
    total_bytes = 0
    for number, tile in enumerate(tiles):
        main_file, photo_file, table_file = f"tiles/{tile}.bin.gz", f"tiles/{tile}.jpg", f"tiles/{tile}.json"
        layers = layers_of(tile)
        if tile in made:
            bounds, future_file = made[tile]["bounds"], made[tile]["future_file"]
            how = f"made, {made[tile]['seconds']:.0f} s"
        else:
            bounds, future_file = previous[tile]["entry"]["bounds"], previous[tile]["entry"].get("future_file")
            how = "kept"

        table_rows = []
        for layer in ("current", "future"):
            if layer in layers:
                model_ids, boxes = layers[layer]
                table_rows += building_table_rows(layer, model_ids, boxes, rows_by_layer[layer],
                                                  floor_data if layer == "current" else None)
        (out_dir / table_file).write_text(json.dumps({"columns": TABLE_COLUMNS, "rows": table_rows}, separators=(",", ":")),
                                          encoding="utf-8")
        search += search_rows(number, table_rows)
        most_floors = max(most_floors, max_floor_count(table_rows))

        files = [main_file, photo_file, table_file] + ([future_file] if future_file else [])
        kept.update(files)
        sizes = {name: (out_dir / name).stat().st_size for name in files}
        total_bytes += sum(sizes.values())
        manifest_tiles.append({"name": tile, "file": main_file, "future_file": future_file, "photo": photo_file,
                               "table": table_file, "bounds": as_floats(bounds),
                               "dropped": sorted(drops.get(tile, set()))})
        no_floors = sum(1 for values in table_rows if values[0] == "current" and values[TABLE_COLUMNS.index("floor_count")] is None)
        print(f"{tile}: {len(layers['current'][0]):6,} buildings  3D {sizes[main_file] / 1e6:5.2f} MB   "
              f"future {sizes.get(future_file, 0) / 1e6:4.2f} MB   photo {sizes[photo_file] / 1e6:4.2f} MB   "
              f"table {sizes[table_file] / 1e6:4.2f} MB   ({how})"
              + (f"   NO FLOOR PLAN: {no_floors:,} buildings" if no_floors else ""))

    # A Model_ID in two tiles (a model on a tile border, listed in both catalogs): the page keeps them as two
    # buildings, but Saved and search know only the first one.
    tiles_of_id = {}
    for model_id, _, _, number, *_ in search:
        tiles_of_id.setdefault(model_id, []).append(tiles[number])
    repeated = {model_id: names for model_id, names in tiles_of_id.items() if len(names) > 1}
    if repeated:
        print(f"NOTE: {len(repeated)} Model_ID(s) are in more than one tile, e.g. "
              + ", ".join(f"{model_id} ({' + '.join(names)})" for model_id, names in list(repeated.items())[:3]))

    search_text = json.dumps({"tiles": list(tiles), "columns": SEARCH_COLUMNS, "rows": search}, separators=(",", ":"))
    (out_dir / "search.json").write_text(search_text, encoding="utf-8")
    kept.add("search.json")
    total_bytes += len(search_text)
    print(f"\nsearch.json: {len(search):,} buildings, {len(search_text) / 1e6:.1f} MB "
          f"(Cloudflare compresses JSON when sending it, to roughly a third)")

    extras = {key: old_manifest.get(key) for key in ("streets", "annotations", "building_units")}
    if not table_only:
        extras = export_extras(tiles, out_dir, floor_data, with_annotations, with_units)
    for name in extras.values():
        if name:
            kept.add(name)
            total_bytes += (out_dir / name).stat().st_size

    sites_file = export_building_sites(out_dir, {row[0] for row in search})
    if sites_file:
        extras["building_sites"] = sites_file
        kept.add(sites_file)
        total_bytes += (out_dir / sites_file).stat().st_size

    no_data, overview_files = export_overview(tiles, out_dir, manifest_tiles)
    kept.update(overview_files)
    total_bytes += sum((out_dir / name).stat().st_size for name in overview_files)

    manifest = {
        "units": "feet; Z up; x east, y north; centered on loading.GLOBAL_ORIGIN",
        "no_data": no_data,
        "credits": [MASSGIS_CREDIT] if no_data else [],
        "texture_size": TEXTURE_SIZE,
        "tile_size": loading.TILE_SIZE,
        "max_floor_count": most_floors,
        "search": "search.json",
        "tiles": manifest_tiles,
        **extras,
    }
    (out_dir / "manifest.json").write_text(json.dumps(manifest, indent=1), encoding="utf-8")
    remove_stale_files(out_dir, kept)

    too_big = [name for name in sorted(kept) if (out_dir / name).stat().st_size > CLOUDFLARE_FILE_LIMIT]
    if too_big:
        print(f"WARNING: over Cloudflare Pages' 25 MiB per file: {', '.join(too_big)}")
    print(f"Total: {total_bytes / 1e6:.1f} MB in {len(kept) + 1} files in {out_dir}; {len(made)} tile(s) made, "
          f"{len(tiles) - len(made)} kept  ({time.perf_counter() - start:.0f} s)")


# The buildings' own websites (leasing or sales sites run by the building or its manager, like oraseaport.com),
# found by hand / web search and checked: data/building_sites.csv. Only links and the kind (rental / condo / mixed);
# no listing sites (Zillow, Apartments.com, ...) and no prices. The page shows them in the click box and the list.
BUILDING_SITES_FILE = loading.DATA_DIR / "building_sites.csv"


def export_building_sites(out_dir, known_ids):
    """Write building_sites.json ({Model_ID: [url, availability url or null, kind or null, the building's own name
    (e.g. "Ora Seaport" for the model "Parcel K") or null]}) for the buildings
    of building_sites.csv that are in the export. Out: its file name, or None without the CSV."""
    if not BUILDING_SITES_FILE.exists():
        return None
    sites = pd.read_csv(BUILDING_SITES_FILE, dtype=str).fillna("")
    out = {}
    for row in sites.itertuples():
        model_id, url = row.model_id.strip(), row.url.strip()
        if not url:
            continue
        if model_id not in known_ids:
            print(f"  building_sites.csv: {model_id} ({row.name}) isn't in the export: left out")
            continue
        out[model_id] = [url, row.availability_url.strip() or None, row.kind.strip() or None, row.name.strip() or None]
    (out_dir / "building_sites.json").write_text(json.dumps(out, separators=(",", ":")), encoding="utf-8")
    print(f"building_sites.json: {len(out)} buildings with their own website")
    return "building_sites.json"


def export_extras(tiles, out_dir, floor_data, with_annotations, with_units):
    """Street names, and (only when asked) annotations and building units. Out: their manifest entries."""
    # The street data is downloaded again when tiles were added outside it (one rectangle around all tiles).
    if not streets.covers_tiles(tiles):
        print("Street data doesn't cover every tile: downloading it from the city's service ...")
        try:
            print(f"  {streets.download_streets(tiles):,} street segments saved to {streets.STREETS_FILE.name}")
        except Exception as error:                           # no connection, the service is down, ...
            print(f"  Couldn't download it ({error}): street names stay as they were. Run again to retry.")
    # The label heights come from the terrain grids of the web files (not the downloads).
    streets_file = "streets.json"
    street_result = export_streets(TerrainGrids(out_dir, tiles), out_dir / streets_file)
    if street_result is None:
        streets_file = None
    else:
        print(f"streets.json: {street_result[0]:,} street name labels, {street_result[1] / 1e6:.2f} MB")

    annotations_file = None
    if with_annotations:
        if floor_data is None:
            print("Annotations need the floor data (Notebook 7): skipped.")
        else:
            downloaded = [tile for tile in tiles if loading.tile_is_downloaded(tile)]
            if len(downloaded) < len(tiles):
                print(f"Annotations: only on the {len(downloaded)} tiles still downloaded in data/.")
            loaded_tiles = {tile: loading.load_tile(tile, ground="plain", merged=True) for tile in downloaded}
            annotations_file = "annotations.json"
            count, _ = export_annotations(loaded_tiles, floor_data, out_dir / annotations_file)
            print(f"annotations.json: {count} annotations. NOTE: anyone who can open the web page can read them.")
    else:
        print("Annotations not exported (they may be personal): add --with-annotations to include them.")

    buildings_file = None
    if with_units:
        result = export_units(out_dir / "building_units.json")
        if result is None:
            print("No data/buildings/*_units.csv: no building units exported.")
        else:
            buildings_file = "building_units.json"
            print(f"building_units.json: {result[0]} building(s), {result[1] / 1e6:.2f} MB. "
                  "NOTE: drawn from the buildings' own floor plates; anyone who can open the page can read it.")
    else:
        print("Building units not exported: add --with-units to include data/buildings/ (details, units, mismatches).")
    return {"streets": streets_file, "annotations": annotations_file, "building_units": buildings_file}


def main():
    parser = argparse.ArgumentParser(description="Export the 3D city for the web page (see the top of this file).")
    parser.add_argument("tiles", nargs="*", help="tile names, e.g. BOS_F_6 (default: all of config.BLOCK_TILES)")
    parser.add_argument("--out", type=Path, default=OUT_DIR, help="output folder (default: web/data)")
    parser.add_argument("--with-annotations", action="store_true",
                        help="also export your annotations (they may be personal: anyone with the page can read them)")
    parser.add_argument("--with-units", action="store_true",
                        help="also export data/buildings/ (building details, unit positions, mismatches)")
    parser.add_argument("--table-only", action="store_true",
                        help="only rewrite the building tables and search.json (after changing their columns)")
    parser.add_argument("--rebuild", action="store_true",
                        help="make every tile's 3D file and photo again, even those already exported")
    arguments = parser.parse_args()
    if arguments.table_only and arguments.rebuild:
        raise SystemExit("--table-only and --rebuild don't go together")
    tiles = arguments.tiles or config.BLOCK_TILES
    if arguments.rebuild:
        missing = [tile for tile in tiles if not loading.tile_is_downloaded(tile)]
    else:
        missing = [tile for tile in tiles if not can_export(tile, arguments.out)]
    if missing:
        raise SystemExit(f"Not in data/ (a tile needs at least its Building Models and Terrain Mesh downloads"
                         f"{'' if arguments.rebuild else ', or to have been exported before'}): {', '.join(missing)}")
    export(tiles, arguments.out, arguments.with_annotations, arguments.with_units, arguments.rebuild, arguments.table_only)


if __name__ == "__main__":
    main()
