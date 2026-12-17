"""Street addresses for the 3D buildings, from the city's Street Address Management (SAM) address points.

The 3D catalog has no address column: about half the models are named by an address, the others by a name
("BUMC - New Ambulatory Care Center"), and the property records only give a parcel's one address (a hospital
campus parcel: "818-840 HARRISON AV" for every building on it). SAM has a point for every official address,
placed on its building. A model gets the addresses whose points lie inside its outline seen from above.

The SAM file: data/live_street_address_management_sam_addresses.csv, the CSV download of
https://data.boston.gov/dataset/live-street-address-management-sam-addresses. Its columns used here:

    building_id        SAM's own building number: one building's addresses share it
    relationship_type  1 = the SAM building's main address (one per building), 2 = another address of it
                       (a second street number, or, mostly, a unit: "50 Leo M Birmingham Pkwy 608")
    street_number      "725", "183D" or a range "6-10" (is_range = 1, with range_from / range_to)
    full_street_name   "Albany St"
    unit               the unit, if any (left out of the street address)
    parcel_id          the property records' parcel (the same numbers as the catalog's Parcel_ID)
    x_coord, y_coord   Massachusetts State Plane, US feet (EPSG:2249): the 3D files' coordinates plus
                       loading.STATE_PLANE_SHIFT

How a building's address is chosen, among the street addresses (units left out) of the points inside it:

1. The catalog names the model by an address ("90  OLIVER ST") and a point inside has that address (same
   street, overlapping numbers): that address, in SAM's spelling ("90 Oliver St"). The name is kept, not a
   wider range: a block of row houses modeled as one, named "6 MARLBOROUGH ST", stays 6 Marlborough St.
   If no point inside has the name's address, none is chosen: the page keeps the name. (The points inside
   are then mostly a neighbour's or a back entrance's: SAM only confirms and tidies address names.)
   A name that is just a street ("BAY STATE RD") only looks at the points on that street, if any.
2. Otherwise main addresses first: those that are some SAM building's main address (relationship_type 1).
   A street address that is only ever a second address is used only when the building has no main one.
3. Main addresses on more than MAX_STREETS streets: the model is a whole block or campus drawn as one (the
   Boston Medical Center campus is one model, "BUMC - New Ambulatory Care Center"): no address is chosen,
   and the page keeps using the name or the parcel's address.
4. Several main addresses on one street (a row of houses modeled as one block): one range, "82-90 Dartmouth St".
5. Main addresses on two streets (a corner building): the one on the model's own parcel, then the one with
   the most address points (units included), then the lowest number.

Points inside no outline are given to the nearest building within NEAR_FT on the same parcel, if there is one.
"""
from collections import defaultdict
import re

import numpy as np
import pandas as pd
import shapely

from citymap import loading

SAM_FILE = loading.DATA_DIR / "live_street_address_management_sam_addresses.csv"
INSIDE_FT = 3.0      # a point this close outside an outline still counts as inside (points sit on the wall line)
NEAR_FT = 30.0       # a point inside no outline: the nearest building on its parcel within this distance
MAX_STREETS = 2      # main addresses on more streets than this (a campus modeled as one): no address chosen
SAM_COLUMNS = ["sam_address_id", "building_id", "relationship_type", "street_number", "is_range", "range_from",
               "range_to", "unit", "full_street_name", "parcel_id", "x_coord", "y_coord"]


def load_sam(path=SAM_FILE):
    """The SAM address points, in the scene's coordinates (feet, centered on loading.GLOBAL_ORIGIN).
    Out: a DataFrame with the SAM_COLUMNS and x, y; None if the file isn't there."""
    if not path.exists():
        return None
    sam = pd.read_csv(path, usecols=SAM_COLUMNS, dtype=str, encoding="utf-8-sig").fillna("")
    sam["x"] = sam["x_coord"].astype(float) - loading.STATE_PLANE_SHIFT[0] - loading.GLOBAL_ORIGIN[0]
    sam["y"] = sam["y_coord"].astype(float) - loading.STATE_PLANE_SHIFT[1] - loading.GLOBAL_ORIGIN[1]
    sam["street"] = (sam["street_number"].str.strip() + " " + sam["full_street_name"].str.strip()).str.strip()
    sam["parcel_id"] = sam["parcel_id"].map(parcel_key)
    return sam


def parcel_key(parcel):
    """A parcel number as text, however it was read: "0801420000", 801420000.0 -> "801420000"; "" if none."""
    try:
        return str(int(float(parcel)))
    except (TypeError, ValueError):
        return ""


def number_range(number):
    """"725" -> (725, 725), "6-10" -> (6, 10), "183D" -> (183, 183); None without a number."""
    found = [int(n) for n in re.findall(r"\d+", number)]
    return (min(found), max(found)) if found else None


# Street types as the catalog ("AV", "WY") and SAM ("Ave", "Way") write them: left out when comparing street names.
STREET_TYPES = {"ST", "STREET", "AV", "AVE", "AVENUE", "RD", "ROAD", "WY", "WAY", "BL", "BLVD", "BOULEVARD", "PL",
                "PLACE", "CT", "COURT", "SQ", "SQUARE", "TER", "TERRACE", "PK", "PKWY", "PARKWAY", "DR", "DRIVE", "LN",
                "LANE", "HWY", "HIGHWAY", "S", "AL", "ALY", "ALLEY", "WHARF", "WH", "CIR", "CIRCLE", "PARK", "ROW"}


def street_key(street_name):
    """"Albany St" and "ALBANY ST" -> "ALBANY"; "Rev Richard A Burke St" and "REV RICHARD A BURKE" -> the same."""
    words = re.sub(r"[^A-Z0-9 ]", " ", street_name.upper()).split()
    while words and words[-1] in STREET_TYPES:
        words.pop()
    return " ".join(words)


def name_address(name):
    """A catalog name -> (numbers, street key): "346 - 354 CONGRESS ST" -> ((346, 354), "CONGRESS");
    "BAY STATE RD" (a street, no number) -> (None, "BAY STATE"); other names give a key that matches no street."""
    found = re.match(r"^\s*(\d+)[A-Z]?(?:\s*-\s*|\s+)?(?:(\d+)[A-Z]?\s+)?(\D.*)$", (name or "").upper())
    if not found or not found.group(3).strip():
        return None, street_key(name or "")
    numbers = [int(n) for n in found.group(1, 2) if n]
    return (min(numbers), max(numbers)), street_key(found.group(3))


def choose(points, parcel, name=""):
    """The address of one building, from the SAM points inside it (rows of load_sam).
    Out: (the address, or None for a model covering many buildings; every distinct street address of the
    points, main ones first)."""
    name = name if isinstance(name, str) else ""                # an empty catalog name is read as NaN
    main_first = points.sort_values("relationship_type", kind="stable")
    all_streets = list(dict.fromkeys(main_first["street"]))

    # The catalog's name is an address, or a street: the points on that street decide (the name's street is
    # where the city put the building, the other points are mostly a neighbour's or a back entrance).
    numbers, key = name_address(name)
    same = points[[street_key(s) == key for s in points["full_street_name"]]] if key else points.iloc[:0]
    if numbers:
        low, high = numbers
        ranges = [number_range(n) or (10**9, 10**9) for n in same["street_number"]]
        for (a, b), number, street_name in zip(ranges, same["street_number"], same["full_street_name"]):
            if a <= high and low <= b:                          # the name's own address: in the city's spelling
                own = f"{low}-{high}" if low != high else number if (a, b) == (low, low) else str(low)
                return f"{own} {street_name}", all_streets
        return None, all_streets                                # not among its points: the page keeps the name
    if len(same):
        points = same                                           # named by its street only: a point on it

    main = points[points["relationship_type"] == "1"]
    pool = main if len(main) else points
    streets = pool.groupby("street").agg(points=("street", "size"), on_parcel=("parcel_id", lambda p: (p == parcel).any()),
                                         street_name=("full_street_name", "first"), number=("street_number", "first"))

    if streets["street_name"].nunique() > MAX_STREETS:          # a whole block or campus as one model: no
        return None, all_streets                                 # single address fits
    if len(streets) == 1:
        return streets.index[0], all_streets
    names = set(streets["street_name"])
    ranges = [number_range(n) for n in streets["number"]]
    if len(names) == 1 and all(ranges):                       # one street: one range over all of them
        low, high = min(r[0] for r in ranges), max(r[1] for r in ranges)
        return f"{low}-{high} {names.pop()}" if low != high else streets.index[0], all_streets
    # Different streets (or numbers without digits): own parcel first, then the most points, then the lowest number.
    counts = points.groupby("street").size()
    streets["all_points"] = [counts.get(s, 0) for s in streets.index]
    streets["low"] = [r[0] if r else 10**9 for r in ranges]
    best = streets.sort_values(["on_parcel", "all_points", "low"], ascending=[False, False, True]).index[0]
    return best, all_streets


def building_addresses(tiles, outlines, parcels, names=None, sam=None):
    """The SAM address of every current model of these tiles.

    In:  tiles; outlines(tile) -> {Model_ID: (shape seen from above, z_min, z_max)} (find_duplicates.outlines);
         parcels: {Model_ID: the catalog's Parcel_ID}; names: {Model_ID: the catalog's Name};
         sam: load_sam() (read here if not given).
    Out: ({Model_ID: (address, [every distinct street address])}, statistics), or ({}, None) without the SAM file.
    """
    sam = load_sam() if sam is None else sam
    if sam is None:
        return {}, None
    parcels = {model_id: parcel_key(parcel) for model_id, parcel in parcels.items()}
    ids, shapes = [], []
    for tile in tiles:
        for model_id, (shape, _, _) in outlines(tile).items():
            ids.append(model_id)
            shapes.append(shape)
    tree = shapely.STRtree(shapes)
    points = shapely.points(sam["x"].to_numpy(), sam["y"].to_numpy())

    # Inside (with INSIDE_FT to spare): a point inside overlapping models goes to each of them.
    point_index, shape_index = tree.query(points, predicate="dwithin", distance=INSIDE_FT)
    hits = defaultdict(list)
    for p, s in zip(point_index, shape_index):
        hits[ids[s]].append(p)
    inside = np.zeros(len(sam), dtype=bool)
    inside[point_index] = True

    # Inside none: the nearest building on the same parcel, within NEAR_FT.
    near = 0
    loose_points, loose_shapes = tree.query(points[~inside], predicate="dwithin", distance=NEAR_FT)
    loose_rows = np.flatnonzero(~inside)
    best = {}
    for p, s in zip(loose_rows[loose_points], loose_shapes):
        if sam["parcel_id"].iat[p] and sam["parcel_id"].iat[p] == parcels.get(ids[s]):
            distance = shapely.distance(points[p], shapes[s])
            if p not in best or distance < best[p][0]:
                best[p] = (distance, ids[s])
    for p, (_, model_id) in best.items():
        hits[model_id].append(p)
        near += 1

    extent = shapely.box(*shapely.total_bounds(shapes))          # the tiles' area, for the statistics
    in_extent = shapely.contains_xy(extent, sam["x"].to_numpy(), sam["y"].to_numpy())
    result = {}
    for model_id, rows in hits.items():
        result[model_id] = choose(sam.iloc[sorted(set(rows))], parcels.get(model_id, ""), (names or {}).get(model_id, ""))
    statistics = {
        "models": len(ids),
        "models_with_address": len(result),
        "points_in_area": int(in_extent.sum()),
        "points_inside_an_outline": int((inside & in_extent).sum()),
        "points_given_to_a_near_building": near,
        "points_in_area_on_no_building": int((in_extent & ~inside).sum()) - near,
    }
    return result, statistics
