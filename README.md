# Boston 3D City Map

An interactive 3D map of part of Boston, made from the Boston Planning (BPDA) 3D Smart Model data. It was first built in Python and Jupyter notebooks (Notebook 8 is the final Python version), then converted to a web page: the code to JavaScript, and the data to small files the browser can load.

Long-term goal: replicate the city's ArcGIS 3D map ([reference](https://experience.arcgis.com/experience/4e7509ea74174fff927cd83720862571/page/Future)) and add what it can't do, such as notes pinned to precise spots ("19th floor of building X"), and checking apartments for rent and their prices. 
The rentals part works only for the Ora Seaport building for now.

## What you can do on the page

**Move around.** Just like in any other map: Left drag moves the map, right drag turns and tilts it, the mouse wheel zooms.
**Find a building.** Type a name or an address in the search box (one word is enough) and click a result. The **▾** arrow next to Search opens the rest of the options:
- **Home view** and **Overview** bring the camera back to downtown or to the whole map.
- **Clear** removes the spot and its rays; press it again to unselect the building.
- **Color** colors all buildings by a property, like height or land use.
- **Map options** turns things on and off: future buildings, starred places, building details (windows, wall and roof colors), street names and the names of the tallest buildings.
- **Recent** lists the last 5 buildings you clicked, **Saved** the buildings and spots you saved.

**Click a building** to see what the city knows about it in the box at the bottom left: height, floors, what it's used for, when it was built.

**Pick a spot on a wall**, for example a window. The Spot box on the right says which way the wall faces and which floor it is on, and has two tools:
- **Show the view**: rays go out from the spot across everything the wall faces. Red ones hit a building, green ones are open for 2 miles. It lists the buildings that block the view.
- **Sun on the spot**: for any date, when the spot gets direct sun, from sunrise to sunset, and which buildings shade it.

**Save and take notes.** Right click a building to save it or the spot, add notes to either, look at it from the top, the front or the side, or copy its address. Saved places get a ★ on the map.

**Ora Seaport apartments.** Clicking a spot on Ora Seaport shows the apartment there, and whether it was for rent (and the rent) on the day the listing was read from the building's website.

The **?** button at the bottom right explains all of this on the page itself.

## What is real and what is drawn

| What you see | Where it comes from |
|---|---|
| Building shapes and heights | Real: the city's 3D models |
| The ground, streets, trees and parks | Real: the city's 2023 aerial photos |
| Wall colors (brick, siding, wood, glass, concrete) | Real, from the city's property records, which list each building's exterior. Buildings without one stay a plain light color |
| Roofs | The building's wall color, with the light and dark patterns of the aerial photo (rooftop machinery, roof decks) |
| Windows | **Drawn, not real:** one row per floor and one window about every 10 ft. Glass buildings get thin lines instead |
| Floors | The city's floor count when it has one; otherwise estimated from the height. The floor of a spot is always an estimate |
| Street names | The city's street list |
| Future buildings | The city's approved and under-construction projects, in green and pink |

## Where the information comes from

- **Boston Planning (BPDA) 3D Smart Model:** the buildings, the ground, the aerial photos, and a catalog with each building's name, height and status.
- **City of Boston property assessment (FY2026):** floors, land use, year built, exterior finish, number of units, and the address of buildings the catalog doesn't name. Only these columns are read; owner names are never used.
- **City of Boston Street Address Management (SAM) addresses:** [the CSV download](https://data.boston.gov/dataset/live-street-address-management-sam-addresses), saved as `data/live_street_address_management_sam_addresses.csv`. Each building's address is taken from the address points inside its outline (`citymap/addresses.py`); without the file, the page uses the names and parcel addresses as before.
- **City of Boston street segments:** the street names.
- **Ora Seaport's website:** its floor plans and apartment listing.

## How it works, in short

1. **The Python notebooks** read the city's data (about 3 GB) and work out everything the map needs: which building is which, floors, wall directions, street name positions.
2. **`export_web.py`** shrinks it all into small files in `web/data/` (about 3 MB per tile): for each map tile its buildings and ground, a smaller aerial photo and a table with its buildings' details; plus a small search list of every building, and the street names. The page downloads only the tiles near where you look.
3. **The web page** (`web/`) downloads those files and draws the city in the browser. Everything happens on your own computer: the view rays, the sun times and the drawn windows are all worked out in the browser, with no server doing the work.
4. **What you save** (Saved, notes, Recent) stays in your own browser. Other people and other devices don't see it.

## Opening the page on your computer

In a terminal, in the project folder:

```bash
python3 serve.py
```

Then open **http://localhost:8000**. After a change to the page, reload with **Cmd+Shift+R** so the browser doesn't show an old copy.

To rebuild the data files (only needed when the data or the export changes): `.venv/bin/python export_web.py`. Tiles already exported are kept and only new ones are made; `--rebuild` makes them all again, `--table-only` rewrites just the building tables. This needs the downloaded city data and the Python setup described in [`notebooks/README.md`](notebooks/README.md).

## Good to know

- **The map covers part of Boston only:** downtown, Back Bay, the South End, the Seaport and the areas around them. A view ray that reaches the edge counts as "unknown", not "open", because there may be buildings the map doesn't have.
- **No trees** in the view and sun results, so real views and sun can be worse than shown.
- **Windows and floors are estimates.** The 3D models have neither, so a spot is the point you clicked, not a real window.
- **Roofs look soft up close**, because the aerial photos were made smaller for the web.
- **Rents are from the day the listing was read**, not today's.
- **Before publishing the page**, check that the city's licenses allow sharing its 3D models, aerial photos and property data.

## Folders

```
city-mapping/
  web/              the web page (index.html, app.js, ...) and its data files (web/data/)
  serve.py          opens the page on your computer
  export_web.py     turns the city's data into the page's data files
  notebooks/        the Python notebooks the page was built from, with their own README
  citymap/          Python code the notebooks share
  data/             the downloaded city data (not shared; see data/README.md)
  notes/, plan/     research notes and the plan for each phase
```

## More detail

- [`web/README.md`](web/README.md): how the web page works inside (for changing the code) and how to publish it.
- [`notebooks/README.md`](notebooks/README.md): the Python setup, every notebook and module, the data details and measurements.