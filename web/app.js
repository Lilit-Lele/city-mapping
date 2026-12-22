// The web version of Notebook 6 (search, color menu, future buildings, click a building)
// plus Notebook 8: saved places (kept in the browser), street names, the show/hide controls,
// and Step 9 (view check and sun exposure for a spot on a wall).
// Reads the files made by export_web.py (in data/). Coordinates: feet, Z up, like the notebooks.
import * as THREE from "three";
import { MapControls } from "three/addons/controls/MapControls.js";
import { CSS2DRenderer, CSS2DObject } from "three/addons/renderers/CSS2DRenderer.js";
import { buildCollision, buildTerrainCollision, pick, firstHit, viewCheck, rayLines, rayDirection, trueBearing,
         compassLabel, OUTCOME_COLORS, RAY_SETTINGS } from "./rays.js";
import { sunSteps, exposure, hours, sunriseSunset, clockText, STATE_COLORS } from "./sun.js";
import { wallCells } from "./wall.js";
import { floorAtHeight, spotText, hasFloors } from "./floors.js";
import { landUseCategory, condoText } from "./landuse.js";
import { useFacade, disposeFacade, setFacadeOn, setFacadeDefaultColor, setFacadeStructureColor } from "./facade.js";
import { attachBuildingUnits, unitAt, unitLines, websiteLink } from "./units.js";

// ------------------------------------------------------------------ settings (Notebook 6's STYLE etc.)

const STYLE = {
  background: "#eceded",
  buildingColor: "#fbfaf6",
  structureColor: "#cfcac0",    // walls, docks and bridges: a soft warm grey, so thin walls don't stand out as white lines
  highlightColor: "#ffde03",    // a clicked building: yellow (the red spot marker still stands out)
  groupColor: "#fcb760",        // Residential (and Min. floors) highlight: orange
  groupSelectedColor: "#ff8c00", // ... and the one of them that is clicked: a stronger orange
  blockerColor: "#ffb366",      // buildings that block the view (Step 9.1): a lighter orange
  shadeColor: "#b8a9ff",        // the building that shades the spot, and its line (Step 9.2): a light purple
  spotColor: "#ff0000",         // the spot marker: red
  startView: { position: [-10500, -9350, 4000], target: [-10900, -4900, 0] },
  overviewView: { position: [-12500, -34500, 20500], target: [-12500, -10000, 0] },
};

const MAX_SHOWN = 15;
const VERTICAL_LIMIT = 0.3;     // a face is a wall if its normal's up part is below this (as walls.py)
const SPOT_OUT_FT = 2;          // the spot sits 2 ft in front of the wall (as windows.locate)
const RESIDENTIAL_CODES = ["R1", "R2", "R3", "R4", "A", "CM", "RL - RL"];
const HEIGHT_CLASSES = [            // [from ft, up to ft, color, legend text]
  [0, 40, "#fde725", "under 40 ft"],
  [40, 60, "#7ad151", "40-60 ft"],
  [60, 100, "#22a884", "60-100 ft"],
  [100, 300, "#2a788e", "100-300 ft"],
  [300, 10000, "#440154", "300 ft and taller"],
];
const LAND_USE_GROUPS = [           // [group name, codes, color]
  ["Residential", RESIDENTIAL_CODES, "#f2c14e"],
  ["Mixed residential/commercial", ["RC"], "#f78154"],
  ["Commercial", ["C", "CC", "CL"], "#4d9de0"],
  ["Exempt (public, schools...)", ["E", "EA"], "#3bb273"],
  ["Industrial", ["I"], "#7768ae"],
];
const FUTURE_STATUS_COLORS = { "Board Approved": "#267300", "Under Construction": "#ed7894" };

const isBuilding = (row) => row.struct_type === "Building";
// Highlight: Residential = every building people live in: the residential land use codes, plus homes the city files
// under other codes: apartments over shops ("RES /COMMERCIAL USE"), public housing and dormitories.
const RESIDENTIAL_USES = ["RES /COMMERCIAL USE", "BOS HOUSING AUTHOR", "DORMITORY  bd", "DORMITORY  rm"];
// (res_use: the same, from search.json, for a building whose tile's table isn't loaded yet.)
const isResidential = (row) => isBuilding(row) &&
  (RESIDENTIAL_CODES.includes(row.land_use_code) || RESIDENTIAL_USES.includes(row.land_use) || row.res_use === true);
const COLOR_CHOICES = {
  "None": { color: () => STYLE.buildingColor, legend: [] },
  "By height": {
    color: (row) => {
      if (!isBuilding(row) || row.height_ft == null) return STYLE.buildingColor;
      const found = HEIGHT_CLASSES.find(([low, high]) => row.height_ft >= low && row.height_ft < high);
      return found ? found[2] : STYLE.buildingColor;
    },
    legend: HEIGHT_CLASSES.map(([, , color, label]) => [label, color]),
  },
  "By land use": {
    color: (row) => {
      if (!isBuilding(row)) return STYLE.buildingColor;
      const found = LAND_USE_GROUPS.find(([, codes]) => codes.includes(row.land_use_code));
      return found ? found[2] : STYLE.buildingColor;
    },
    legend: LAND_USE_GROUPS.map(([name, , color]) => [name, color]),
  },
  "Residential": {
    color: (row) => (isResidential(row) ? STYLE.groupColor : STYLE.buildingColor),
    legend: [["Residential", STYLE.groupColor]],
  },
  "Taller than 300 ft": {
    color: (row) => (isBuilding(row) && row.height_ft > 300 ? STYLE.groupColor : STYLE.buildingColor),
    legend: [["Taller than 300 ft", STYLE.groupColor]],
  },
};

// ------------------------------------------------------------------ reading export_web.py's files

const ARRAY_TYPES = { uint8: Uint8Array, uint16: Uint16Array, uint32: Uint32Array, float32: Float32Array };

// One .bin.gz tile file -> { header, arrays }. The format is explained in export_web.py, write_tile_file.
// Download a file, trying up to 3 times: a download that fails or hangs for 60 s is started again.
async function fetchBytes(url, tries = 3) {
  for (let attempt = 1; ; attempt++) {
    try {
      const response = await fetch(url, { signal: AbortSignal.timeout(60000) });
      if (!response.ok) throw new Error(`${url}: ${response.status}`);
      return await response.arrayBuffer();
    } catch (error) {
      if (attempt >= tries) throw error;
      console.warn(`Retrying ${url} (${error.message})`);
    }
  }
}

async function readTileFile(url) {
  let buffer = await fetchBytes(url);
  const firstBytes = new Uint8Array(buffer, 0, 2);
  if (firstBytes[0] === 0x1f && firstBytes[1] === 0x8b) {        // gzip's signature: decompress it ourselves
    const stream = new Blob([buffer]).stream().pipeThrough(new DecompressionStream("gzip"));
    buffer = await new Response(stream).arrayBuffer();
  }
  const headerLength = new DataView(buffer).getUint32(0, true);
  const header = JSON.parse(new TextDecoder().decode(new Uint8Array(buffer, 4, headerLength)));
  const arrays = {};
  for (const [name, d] of Object.entries(header.arrays)) {
    const count = d.shape.reduce((a, b) => a * b, 1);
    arrays[name] = new ARRAY_TYPES[d.dtype](buffer, 4 + headerLength + d.start, count);
  }
  return { header, arrays };
}

async function readBuildingTable(url) {
  const table = JSON.parse(new TextDecoder().decode(await fetchBytes(url)));
  return table.rows.map((values) => Object.fromEntries(table.columns.map((column, i) => [column, values[i]])));
}

// ------------------------------------------------------------------ the 3D scene

const container = document.getElementById("view");
const renderer = new THREE.WebGLRenderer({ antialias: true, logarithmicDepthBuffer: true });
renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
renderer.setSize(window.innerWidth, window.innerHeight);
container.appendChild(renderer.domElement);

// Text labels (street names, saved places) are HTML elements placed over the 3D view at
// their 3D positions by CSS2DRenderer, like pyvista's point labels. They always face the camera.
const labelRenderer = new CSS2DRenderer({ element: document.getElementById("labels") });
labelRenderer.setSize(window.innerWidth, window.innerHeight);

const scene = new THREE.Scene();
scene.background = new THREE.Color(STYLE.background);

const camera = new THREE.PerspectiveCamera(40, window.innerWidth / window.innerHeight, 5, 300000);
camera.up.set(0, 0, 1);
// Mouse: left drag pans, right drag and middle drag rotate/tilt, the wheel zooms. Clicks (no movement):
// left selects the building and spot, right selects and opens the menu (showMenu), middle swings between
// looking down and looking from the side (toggleTilt).
const controls = new MapControls(camera, renderer.domElement);
controls.mouseButtons = { LEFT: THREE.MOUSE.PAN, MIDDLE: THREE.MOUSE.ROTATE, RIGHT: THREE.MOUSE.ROTATE };
controls.maxPolarAngle = Math.PI / 2 - 0.05;
controls.enableDamping = true;

scene.add(new THREE.AmbientLight(0xffffff, 1.4));
const sunLight = new THREE.DirectionalLight(0xffffff, 2.0);
sunLight.position.set(-0.5, -0.8, 1);
scene.add(sunLight);

const buildingMaterial = new THREE.MeshPhongMaterial({ vertexColors: true, flatShading: true, shininess: 0, specular: 0x000000 });
setFacadeDefaultColor(STYLE.buildingColor);                       // buildings in this color get their wall color
setFacadeStructureColor(STYLE.structureColor);                   // walls, docks, bridges: plain, not pulled forward

function setView(view) {
  camera.position.set(...view.position);
  controls.target.set(...view.target);
  controls.update();
}

let flight = null;
// Fly the camera to a view. The aimed-at point lands in the middle of the part of the screen the panels
// don't cover (between the left panel and the Spot panel), unless centered = false (Home view, Overview).
function flyTo(view, centered = true) {
  const target = new THREE.Vector3(...view.target);
  const position = new THREE.Vector3(...view.position);
  if (centered) {
    const shift = freeArea().shiftPx * worldPerPixel(position.distanceTo(target));
    const right = target.clone().sub(position).cross(camera.up).setZ(0).normalize();
    target.addScaledVector(right, shift);
    position.addScaledVector(right, shift);
  }
  flight = {
    start: performance.now(),
    fromPosition: camera.position.clone(), fromTarget: controls.target.clone(),
    toPosition: position, toTarget: target,
  };
  render();
}

// The part of the screen not covered by the left panel or the Spot panel: its width, its width / height,
// and how far (px) the screen's middle is to the left of its middle (negative = to the right).
function freeArea() {
  const visible = (id) => { const box = $(id).getBoundingClientRect(); return box.width > 0 ? box : null; };
  const leftBox = visible("controls"), rightBox = visible("spot");
  const left = leftBox ? leftBox.right : 0;
  const right = rightBox ? rightBox.left : window.innerWidth;
  const width = right - left;
  if (width < 200) return { width: window.innerWidth, aspect: camera.aspect, shiftPx: 0 };   // phone: panels cover it
  return { width, aspect: width / window.innerHeight, shiftPx: (window.innerWidth - left - right) / 2 };
}
// Feet per screen pixel at this distance from the camera.
const worldPerPixel = (distance) => (2 * distance * Math.tan(THREE.MathUtils.degToRad(camera.fov / 2))) / window.innerHeight;
// The distance at which something `heightFt` tall and `widthFt` wide fills the free area (with some margin).
function fitDistance(heightFt, widthFt, margin = 1.3) {
  const needed = margin * Math.max(heightFt, widthFt / freeArea().aspect);
  return needed / (2 * Math.tan(THREE.MathUtils.degToRad(camera.fov / 2)));
}

// The middle click: swing the camera around the point it looks at, from looking down to looking at the
// buildings from the side, or back. Same distance and compass direction; only the tilt changes.
const TILT = { topDeg: 0.5, sideDeg: 80, switchAtDeg: 45 };     // degrees away from straight down
function toggleTilt() {
  const offset = camera.position.clone().sub(controls.target);
  const distance = offset.length();
  const fromTilt = Math.acos(THREE.MathUtils.clamp(offset.z / distance, -1, 1));
  const toSide = fromTilt < THREE.MathUtils.degToRad(TILT.switchAtDeg);
  flight = {
    start: performance.now(), orbit: true, target: controls.target.clone(), distance,
    azimuth: Math.atan2(offset.y, offset.x), fromTilt,
    toTilt: THREE.MathUtils.degToRad(toSide ? TILT.sideDeg : TILT.topDeg),
  };
  say(toSide ? "Side view (middle click again to look down)" : "Top view (middle click again for the side view)");
  render();
}
function orbitPosition(f, tilt) {
  return f.target.clone().add(new THREE.Vector3(Math.sin(tilt) * Math.cos(f.azimuth),
                                                Math.sin(tilt) * Math.sin(f.azimuth), Math.cos(tilt)).multiplyScalar(f.distance));
}

// Menu: straight down on the building, north up.
function topView(row) {
  const [xMin, yMin, , xMax, yMax, zMax] = row.box;
  const above = Math.max(3 * Math.max(xMax - xMin, yMax - yMin), 800);
  return { position: [(xMin + xMax) / 2, (yMin + yMax) / 2 - 1, zMax + above], target: [(xMin + xMax) / 2, (yMin + yMax) / 2, zMax] };
}

// Menu: the building seen almost level, from in front of the clicked wall (the middle of that wall), or,
// after a roof click, from the side the camera is on now.
// Menu: the building seen almost level from the side: turned 90° from the front view (the clicked wall's
// direction, or the camera's side after a roof click), on whichever side the camera is nearer to now.
// The clicked wall seen at an angle: 50° to one side of straight in front of it and from above (30° down),
// aimed at the spot, so the spot, its wall and the building show over the neighbors (a level, side-on view
// was hidden behind them in a dense block). After a roof click: the same around the building's middle, from
// the side the camera is on now. Of the two sides, the one nearer the camera.
const SIDE_VIEW = { turnDeg: 50, downDeg: 30 };
function sideView(row) {
  const [xMin, yMin, zMin, xMax, yMax, zMax] = row.box;
  const hasSpot = spot && spot.row === row;
  const aim = hasSpot ? spot.point.clone() : new THREE.Vector3((xMin + xMax) / 2, (yMin + yMax) / 2, (zMin + zMax) / 2);
  const toCamera = new THREE.Vector3(camera.position.x - aim.x, camera.position.y - aim.y, 0);
  const front = (hasSpot ? spot.normal.clone().setZ(0) : toCamera.clone());
  if (front.lengthSq() < 1e-6) front.set(0, -1, 0);
  front.normalize();
  const turn = THREE.MathUtils.degToRad(SIDE_VIEW.turnDeg);
  const left = front.clone().applyAxisAngle(new THREE.Vector3(0, 0, 1), turn);
  const right = front.clone().applyAxisAngle(new THREE.Vector3(0, 0, 1), -turn);
  const across = left.dot(toCamera) >= right.dot(toCamera) ? left : right;
  const size = Math.max(zMax - zMin, Math.hypot(xMax - xMin, yMax - yMin));
  const distance = Math.max(fitDistance(size * 0.8, size * 1.2), 250);
  const down = THREE.MathUtils.degToRad(SIDE_VIEW.downDeg);
  const position = aim.clone().addScaledVector(across, distance * Math.cos(down));
  position.z += distance * Math.sin(down);
  return { position: position.toArray(), target: aim.toArray() };
}

function frontView(row) {
  const [xMin, yMin, zMin, xMax, yMax, zMax] = row.box;
  const aim = new THREE.Vector3((xMin + xMax) / 2, (yMin + yMax) / 2, (zMin + zMax) / 2);
  let out, width = Math.max(xMax - xMin, yMax - yMin);
  if (spot && spot.row === row) {
    out = spot.normal.clone();
    let wallPoint = spot.surfacePoint.clone();
    if (spot.wall) {                                               // the middle of the clicked wall
      const s = spot.surfacePoint.dot(spot.wall.right);
      width = spot.wall.width * spot.wall.columns;
      wallPoint = wallPoint.addScaledVector(spot.wall.right, spot.wall.sMin + width / 2 - s);
    }
    aim.x = wallPoint.x;
    aim.y = wallPoint.y;
  } else {
    out = new THREE.Vector3(camera.position.x - aim.x, camera.position.y - aim.y, 0);
    if (out.lengthSq() < 1) out.set(0, -1, 0);
    out.normalize();
  }
  const distance = Math.max(1.6 * Math.max(zMax - zMin, width / camera.aspect), 400);
  const position = aim.clone().addScaledVector(out, distance);
  position.z += distance * Math.tan(THREE.MathUtils.degToRad(6));   // a little above level (the controls stop at 3°)
  return { position: position.toArray(), target: aim.toArray() };
}

function buildingView(row, fromAngle = 20, downAngle = 30) {
  const [xMin, yMin, zMin, xMax, yMax, zMax] = row.box;
  const center = [(xMin + xMax) / 2, (yMin + yMax) / 2, (zMin + zMax) / 2];
  const distance = Math.max(2.5 * Math.max(zMax - zMin, xMax - xMin, yMax - yMin), 700);
  const side = THREE.MathUtils.degToRad(fromAngle);
  const down = THREE.MathUtils.degToRad(downAngle);
  const direction = [-Math.sin(side) * Math.cos(down), -Math.cos(side) * Math.cos(down), Math.sin(down)];
  return { position: center.map((c, i) => c + distance * direction[i]), target: center };
}

// A camera in front of the spot's wall, looking at it (like windows.wall_view), or from behind and above
// looking out over the view fan.
function spotView(spot, kind, fan = null) {
  const out = new THREE.Vector3(spot.normal.x, spot.normal.y, 0).normalize();
  if (kind === "fan") return fanView(spot, out, fan);
  return { position: spot.point.clone().addScaledVector(out, 900).add(new THREE.Vector3(0, 0, -40)).toArray(),
           target: spot.point.toArray() };
}

// The view check: from behind the spot's building and above, looking down at about 55°, close enough that
// the building and its rays fill the screen. The rays reach R feet: the 80th-percentile ray length, kept
// between 300 ft and 3,000 ft so a few long rays (or 2-mile open ones) don't make the building tiny.
function fanView(spot, out, fan) {
  const lengths = (fan || []).map((ray) => ray.distance).sort((a, b) => a - b);
  const reach = lengths.length ? lengths[Math.floor(0.8 * (lengths.length - 1))] : 1500;
  const R = THREE.MathUtils.clamp(reach, 300, 3000);
  const target = spot.point.clone().addScaledVector(out, 0.35 * R);
  target.z = spot.row.box[2];                                      // ground level under the spot
  const distance = fitDistance(1.3 * R, 2.1 * R, 1.1);           // the fan is ~2R wide (88° each side)
  const down = THREE.MathUtils.degToRad(55);
  const position = target.clone().addScaledVector(out, -distance * Math.cos(down));
  position.z += distance * Math.sin(down);
  return { position: position.toArray(), target: target.toArray() };
}

// The sun check: the spot's building, zoomed in to fill the screen, seen from in front of the clicked wall
// and a little above (25° down), so the wall and its sun ray are in view.
function sunView(spot) {
  const [xMin, yMin, zMin, xMax, yMax, zMax] = spot.row.box;
  const out = new THREE.Vector3(spot.normal.x, spot.normal.y, 0).normalize();
  const target = new THREE.Vector3((xMin + xMax) / 2, (yMin + yMax) / 2, (zMin + zMax) / 2);
  const width = Math.hypot(xMax - xMin, yMax - yMin);
  const distance = Math.max(fitDistance(zMax - zMin, width), 300);
  const down = THREE.MathUtils.degToRad(25);
  const position = target.clone().addScaledVector(out, distance * Math.cos(down));
  position.z += distance * Math.sin(down);
  return { position: position.toArray(), target: target.toArray() };
}

// ------------------------------------------------------------------ making meshes from the tile files

// Terrain: a flat grid lifted to the heights, with the aerial photo. The geometry is moved to its place in
// feet (instead of moving the mesh), so the click search structure can use it directly.
function makeTerrain(header, heights, photoUrl) {
  const t = header.terrain;
  const [left, right, bottom, top] = t.bounds;
  const geometry = new THREE.PlaneGeometry(right - left, top - bottom, t.columns - 1, t.rows - 1);
  const position = geometry.attributes.position;
  for (let i = 0; i < position.count; i++) position.setZ(i, t.low + (heights[i] / 65535) * (t.high - t.low));
  geometry.translate((left + right) / 2, (bottom + top) / 2, 0);
  // photoReady: done when the photo has arrived (or failed). The tile is shown only then: before it, the ground and
  // the roofs (which use the photo too) were drawn black for a moment.
  let photoArrived;
  const photoReady = new Promise((resolve) => { photoArrived = resolve; });
  const texture = new THREE.TextureLoader().load(photoUrl, () => { photoArrived(); render(); }, undefined, () => photoArrived());
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.anisotropy = renderer.capabilities.getMaxAnisotropy();
  const mesh = new THREE.Mesh(geometry, new THREE.MeshBasicMaterial({ map: texture }));
  mesh.userData.photo = { texture, bounds: [left, right, bottom, top] };   // also laid on the roofs (facade.js)
  mesh.userData.photoReady = photoReady;
  return mesh;
}

function makeBuildings(header, arrays) {
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute("position", new THREE.BufferAttribute(arrays.positions, 3, true));
  geometry.setIndex(new THREE.BufferAttribute(arrays.triangles, 1));
  const colors = new Uint8Array(arrays.positions.length);
  geometry.setAttribute("color", new THREE.BufferAttribute(colors, 3, true));
  const mesh = new THREE.Mesh(geometry, buildingMaterial);
  const [low, high] = [header.low, header.high];
  mesh.scale.set(high[0] - low[0], high[1] - low[1], high[2] - low[2]);
  mesh.position.set(...low);
  return { mesh, colors, building: arrays.building };
}

function paintLayer(layer) {
  const { colors, building, buildingColors } = layer;
  for (let p = 0; p < building.length; p++) {
    const b = building[p] * 3;
    colors[p * 3] = buildingColors[b];
    colors[p * 3 + 1] = buildingColors[b + 1];
    colors[p * 3 + 2] = buildingColors[b + 2];
  }
  layer.mesh.geometry.attributes.color.needsUpdate = true;
}

const colorCache = new Map();
function rgb255(hex) {
  if (!colorCache.has(hex)) {
    const c = new THREE.Color(hex);
    colorCache.set(hex, [c.r, c.g, c.b].map((v) => Math.round(v * 255)));
  }
  return colorCache.get(hex);
}

// ------------------------------------------------------------------ state

// What the rays test against (rays.js): the loaded tiles' building layers and terrains, and area = the tile grid
// with which tiles are loaded (rays.js, distanceToEdge). Only the tiles near the camera are loaded (see "loading").
const world = { layers: [], terrains: [], area: null };
// Every building the page knows, by savedKey (its Model_ID; future ones "future/<tile>/<number>"). From search.json
// at first (a "stub": name, address, tile, height only), then filled in with the whole row when its tile's
// table loads (mergeTable). Always the same object, so Saved, Recent and the search results keep pointing at it.
const rowsBySavedKey = new Map();
let searchRows = [];             // today's buildings of every tile, for search (stubs or whole rows)
// Today's buildings of the tiles loaded now (the "Color by" and Min. floors counts, the tests).
const loadedCurrentRows = () => world.layers.filter((layer) => layer.kind === "current").flatMap((layer) => layer.rows);
let colorChoice = "None";
let highlighted = null;          // the highlighted row, or null
const marked = new Map();        // row -> color: blocking or shading buildings of the spot tools
let spot = null;                 // the clicked wall spot (Step 9), or null
const spotOverlay = new THREE.Group();   // the spot's marker, rays, sun line and wall cells
scene.add(spotOverlay);

function layerColor(layer, row) {
  const building = row.main || row;          // a part of a building (building_groups.csv) looks like its main model
  const color = marked.has(row) ? marked.get(row)
    : layer.kind === "future" ? FUTURE_STATUS_COLORS[row.status] || STYLE.groupColor
    : choiceColor(building);
  const plain = color === STYLE.buildingColor;
  if (building !== highlighted) return plain && !isBuilding(row) ? STYLE.structureColor : color;
  // The clicked building: yellow when it's plain; a highlighted Residential one, its own stronger orange; any other
  // color (a height class, ...) a deeper shade of it, so it stands out from the others but keeps its meaning.
  if (plain) return STYLE.highlightColor;
  return color === STYLE.groupColor ? STYLE.groupSelectedColor : deeperColor(color);
}

// A more saturated, darker shade of a color ("#ff8c00" orange -> a deep burnt orange). Already dark colors
// (the tallest height class's purple) get lighter instead, or the change wouldn't show.
const deeperColors = new Map();
function deeperColor(hex) {
  if (!deeperColors.has(hex)) {
    const hsl = new THREE.Color(hex).getHSL({});
    const lightness = hsl.l < 0.3 ? hsl.l + 0.2 : hsl.l * 0.7;
    deeperColors.set(hex, `#${new THREE.Color().setHSL(hsl.h, Math.min(1, hsl.s * 1.2 + 0.1), lightness).getHexString()}`);
  }
  return deeperColors.get(hex);
}

// "Color by" and Min. floors together: Min. floors is a filter on top of the choice. Only buildings with enough
// floors keep the choice's color (orange when the choice is None); the rest stay plain. (BUG-001: it used to
// replace the choice, so "Residential" + 13 floors also turned offices and courthouses orange.)
function choiceColor(row) {
  if (minFloors > 0 && !meetsMinFloors(row)) return STYLE.buildingColor;
  if (minFloors > 0 && colorChoice === "None") return STYLE.groupColor;
  return COLOR_CHOICES[colorChoice].color(row);
}

function recolor(layer) {
  if (!layer) return;                                            // its tile hasn't loaded yet: addLayer colors it
  layer.rows.forEach((row, i) => layer.buildingColors.set(rgb255(layerColor(layer, row)), i * 3));
  paintLayer(layer);
}

// ------------------------------------------------------------------ small page helpers

const $ = (id) => document.getElementById(id);
const say = (text) => { $("message").textContent = text; };
const feet = (value) => `${Math.round(value).toLocaleString()} ft`;
const nameOf = (row) => (row && row.name) || "(no name)";

// Make an element: el("td", { className: "num" }, "12")
function el(tag, props = {}, ...children) {
  const element = Object.assign(document.createElement(tag), props);
  element.append(...children);
  return element;
}

function swatch(color) { return el("span", { className: "swatch", style: `background:${color}` }); }

function table(headers, rows, numeric = []) {
  return el("table", {},
    el("tr", {}, ...headers.map((h, i) => el("th", { className: numeric.includes(i) ? "num" : "" }, h))),
    ...rows.map((cells) => el("tr", {}, ...cells.map((c, i) => el("td", { className: numeric.includes(i) ? "num" : "" }, c)))));
}

function rowButton(row, text) {
  const button = el("button", {}, text);
  button.onclick = () => goTo(row);
  return el("li", {}, button);
}

function updateLegend() {
  const item = ([label, color]) => el("div", {}, swatch(color), label);
  const legend = minFloors === 0 ? COLOR_CHOICES[colorChoice].legend
    : colorChoice === "None" ? [[`${minFloors} or more floors`, STYLE.groupColor]]
    : COLOR_CHOICES[colorChoice].legend.map(([label, color]) => [`${label}, ${minFloors}+ floors`, color]);
  $("legend").replaceChildren(...legend.map(item));
  // The future buildings' colors go under their checkbox (in Filters), only while they're shown.
  $("future-legend").replaceChildren(...($("future-box").checked ? Object.entries(FUTURE_STATUS_COLORS).map(item) : []));
}

// Only fields that have a value: empty or unknown ones are left out, and a line with nothing left is dropped.
// Status is shown only for buildings not built yet (Board Approved, Under Construction), not for Current ones.
function buildingLines(row) {
  const known = (value) => value != null && value !== "" && !/^(unknown|\?)$/i.test(String(value).trim());
  const line = (sep, ...parts) => parts.filter(([, value]) => known(value))
    .map(([label, value, unit = ""]) => `${label ? `${label}: ` : ""}${value}${unit}`).join(sep);
  // Category and the city's land use in one: "Mixed use (RES /COMMERCIAL USE)", or just the land use
  // when it has no category ("OTHER EXEMPT BLDG").
  const category = landUseCategory(row.land_use);
  const landUse = !known(row.land_use) ? null
    : row.land_use === "CONDO MAIN" ? condoText(row)                // what its units are, not a guessed use
    : category ? `${category} (${row.land_use})` : row.land_use;
  return [
    // Floors: the city's count; without one, the count estimated from the height (once, not on a second line).
    line("   ", ["Height", row.height_ft == null ? null : Math.round(row.height_ft), " ft"],
      ["Floors", row.floors ?? (hasFloors(row) ? `${row.floor_count} (estimated)` : null)]),
    // Type only for the non-buildings (Wall, Dock, Bridge).
    line(", ", ["Type", row.struct_type === "Building" ? null : row.struct_type], ["Use", row.struct_use]),
    line("   ", [null, landUse], ["Built", row.year_built]),
    row.status !== "Current" ? line("", ["Status", row.status]) : "",
  ].filter(Boolean);
}

// The building's information; extra = more lines under it (the clicked spot, or a saved place's note).
let shownInfo = { row: null, extra: [] };       // what the box shows, to redraw it after Save
function showInfo(row, extra = []) {
  const info = $("info");
  shownInfo = { row, extra };
  if (!row) { info.style.display = "none"; return; }
  const close = el("button", { className: "close" }, "×");
  close.onclick = () => select(null);
  if (!isBuilding(row)) {                    // a wall, dock or bridge: only what it is and where; nothing to save
    const street = streetAddress(row);
    info.replaceChildren(close, el("div", { className: "name" }, row.struct_type || "Structure"),
      ...(street ? [el("div", { className: "small address" }, street)] : []));
    info.style.display = "block";
    return;
  }
  // The building's name, then its street address (what Copy address copies). About half the city's buildings
  // have only an address for a name ("6 MARLBOROUGH ST"): their title is the address itself, with no second
  // address line ("Unnamed building" only when there is no address at all).
  const street = streetAddress(row);
  const words = (text) => (text || "").toLowerCase().replace(/-/g, " ").split(/\s+/).filter(Boolean).sort().join(" ");
  const nameIsAddress = /^\s*\d/.test(row.name || "") || (row.address && words(row.name) === words(row.address));
  const named = row.name && !nameIsAddress;
  const title = named ? row.name : street || "Unnamed building";
  const addressLine = named && street ? [el("div", { className: "small address" }, street)] : [];
  info.replaceChildren(close, el("div", { className: "name" + (named ? "" : " address") }, title), ...addressLine,
    ...buildingLines(row).map((line) => el("div", { className: "small" }, line)), ...siteLinkElements(row));
  // (Buildings with extra data, e.g. Ora Seaport, no longer list their "Building details" here: the apartment
  //  at a clicked spot and the website link are in the Spot panel.)
  for (const [i, line] of [].concat(extra).filter(Boolean).entries()) {
    const element = lineElement(line);
    if (i === 0) element.style.marginTop = "6px";
    info.append(element);
  }
  info.append(saveButtons(row));
  info.style.display = "block";
}

// One line of the info box. ⚠ = the website contradicts itself (highlighted); ℹ / ? = a note about the
// 3D model or the city's data, or something nobody says (units.js, noteText).
function lineElement(line) {
  const className = line.startsWith("⚠") ? "small mismatch" : /^[ℹ?] /.test(line) ? "small data-note"
    : line.startsWith("Note: ") ? "small note" : "small";
  return el("div", { className }, line);
}

// The building's website, to check the real, current information (an empty list if it has none).
function websiteLinkElements(building) {
  const link = websiteLink(building);
  return link ? [el("div", { className: "small" }, el("a", { href: link.href, target: "_blank", rel: "noopener" }, link.text))] : [];
}

function select(row, extra = []) {
  if (row && row.main) row = row.main;      // a click on a part of a building selects the whole building
  const previous = highlighted;
  highlighted = row;
  // The tiles of the old and the new building, with all their parts (a part can be in a neighbouring tile).
  const layers = new Set([previous, row].filter(Boolean).flatMap((r) => [r, ...(r.parts || [])]).map((r) => r.layerRef));
  for (const layer of world.layers) if (layers.has(layer)) recolor(layer);
  showInfo(row, extra);
  if (row) rememberRecent(row);
  markListSelection(true);
  render();
}

// --- the last 5 buildings clicked (or opened), newest first: kept in this browser only, like Saved
const RECENT_STORAGE_KEY = "boston3d.recent.v1";
const RECENT_MAX = 5;
let recentKeys = [];
function readRecent() {
  try {
    const list = JSON.parse(localStorage.getItem(RECENT_STORAGE_KEY) || "[]");
    return Array.isArray(list) ? list.slice(0, RECENT_MAX) : [];
  } catch { return []; }
}
function rememberRecent(row) {
  const key = savedKey(row);
  recentKeys = [key, ...recentKeys.filter((k) => k !== key)].slice(0, RECENT_MAX);
  try { localStorage.setItem(RECENT_STORAGE_KEY, JSON.stringify(recentKeys)); } catch { /* storage blocked: this visit only */ }
  drawRecent();
}
function drawRecent() {
  const rows = recentKeys.map((key) => rowsBySavedKey.get(key)).filter(Boolean);
  $("recent-count").textContent = rows.length ? `(${rows.length})` : "";
  $("recent-list").replaceChildren(...rows.map((row) => rowButton(row, nameOf(row))));
  $("recent-note").textContent = rows.length ? "" : "Buildings you click show here.";
}

// Fly to a building and select it. A building only known from search.json (its tile's table not loaded yet) has
// no box to fly to: its tile's table is read first (small and quick; the 3D tile follows when the camera stops).
async function goTo(row) {
  if (!row.box) {
    say(`Finding ${nameOf(row)}...`);
    await rowDetails(row);
    if (!row.box) { say(`Couldn't load the details of ${nameOf(row)}. Try again in a moment.`); return; }
  }
  select(row);
  flyTo(buildingView(row));
  say(nameOf(row));
}

// ------------------------------------------------------------------ Notebook 6: search, colors, future

const clean = (text) => text.split(/\s+/).filter(Boolean).join(" ").toLowerCase();
// What search looks in: the name and the city's address for the building ("725 albany st"), kept apart by
// " | " so a search can't run from one into the other.
const searchText = (row) => clean([row.name, row.sam_address].filter(Boolean).join(" | "));

function search(text) {
  const wanted = clean(text);
  const list = $("results");
  list.replaceChildren();
  if (!wanted) { say("Type a name or an address first."); return; }
  const matches = searchRows.filter((row) => row.searchName.includes(wanted))
    .sort((a, b) => (b.height_ft ?? -1) - (a.height_ft ?? -1));
  if (matches.length === 0) {
    say("No building name contains that. Try a shorter piece, e.g. one word of the name or the street.");
    return;
  }
  list.append(...matches.slice(0, MAX_SHOWN).map((row) =>
    rowButton(row, `${row.name}  (${row.height_ft == null ? "?" : Math.round(row.height_ft)} ft, ${row.tile})`)));
  const shown = matches.length > MAX_SHOWN ? `, showing the ${MAX_SHOWN} tallest` : "";
  say(`${matches.length} matches${shown}. Click one to go there.`);
}

function setColorChoice(choice) {
  colorChoice = choice;
  // Wall colors and roof photos stay on: facade.js gives them only to buildings still in the plain color,
  // so the ones this choice colors (e.g. Residential in orange) stand out and the rest keep their own look.
  for (const layer of world.layers) if (layer.kind === "current") recolor(layer);
  updateLegend();
  sayColoredCount();
  render();
}

// --- Min. floors: today's buildings with at least this many floors are colored orange (0 = off); every other
// building keeps its usual look. With a "Color by" choice it filters that choice instead (choiceColor).
// Future buildings have no floor counts and keep their own colors.
let minFloors = 0;
// Only real buildings (as the "Color by" choices): bridges, docks and walls get floor counts estimated from
// their height too, so a tall bridge would otherwise turn orange.
const meetsMinFloors = (row) => minFloors > 0 && isBuilding(row) && (row.floor_count ?? 0) >= minFloors;

function setMinFloors(value) {
  minFloors = value;
  $("floors-value").textContent = value ? String(value) : "off";
  for (const layer of world.layers) if (layer.kind === "current") recolor(layer);
  updateLegend();
  sayColoredCount();
  render();
}

// "412 residential buildings with 4 or more floors in Boston" (Count and list: All of Boston), or "... in a 1.9-mile
// radius" (Around the view: within loadRadius() of the point the camera looks at, the area whose tiles are loaded).
// Counted from search.json's rows, which know every building's floors and land use, so far tiles count too. A
// part of another building (building_groups.csv) is counted as its main model only.
const COUNTED_AS = {               // "Color by" choice -> [one, several]
  "None": ["building", "buildings"],
  "By height": ["building colored by height", "buildings colored by height"],
  "By land use": ["building colored by land use", "buildings colored by land use"],
  "Residential": ["residential building", "residential buildings"],
  "Taller than 300 ft": ["building taller than 300 ft", "buildings taller than 300 ft"],
};
let countMessage = "";             // the count as last shown, or ""
let matches = [];                  // the colored buildings counted now, most floors first (the list under the legend)
let matchesKey = "";               // what the list shows now (redrawn only when it changes)
let matchesShown = 0;
const MATCHES_STEP = 50;           // the list shows this many more each "Show more"
const filterActive = () => colorChoice !== "None" || minFloors > 0;
const rowCenter = (row) => row.center
  || (row.box ? [(row.box[0] + row.box[3]) / 2, (row.box[1] + row.box[4]) / 2] : null);

function findMatches() {
  if (!filterActive()) return [];
  const aroundView = $("count-area").value === "radius";
  const radius = loadRadius(), { x, y } = controls.target;
  return searchRows.filter((row) => {
    if (row.is_part || !isBuilding(row) || choiceColor(row) === STYLE.buildingColor) return false;
    if (!aroundView) return true;
    const center = rowCenter(row);
    return center != null && Math.hypot(center[0] - x, center[1] - y) <= radius;
  }).sort((a, b) => (b.floor_count ?? -1) - (a.floor_count ?? -1) || (b.height_ft ?? -1) - (a.height_ft ?? -1));
}

function sayColoredCount() {
  updateMatches(true);
}
// The camera moved or a tile loaded: count again (Around the view), unless another message has replaced the count.
function refreshColoredCount() {
  if (filterActive() && $("count-area").value === "radius") updateMatches($("message").textContent === countMessage);
  else updateMatchMarkers();
}

// Count, list and mark the colored buildings. say: show the count in the message line.
function updateMatches(sayIt) {
  matches = findMatches();
  $("matches-box").hidden = !filterActive();
  if (!filterActive()) {
    countMessage = "";
    if (sayIt) say("");
  } else {
    const count = matches.length;
    const what = COUNTED_AS[colorChoice][count === 1 ? 0 : 1];
    const floors = minFloors > 0 ? ` with ${minFloors} or more floors` : "";
    const where = $("count-area").value === "radius" ? `in a ${(loadRadius() / 5280).toFixed(1)}-mile radius` : "in Boston";
    countMessage = `${count.toLocaleString()} ${what}${floors} ${where}`;
    if (sayIt) say(countMessage);
  }
  drawMatchList(false);
  updateMatchMarkers(true);
}

// The list: name (or address), floors, and a 🔗 to the building's own website when it has one.
// A building with a known website is listed by the name it goes by ("Ora Seaport", not the model's "Parcel K").
const listName = (row) => row.site?.name || nameOf(row);
// "Rent/sale info": the matches with a building website of their own (leasing or sales), each website once (a complex such as Harbor Point is dozens of
// models sharing one site: it is listed at its tallest, the first in the sorted matches).
function withSites(rows) {
  const seen = new Set();
  return rows.filter((row) => row.site && !seen.has(row.site.url) && seen.add(row.site.url));
}
function drawMatchList(more) {
  const sitesOnly = $("sites-only-box").checked;
  const listed = sitesOnly ? withSites(matches) : matches;
  matchesListed = listed;
  const key = `${sitesOnly}|${listed.length}|${listed.slice(0, 3).map((row) => row.id).join()}`;
  if (!more && key === matchesKey) return;                         // the same list: keep its scroll position
  matchesKey = key;
  matchesShown = more ? matchesShown + MATCHES_STEP : MATCHES_STEP;
  const items = listed.slice(0, matchesShown).map((row) => {
    const floors = row.floor_count != null ? `${row.floor_count} fl.` : "";
    const go = el("button", { className: "go", title: [listName(row), row.sam_address].filter(Boolean).join(", ") },
      `${listName(row)}${floors ? `  ·  ${floors}` : ""}`);
    go.onclick = () => goTo(row);
    const link = row.site ? [el("a", { className: "site", href: row.site.url, target: "_blank", rel: "noopener",
                                        title: `The building's website: ${row.site.url}` }, "🔗")] : [];
    return el("li", {}, go, ...link);
  });
  if (!items.length) items.push(el("li", { className: "small" }, sitesOnly ? "None of these has rent/sale info." : "None."));
  $("match-list").replaceChildren(...items);
  $("match-summary").textContent = `Buildings list (${listed.length.toLocaleString()})`;
  const left = listed.length - matchesShown;
  $("match-more").hidden = left <= 0;
  $("match-more").textContent = `Show ${Math.min(left, MATCHES_STEP)} more (${left.toLocaleString()} not shown)`;
  $("match-export").disabled = listed.length === 0;
  markListSelection(false);
}

// The selected building's line in the list: in the selected orange (STYLE.groupSelectedColor), and, while the list
// is open, shown (with "Show more" as far as needed) and scrolled to. With Rent/sale info, a complex is one line:
// any of its models (same website) marks it.
let matchesListed = [];
function listIndexOf(row) {
  if (!row) return -1;
  return matchesListed.findIndex((r) => r.id === row.id || (row.site && r.site && r.site.url === row.site.url));
}
function markListSelection(scroll) {
  const list = $("match-list");
  for (const li of list.querySelectorAll("li.current")) li.classList.remove("current");
  const index = listIndexOf(highlighted);
  if (index < 0) return;
  if (scroll && $("match-fold").open && index >= matchesShown) {
    matchesShown = Math.ceil((index + 1) / MATCHES_STEP) * MATCHES_STEP - MATCHES_STEP;
    drawMatchList(true);                                           // (marks it again, without scrolling)
  }
  const li = list.children[index];
  if (!li) return;
  li.classList.add("current");
  if (scroll && $("match-fold").open) li.scrollIntoView({ block: "nearest" });
}
$("match-fold").addEventListener("toggle", () => markListSelection(true));
document.documentElement.style.setProperty("--selected-orange", STYLE.groupSelectedColor);

// Markers for the matches whose tile isn't loaded (they can't be colored in 3D yet): a dot in the building's
// color on the tile's flat picture. A tile that loads colors its buildings, and loses its dots.
const matchMarkers = new THREE.Points(new THREE.BufferGeometry(),
  new THREE.PointsMaterial({ size: 6, sizeAttenuation: false, vertexColors: true }));
matchMarkers.renderOrder = 1;
scene.add(matchMarkers);
let markedTilesKey = "";
function updateMatchMarkers(force = false) {
  const loaded = [...tileStates.values()].filter((tile) => tile.status === "loaded").map((tile) => tile.name).join();
  if (!force && loaded === markedTilesKey) return;
  markedTilesKey = loaded;
  const positions = [], colors = [], color = new THREE.Color();
  for (const row of matches) {
    const tile = tileStates.get(row.tile);
    const center = rowCenter(row);
    if (!tile || tile.status === "loaded" || !center) continue;
    positions.push(center[0], center[1], (tile.entry.ground_ft ?? 0) + 8);
    color.set(choiceColor(row));
    colors.push(color.r, color.g, color.b);
  }
  matchMarkers.geometry.dispose();
  matchMarkers.geometry = new THREE.BufferGeometry();
  matchMarkers.geometry.setAttribute("position", new THREE.Float32BufferAttribute(positions, 3));
  matchMarkers.geometry.setAttribute("color", new THREE.Float32BufferAttribute(colors, 3));
  render();
}

function matchesCsv() {
  const sitesOnly = $("sites-only-box").checked;
  const listed = sitesOnly ? withSites(matches) : matches;
  const header = ["Building", "Address", "Floors", "Height (ft)", "Land use code", "Building website", "Availability",
                  "Kind", "Google Maps"];
  const lines = listed.map((row) => [
    listName(row), row.sam_address || streetAddress(row) || "", row.floor_count ?? "",
    row.height_ft == null ? "" : Math.round(row.height_ft), row.land_use_code || "",
    row.site?.url || "", row.site?.availability || "", row.site?.kind || "",
  ].map(csvCell).concat(linkCell(googleMapsUrl(row))).join("\t"));
  return { count: listed.length, text: [header.join("\t"), ...lines].join("\r\n") + "\r\n" };
}
$("match-export").onclick = () => {
  const { count, text } = matchesCsv();
  if (!count) return;
  const url = URL.createObjectURL(new Blob([utf16le(text)], { type: "text/csv;charset=utf-16le" }));
  el("a", { href: url, download: `boston3d-buildings-${new Date().toISOString().slice(0, 10)}.csv` }).click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  say(`Exported ${count.toLocaleString()} building${count === 1 ? "" : "s"}`);
};
$("match-more").onclick = () => drawMatchList(true);
$("sites-only-box").addEventListener("change", () => drawMatchList(false));
$("count-area").addEventListener("change", () => updateMatches(true));
$("floors-slider").addEventListener("input", (event) => setMinFloors(Number(event.target.value)));

function setFutureVisible(visible) {
  for (const layer of world.layers) if (layer.kind === "future") layer.mesh.visible = visible;
  if (!visible && highlighted && highlighted.layer === "future") select(null);
  updateLegend();
  render();
}

$("search-form").addEventListener("submit", (event) => { event.preventDefault(); search($("search-text").value); });
// The arrow next to Search: shows or hides everything under the search (closed when the page opens).
$("more-button").onclick = () => {
  const box = $("more-controls"), open = box.hidden;
  box.hidden = !open;
  $("more-button").textContent = open ? "▴" : "▾";
  $("more-button").setAttribute("aria-expanded", String(open));
  $("more-button").title = open ? "Fewer options" : "More options";
};
// Tab in the empty search box takes the example (the placeholder's "Ora Seaport") and searches for it.
const SEARCH_EXAMPLE = "Ora Seaport";
$("search-text").addEventListener("keydown", (event) => {
  if (event.key !== "Tab" || event.shiftKey || $("search-text").value.trim()) return;
  event.preventDefault();
  $("search-text").value = SEARCH_EXAMPLE;
  search(SEARCH_EXAMPLE);
});
for (const choice of Object.keys(COLOR_CHOICES)) $("color-menu").append(new Option(choice, choice));
$("color-menu").addEventListener("change", (event) => setColorChoice(event.target.value));
$("future-box").addEventListener("change", (event) => setFutureVisible(event.target.checked));
$("home-button").onclick = () => flyTo(STYLE.startView, false);
$("overview-button").onclick = () => flyTo(STYLE.overviewView, false);
// Clear: remove the spot with its view rays, sun rays and colored buildings, set "Color by" back to None
// and Min. floors to off, and leave only the selected building. Pressed again (nothing else left): unselect the building too.
$("clear-button").onclick = () => {
  const colored = colorChoice !== "None", filtered = minFloors > 0;
  if (colored) {                                                   // "Color by" back to None too
    $("color-menu").value = "None";
    setColorChoice("None");
  }
  if (filtered) {                                                  // and Min. floors back to off
    $("floors-slider").value = 0;
    setMinFloors(0);
  }
  if (!spot && !marked.size) { if (!colored && !filtered) select(null); return; }
  showShadeLink(null);
  showBlocker(null);
  clearSpot();
  if (highlighted) showInfo(highlighted, []);
  render();
};

// ------------------------------------------------------------------ Notebook 8, Step 9: the spot

// Remove what the previous spot tool drew (rays, sun line, wall cells) and its marked buildings.
function clearSpotDrawings({ keepMarker = true } = {}) {
  for (const child of [...spotOverlay.children]) {
    if (keepMarker && child.userData.isMarker) continue;
    spotOverlay.remove(child);
    child.geometry?.dispose();
  }
  if (marked.size) {
    const layersToRecolor = new Set([...marked.keys()].map((row) => row.layerRef));
    marked.clear();
    for (const layer of layersToRecolor) recolor(layer);
  }
}

function clearSpot() {
  clearSpotDrawings({ keepMarker: false });
  spot = null;
  pinnedTiles.clear();                                             // the spot's tiles may be unloaded again
  $("spot").style.display = "none";
  render();
}

// A click on a wall: the spot is 2 ft in front of it. The face's outward side is the side the click came from
// (you can only click a wall from outside), so no ray-counting is needed as in walls.make_outward.
// Returns the spot's description, or null for a roof or a ledge.
function setSpot(hit, row) {
  const normal = hit.normal.clone().normalize();
  if (normal.dot(camera.position.clone().sub(hit.point)) < 0) normal.negate();
  if (Math.abs(normal.z) >= VERTICAL_LIMIT) return null;            // a roof or a ledge: not a wall
  normal.z = 0;
  normal.normalize();                                              // a wall faces horizontally
  return setSpotFrom({ layer: hit.layer, buildingNumber: hit.buildingNumber, row, surfacePoint: hit.point.clone(), normal });
}

// The spot itself, from a click or from a saved spot. Describes it in words like the notebook
// (windows.spot_text): floor from the building's floor plan, wall direction, distance along this wall.
function setSpotFrom({ layer, buildingNumber, row, surfacePoint, normal, saved = null }) {
  clearSpotDrawings({ keepMarker: false });
  const bearing = trueBearing(normal);
  spot = { layer, buildingNumber, row, surfacePoint, point: surfacePoint.clone().addScaledVector(normal, SPOT_OUT_FT),
           normal, bearing, saved };
  spot.wall = wallCells(spot);                                     // this wall's outline (View from front aims at its middle)

  let description;
  if (saved) {
    description = saved.description;                               // the words it was saved with
  } else if (hasFloors(row)) {
    description = spotText(row, floorAtHeight(row, surfacePoint.z), compassLabel(bearing));
  } else {                                                         // future buildings have no floor plan
    description = `About ${feet(surfacePoint.z - row.box[2])} above the building's base, ` +
                  `wall facing ${compassLabel(bearing)}`;
  }
  spot.description = description;

  // Buildings with apartment positions (data/buildings/): which apartment is this, and what doesn't match.
  spot.unitLines = [];
  spot.unit = null;
  if (row.unitsData && hasFloors(row)) {
    const floor = floorAtHeight(row, surfacePoint.z);
    const found = unitAt(row.unitsData, surfacePoint, bearing, floor);
    spot.unit = found?.unit || null;
    spot.unitLines = unitLines(row.unitsData, found, floor);
  }

  const marker = new THREE.Mesh(new THREE.SphereGeometry(4, 16, 12), new THREE.MeshBasicMaterial({ color: STYLE.spotColor }));
  marker.position.copy(spot.point);
  marker.userData.isMarker = true;
  spotOverlay.add(marker);

  showSpotText();
  for (const id of ["view-result", "sun-result"]) $(id).replaceChildren();
  $("spot").style.display = "block";
  return description;
}

// The top of the spot panel: its name (★ if saved), the words for where it is, its note, its apartment.
function showSpotText() {
  if (!spot) return;
  const { row, saved, description } = spot;
  $("spot-text").replaceChildren(
    el("div", {}, el("b", {}, saved ? `★ ${saved.label}` : nameOf(row))),
    saved ? el("div", {}, nameOf(row)) : "",
    el("div", {}, description),
    saved?.note ? el("div", { className: "note" }, `Note: ${saved.note}`) : "",
    ...spot.unitLines.map(lineElement),
    ...(spot.unitLines.length ? websiteLinkElements(row.unitsData) : []));
}

$("spot-close").onclick = clearSpot;

// --- 9.1 view check

// The view and sun checks follow rays up to 2 miles: every tile that close to the spot must be loaded first, or a
// building there would be missed. Those tiles stay loaded while the spot is set (pinnedTiles). Out: false if the
// spot changed while they loaded (the check is then not run).
async function tilesAroundSpotReady() {
  const asked = spot;
  const needed = tilesNear(spot.point.x, spot.point.y, RAY_SETTINGS.maxViewFt);
  pinnedTiles.clear();
  for (const tile of needed) pinnedTiles.add(tile);
  const missing = needed.filter((tile) => tile.status !== "loaded" && tile.status !== "failed");
  if (missing.length) {
    say(`Loading ${missing.length} more tile${missing.length === 1 ? "" : "s"} around the spot (the check looks 2 miles out)...`);
    await Promise.all(missing.map((tile) => loadTileSoon(tile)));
    say("");
  }
  return spot === asked;
}

$("view-button").onclick = async () => {
  if (!spot || !(await tilesAroundSpotReady())) return;
  clearSpotDrawings();
  const fan = viewCheck(world, spot);
  spotOverlay.add(coloredLines(spot.point, fan.map((ray) => ({ end: ray.end, color: OUTCOME_COLORS[ray.outcome] }))));

  const counts = { blocked: 0, open: 0, unknown: 0 };
  const blockers = new Map();                                      // row -> { rays, nearest, from, to }
  for (const ray of fan) {
    counts[ray.outcome] += 1;
    if (ray.outcome !== "blocked") continue;
    const row = ray.hit.layer.rows[ray.hit.buildingNumber];
    const entry = blockers.get(row) || { rays: 0, nearest: Infinity, from: ray.bearing, to: ray.bearing };
    entry.rays += 1;
    entry.nearest = Math.min(entry.nearest, ray.distance);
    entry.to = ray.bearing;
    blockers.set(row, entry);
  }
  // No building is colored orange until one is clicked in the list (then only that one, see showBlocker).
  blockerShown = null;
  const sorted = [...blockers.entries()].sort((a, b) => b[1].rays - a[1].rays);
  const list = sorted.length ? el("details", { className: "fold-small" },
    el("summary", { className: "small" }, swatch(STYLE.blockerColor), `Blocking buildings (${sorted.length})`),
    el("ul", { className: "list" }, ...sorted.map(([row]) => {
      const button = el("button", {}, nameOf(row));
      button.onclick = () => showBlocker(row);
      return el("li", {}, button);
    }))) : "";
  if (list) list.addEventListener("toggle", () => { if (!list.open) showBlocker(null); });   // closed: no orange
  $("view-result").replaceChildren(
    // One line each: blocked, open, unknown.
    ...["blocked", "open", "unknown"].map((outcome) =>
      el("div", { className: "small" }, swatch(OUTCOME_COLORS[outcome]), `${counts[outcome]} ${outcome}`)),
    // The blocking buildings, biggest blocker first: closed until its heading is clicked; names only.
    list);
  flyTo(spotView(spot, "fan", fan));
};

// --- 9.2 sun

// The hovered time's sun ray: a thin rod, not a 1-pixel line (that was too thin to see), drawn on top of
// everything. Its thickness follows the camera distance so it stays a few pixels wide.
const sunLine = new THREE.Mesh(new THREE.CylinderGeometry(1, 1, 1, 8),
                               new THREE.MeshBasicMaterial({ color: "#c77700", depthTest: false, transparent: true }));
sunLine.renderOrder = 10;
let sunTimeline = null;
const SUN_RAY_FT = 800;          // a drawn sun ray that reaches the spot is this long (toward the sun)

// Rays from start to each { end, color } as thin rods (browsers draw WebGL lines 1 pixel wide whatever width
// is asked, too thin to see), a bit darker than their legend color, drawn on top of everything. The thickness
// follows the typical ray length, so the fan the camera then frames shows them a few pixels wide.
const RAY_DARKEN = 0.75;
// Rods keep the same width ON SCREEN as the camera zooms (a fixed width in feet looked huge up close): before
// every frame, fitWidth sets their radius to this many pixels across at the spot's distance from the camera.
const RAY_WIDTH_PX = 2;
const rodRadius = (anchor, px) => Math.max(0.03, (px / 2) * worldPerPixel(camera.position.distanceTo(anchor)));

function coloredLines(start, rays) {
  const mesh = new THREE.InstancedMesh(new THREE.CylinderGeometry(1, 1, 1, 6),
    new THREE.MeshBasicMaterial({ depthTest: false, transparent: true }), rays.length);
  const matrix = new THREE.Matrix4(), up = new THREE.Vector3(0, 1, 0), size = new THREE.Vector3();
  const parts = rays.map((ray, i) => {
    mesh.setColorAt(i, new THREE.Color(ray.color).multiplyScalar(RAY_DARKEN));
    return { middle: start.clone().lerp(ray.end, 0.5), length: Math.max(1, ray.end.distanceTo(start)),
             turn: new THREE.Quaternion().setFromUnitVectors(up, ray.end.clone().sub(start).normalize()) };
  });
  mesh.userData.fitWidth = () => {
    const radius = rodRadius(start, RAY_WIDTH_PX);
    parts.forEach((part, i) => mesh.setMatrixAt(i, matrix.compose(part.middle, part.turn, size.set(radius, part.length, radius))));
    mesh.instanceMatrix.needsUpdate = true;
  };
  mesh.userData.fitWidth();
  mesh.frustumCulled = false;                                      // (its bounds aren't updated with the widths)
  mesh.renderOrder = 5;
  return mesh;
}

// A rod from a to b, drawn on top, px pixels wide on screen at a (kept so as the camera moves).
function rod(a, b, color, px = RAY_WIDTH_PX) {
  const mesh = new THREE.Mesh(new THREE.CylinderGeometry(1, 1, 1, 8),
                              new THREE.MeshBasicMaterial({ color, depthTest: false, transparent: true }));
  const radius = rodRadius(a, px);
  mesh.userData.fitWidth = () => { const r = rodRadius(a, px); mesh.scale.x = mesh.scale.z = r; };
  mesh.position.copy(a).lerp(b, 0.5);
  mesh.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), b.clone().sub(a).normalize());
  mesh.scale.set(radius, Math.max(1, a.distanceTo(b)), radius);
  mesh.renderOrder = 10;
  return mesh;
}

// "Blocking buildings" list click: only that building turns orange (the spot's building stays selected, in
// yellow), and the camera moves to see both. null = no orange building (the list was closed).
let blockerShown = null;
function showBlocker(row) {
  if (blockerShown) {
    marked.delete(blockerShown);
    recolor(blockerShown.layerRef);
  }
  blockerShown = row;
  if (!row) { render(); return; }
  marked.set(row, STYLE.blockerColor);
  recolor(row.layerRef);
  if (spot) {
    const [xMin, yMin, zMin, xMax, yMax, zMax] = row.box;
    const center = new THREE.Vector3((xMin + xMax) / 2, (yMin + yMax) / 2, (zMin + zMax) / 2);
    const middle = spot.point.clone().lerp(center, 0.5);
    const apart = Math.max(spot.point.distanceTo(center) + Math.max(xMax - xMin, yMax - yMin), 100);
    const out = new THREE.Vector3(spot.normal.x, spot.normal.y, 0).normalize();
    const distance = Math.max(fitDistance(apart, apart), 400);
    const down = THREE.MathUtils.degToRad(50);
    const position = middle.clone().addScaledVector(out, -distance * Math.cos(down));   // from behind the spot
    position.z += distance * Math.sin(down);
    flyTo({ position: position.toArray(), target: middle.toArray() });
  }
  render();
}

// "Shaded by" list click: only that building turns (light) purple, a thin line from the spot to where the sun's
// ray hits it (the middle of its shade period), and the camera from the side so both are in view.
// row = null (the list was closed): no purple building, no line.
let shadeLink = null, shaderShown = null;
function showShadeLink(row, text) {
  if (shadeLink) { spotOverlay.remove(shadeLink); shadeLink.geometry.dispose(); shadeLink = null; }
  if (shaderShown) { marked.delete(shaderShown); recolor(shaderShown.layerRef); }
  shaderShown = null;
  if (!row || !spot || !sunTimeline) { render(); return; }
  const blocked = sunTimeline.filter((step) => step.state === "shade" && step.hit.layer.rows[step.hit.buildingNumber] === row);
  if (!blocked.length) return;
  const hitPoint = blocked[Math.floor(blocked.length / 2)].hit.point.clone();
  shaderShown = row;
  marked.set(row, STYLE.shadeColor);
  recolor(row.layerRef);
  const middle = spot.point.clone().lerp(hitPoint, 0.5);
  const apart = Math.max(spot.point.distanceTo(hitPoint), 50);
  const across = new THREE.Vector3(-(hitPoint.y - spot.point.y), hitPoint.x - spot.point.x, 0).normalize();
  if (across.lengthSq() < 0.5) across.set(1, 0, 0);
  if (across.dot(spot.normal) < 0) across.negate();               // the side the spot's wall faces
  const distance = Math.max(fitDistance(apart * 0.6, apart * 1.4), 300);
  const down = THREE.MathUtils.degToRad(35);
  const position = middle.clone().addScaledVector(across, distance * Math.cos(down));
  position.z += distance * Math.sin(down);
  flyTo({ position: position.toArray(), target: middle.toArray() });
  // Thin: sized for where the camera is going (about 2 pixels there), not where it is now.
  shadeLink = rod(spot.point, hitPoint, STYLE.shadeColor, 2.5);   // a little wider than the rays
  spotOverlay.add(shadeLink);
  render();
}

// The "Shaded by" list: closed at first; a click shows that building and its line; closing it removes them.
function shadedByList(shaders) {
  const list = el("details", { className: "fold-small" },
    el("summary", { className: "small" }, swatch(STYLE.shadeColor), `Shaded by (${shaders.size})`),
    el("ul", { className: "list" }, ...[...shaders.entries()].map(([row, [first, last, steps]]) => {
      const text = `${nameOf(row)}: ${clockText(first)}-${clockText(last + 10)}, ${(steps / 6).toFixed(1)} h`;
      const button = el("button", {}, text);
      button.onclick = () => showShadeLink(row, text);
      return el("li", {}, button);
    })));
  list.addEventListener("toggle", () => { if (!list.open) showShadeLink(null); });
  return list;
}

function showSunRay(step) {                                         // the ray of one time step, from the spot
  if (!spot) return;
  const direction = rayDirection(step.azimuth, Math.max(step.elevation, 0));
  const end = step.hit ? step.hit.point : spot.point.clone().addScaledVector(direction, 1500);
  const length = Math.max(1, end.distanceTo(spot.point));
  const anchor = spot.point.clone();
  sunLine.position.copy(spot.point).lerp(end, 0.5);
  sunLine.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), end.clone().sub(spot.point).normalize());
  sunLine.scale.set(1, length, 1);
  sunLine.userData.fitWidth = () => { sunLine.scale.x = sunLine.scale.z = rodRadius(anchor, RAY_WIDTH_PX + 1); };
  sunLine.userData.fitWidth();
  sunLine.material.color.set(STATE_COLORS[step.state]);
  if (!sunLine.parent) spotOverlay.add(sunLine);
  render();
}

$("sun-date").value = "2026-12-21";
for (const button of document.querySelectorAll("[data-day]")) {
  button.onclick = () => {                                         // same year as the date field
    const year = ($("sun-date").value || "2026").slice(0, 4);
    $("sun-date").value = `${year}-${button.dataset.day}`;
    $("sun-button").click();
  };
}

$("sun-button").onclick = async () => {
  if (!spot || !$("sun-date").value || !(await tilesAroundSpotReady())) return;
  clearSpotDrawings();
  const day = $("sun-date").value;
  // "sun?" (sunlight from outside the mapped area) is shown and counted as plain sun.
  sunTimeline = exposure(world, spot, sunSteps(day))
    .map((step) => (step.state === "sun?" ? { ...step, state: "sun" } : step));
  const total = hours(sunTimeline);
  const [sunrise, sunset] = sunriseSunset(day);

  const bar = el("div", { id: "timeline" }, ...sunTimeline.map((step, i) => {
    const slice = el("div", { style: `background:${STATE_COLORS[step.state]}` });
    slice.onmouseenter = () => {
      const by = step.hit ? ` by ${nameOf(step.hit.layer.rows[step.hit.buildingNumber])}` : "";
      $("timeline-hover").textContent = `At ${clockText(step.minutes)}: ${step.state}${by}`;
      showSunRay(step);
    };
    return slice;
  }));
  const marks = el("div", { id: "timeline-hours" },
    ...[0, 3, 6, 9, 12, 15, 18, 21, 24].map((h) => el("span", { style: `left:${(100 * h) / 24}%` }, String(h))));

  const shaders = new Map();                                       // row -> [first, last, steps]
  for (const step of sunTimeline) {
    if (step.state !== "shade") continue;
    const row = step.hit.layer.rows[step.hit.buildingNumber];
    const entry = shaders.get(row) || [step.minutes, step.minutes, 0];
    entry[1] = step.minutes;
    entry[2] += 1;
    shaders.set(row, entry);
  }
  shadeLink = null; shaderShown = null;                            // (cleared with the drawings above)

  $("sun-result").replaceChildren(
    el("div", { className: "small" }, day),
    el("div", { className: "small" }, `Sunrise ${sunrise}`),
    el("div", { className: "small" }, `Sunset ${sunset}`),
    el("div", { className: "small timeline-hint" }, "Hover over the timeline to follow the sun"),
    bar, marks,
    el("div", { id: "timeline-hover", className: "small" }, " "),     // "At 12:30: sun" while hovering
    // The day's totals, one per line: no "sun?" (counted as sun), and nothing that is 0 h (shown to 1 decimal).
    ...Object.entries(STATE_COLORS)
      .filter(([state]) => state !== "sun?" && total[state] >= 0.05).map(([state, color]) =>
      el("div", { className: "small" }, swatch(color), `${state} ${total[state].toFixed(1)} h`)),
    // The shading buildings: closed until its heading is clicked.
    shaders.size ? shadedByList(shaders) : "");

  // Like Show the view: the day's sun rays drawn from the spot (every 10 minutes while the sun is on this side
  // of the wall), orange where sun reaches the spot, blue-grey where a building blocks it, and the camera from
  // behind and above, looking out over them.
  const dayRays = sunTimeline.filter((step) => step.elevation > 0 && step.state !== "behind wall").map((step) => {
    const direction = rayDirection(step.azimuth, step.elevation);
    const end = step.hit ? step.hit.point.clone() : spot.point.clone().addScaledVector(direction, SUN_RAY_FT);
    return { end, distance: end.distanceTo(spot.point), color: STATE_COLORS[step.state] };
  });
  if (dayRays.length) spotOverlay.add(coloredLines(spot.point, dayRays));
  flyTo(spotView(spot, "fan", dayRays.length ? dayRays : null));
  render();
};

// ------------------------------------------------------------------ Notebook 8: labels, controls, saved places

// What's drawn on top of the city: the notebook's DISPLAY (Step 6.4), changed by the controls (Step 8).
const DISPLAY = { saved: true, streetNames: true, majorOnly: true, minStreetLengthFt: 300 };
const LABEL_SETTINGS = {
  streetAboveFt: 3,           // street names sit just above the street (the notebook's 15 ft looked like floating)
  streetMaxDistanceFt: 9000,  // web only: farther street names are hidden, or the overview is a wall of text
  savedAboveFt: 8,            // a saved spot's label 8 ft above its ball (as annotations.add_annotation_markers)
  savedAboveRoofFt: 15,       // a saved building's label 15 ft above its roof
  savedColor: "#e0218a",      // magenta, so saved balls don't look like the red spot marker
  markerRadiusFt: 5,
  clickNearFt: 15,            // a click this close to a saved spot's ball opens it (as annotations.nearest_annotation)
};

let streetLabels = [];        // [{ object, roadClass, lengthFt, behind }]

function makeLabel(text, className, position, style = "") {
  const element = el("div", { className: `label ${className}` }, text);
  if (style) element.style.cssText = style;
  const object = new CSS2DObject(element);
  object.position.copy(position);
  scene.add(object);
  return object;
}

// --- street names (Step 7)

function loadStreets(data) {
  const at = Object.fromEntries(data.columns.map((column, i) => [column, i]));
  streetLabels = data.rows.map((r) => {
    // The renderer moves the outer box every frame (it owns its CSS transform), so the turn goes on an inner box.
    const text = el("div", { className: "label street-label" }, r[at.name]);
    const object = new CSS2DObject(el("div", {}, text));
    object.position.set(r[at.x], r[at.y], r[at.ground_ft] + LABEL_SETTINGS.streetAboveFt);
    scene.add(object);
    const angle = at.angle_deg === undefined ? null : THREE.MathUtils.degToRad(r[at.angle_deg]);  // older exports: none
    return { roadClass: r[at.road_class], lengthFt: r[at.length_ft], behind: false, object, text, turn: 0,
             direction: angle === null ? null : new THREE.Vector3(Math.cos(angle), Math.sin(angle), 0) };
  });
}

// The few buildings with neither a name nor a parcel address (no parcel at all): "Building near Beacon St", from
// the nearest street name point. Searchable by it too.
function nameByNearestStreet(rows) {
  if (!streetLabels.length) return;
  for (const row of rows) {
    if (row.name || !row.box) continue;
    const x = (row.box[0] + row.box[3]) / 2, y = (row.box[1] + row.box[4]) / 2;
    let best = null, bestSq = Infinity;
    for (const label of streetLabels) {
      const p = label.object.position, d = (p.x - x) ** 2 + (p.y - y) ** 2;
      if (d < bestSq) { bestSq = d; best = label; }
    }
    if (!best) continue;
    row.name = `${row.struct_type || "Building"} near ${best.text.textContent}`;
    row.searchName = searchText(row);
  }
}

// Every frame: turn each shown street label to match its street as it looks on screen right now. Two points
// along the street are projected onto the screen and the label follows the line between them, flipped when
// needed so it never reads upside down.
const STREET_TURN_SPAN_FT = 20;   // how far either side of the label the street's direction is measured on screen
const streetEnds = [new THREE.Vector3(), new THREE.Vector3()];
function turnStreetLabels() {
  const halfWidth = window.innerWidth / 2, halfHeight = window.innerHeight / 2;
  for (const label of streetLabels) {
    if (!label.object.visible || !label.direction) continue;
    const [a, b] = streetEnds;
    a.copy(label.object.position).addScaledVector(label.direction, -STREET_TURN_SPAN_FT).project(camera);
    b.copy(label.object.position).addScaledVector(label.direction, STREET_TURN_SPAN_FT).project(camera);
    const dx = (b.x - a.x) * halfWidth, dy = -(b.y - a.y) * halfHeight;   // screen pixels, y pointing down
    if (Math.hypot(dx, dy) < 2) continue;                       // the street points at the camera: keep the last turn
    let degrees = Math.atan2(dy, dx) * 180 / Math.PI;
    if (degrees > 90) degrees -= 180;                           // keep the text upright: between -90 and 90
    if (degrees <= -90) degrees += 180;
    degrees = Math.round(degrees);
    if (degrees !== label.turn) {
      label.turn = degrees;
      label.text.style.transform = `rotate(${degrees}deg)`;
    }
  }
}

// The labels the controls ask for (like streets.choose_labels): road class and minimum length.
const streetWanted = (label) => DISPLAY.streetNames && label.lengthFt >= DISPLAY.minStreetLengthFt
  && (!DISPLAY.majorOnly || label.roadClass === "highway" || label.roadClass === "major");

// Every frame: show a street label if it's wanted, not behind a building (last check) and not too far.
function updateLabelVisibility() {
  const maxSq = LABEL_SETTINGS.streetMaxDistanceFt ** 2;
  for (const label of streetLabels) {
    label.object.visible = streetWanted(label) && !label.behind && label.object.position.distanceToSquared(camera.position) < maxSq;
  }
}

// Behind a building? The notebook's labels hide themselves (always_visible=False). Here: when the camera
// stops, one ray from the camera to each nearby wanted label; if it meets a building first, the label is hidden.
let hiddenCheckTimer = null;
let lastHiddenCheck = "";
const STREET_MIN_LOOK_DOWN_DEG = 10;   // street names hide when the camera is lower than this above the street
function scheduleHiddenCheck() {
  clearTimeout(hiddenCheckTimer);
  hiddenCheckTimer = setTimeout(checkHiddenLabels, 150);
}
function checkHiddenLabels() {
  const key = [camera.position.toArray(), controls.target.toArray(), Object.values(DISPLAY)].join("|");
  if (key === lastHiddenCheck || !world.area) return;              // nothing moved or changed since the last check
  lastHiddenCheck = key;
  const maxSq = LABEL_SETTINGS.streetMaxDistanceFt ** 2;
  const direction = new THREE.Vector3(), point = new THREE.Vector3();
  // Can the camera see this point of the street (nothing in between)?
  const visible = (target) => {
    const distance = target.distanceTo(camera.position);
    direction.subVectors(target, camera.position).divideScalar(distance);
    return firstHit(world, camera.position, direction, distance - 5) === null;
  };
  for (const label of streetLabels) {
    if (!streetWanted(label)) continue;
    const position = label.object.position;
    if (position.distanceToSquared(camera.position) >= maxSq) continue;
    // A name shows only where its street itself can be seen: the street surface (3 ft up, not the label 15 ft
    // up) at the label and 25 ft either way along the street, at least 2 of the 3. And not when the street is
    // seen almost edge-on (camera less than STREET_MIN_LOOK_DOWN_DEG above it), as in the side view.
    const ground = position.z - LABEL_SETTINGS.streetAboveFt + 3;
    const horizontal = Math.hypot(camera.position.x - position.x, camera.position.y - position.y);
    const lookDown = THREE.MathUtils.radToDeg(Math.atan2(camera.position.z - ground, horizontal));
    if (lookDown < STREET_MIN_LOOK_DOWN_DEG) { label.behind = true; continue; }
    // The street under the WHOLE name, not just its middle: 5 points along the street spanning the text's length
    // on screen (a long name over a narrow gap between buildings is hidden). The middle and 4 of the 5 must show.
    const halfFt = label.direction ? labelHalfLengthFt(label, ground) : 0;
    const offsets = label.direction ? [0, -halfFt, halfFt, -halfFt / 2, halfFt / 2] : [0];
    let seen = 0;
    for (const [i, offset] of offsets.entries()) {
      point.set(position.x, position.y, ground);
      if (label.direction) point.addScaledVector(label.direction, offset);
      if (visible(point)) seen += 1;
      else if (i === 0) break;                                     // the middle is hidden: no need to look further
    }
    label.behind = seen < Math.min(4, offsets.length);
  }
  hideRepeatedNames();
  render();
}

// Half the name's length on screen, in feet along its street (from how long 40 ft of the street looks there).
const STREET_LABEL_PX_PER_CHAR = 7;
function labelHalfLengthFt(label, ground) {
  const [a, b] = streetEnds;
  const p = label.object.position;
  a.set(p.x, p.y, ground).addScaledVector(label.direction, -20).project(camera);
  b.set(p.x, p.y, ground).addScaledVector(label.direction, 20).project(camera);
  const px = Math.hypot((b.x - a.x) * window.innerWidth / 2, (b.y - a.y) * window.innerHeight / 2);
  const halfPx = label.text.textContent.length * STREET_LABEL_PX_PER_CHAR / 2;
  return Math.min(halfPx * 40 / Math.max(px, 0.5), 400);
}

// The same street name twice close together on screen (two pieces of one street): only the longer piece's shows.
const SAME_NAME_APART_PX = 250;
function hideRepeatedNames() {
  const maxSq = LABEL_SETTINGS.streetMaxDistanceFt ** 2;
  const shown = streetLabels.filter((label) => streetWanted(label) && !label.behind
                                              && label.object.position.distanceToSquared(camera.position) < maxSq)
    .sort((a, b) => b.lengthFt - a.lengthFt);
  const kept = new Map();                                          // name -> [screen points]
  const p = new THREE.Vector3();
  for (const label of shown) {
    p.copy(label.object.position).project(camera);
    const x = p.x * window.innerWidth / 2, y = p.y * window.innerHeight / 2;
    const name = label.text.textContent;
    const others = kept.get(name) || [];
    if (others.some(([ox, oy]) => Math.hypot(ox - x, oy - y) < SAME_NAME_APART_PX)) { label.behind = true; continue; }
    others.push([x, y]);
    kept.set(name, others);
  }
}

// --- saved buildings and spots
//
// Kept in THIS browser only (localStorage): nothing is sent anywhere, other visitors and other devices don't
// see them, and clearing the browser's site data deletes them. A saved place:
//   { id, kind: "building" | "spot", key, label, created }        key = the building's Model_ID (savedKey)
//   a spot also has: point (the wall point, ft), bearing (the wall's outward direction), description

const SAVED_STORAGE_KEY = "boston3d.saved.v1";
let savedPlaces = [];
let savedItems = [];          // [{ place, row, point, label }]: what's drawn for each place
const savedGroup = new THREE.Group();
scene.add(savedGroup);

// Current buildings by their Model_ID (stable across exports); future ones by layer/tile/number.
const savedKey = (row) => (row.layer === "current" && row.id ? row.id : `${row.layer}/${row.tile}/${row.index}`);
const savedBuilding = (row) => savedPlaces.find((place) => place.kind === "building" && place.key === savedKey(row));
const nowText = () => new Date().toLocaleString([], { dateStyle: "medium", timeStyle: "short" });
const newId = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 7);

function readSaved() {
  try {
    const list = JSON.parse(localStorage.getItem(SAVED_STORAGE_KEY) || "[]");
    return Array.isArray(list) ? list : [];
  } catch { return []; }
}

function writeSaved() {
  try { localStorage.setItem(SAVED_STORAGE_KEY, JSON.stringify(savedPlaces)); return true; }
  catch { say("Could not save: this browser blocks storage for this page (a private window?)."); return false; }
}

// The Save buttons at the bottom of the building box.
function saveButtons(row) {
  const box = el("div", { className: "save-buttons" });
  const building = savedBuilding(row);
  if (building) box.append(el("span", { className: "small" }, `★ Building saved as "${building.label}"`));
  else {
    const button = el("button", {}, "☆ Save the building");
    button.onclick = () => saveBuilding(row, ...underButton(button));
    box.append(button);
  }
  if (spot && spot.row === row) {
    if (spot.saved) box.append(el("span", { className: "small" }, `★ Spot saved as "${spot.saved.label}"`));
    else {
      const button = el("button", {}, "☆ Save the spot");
      button.onclick = () => saveSpot(...underButton(button));
      box.append(button);
    }
  }
  return box;
}

// The save form, in the click menu's place at (x, y): the name to save it under and, below it, notes
// (optional: left empty, it's saved without a note). onSave(label, note) gets note = "" when left empty.
function askSave(x, y, what, suggestion, onSave) {
  const name = el("input", { type: "text", value: suggestion, placeholder: suggestion });
  const area = el("textarea", { rows: 3, placeholder: what === "spot"
    ? "Notes (optional), e.g. bedroom window, sun until 2 pm" : "Notes (optional), e.g. visited Sunday, nice lobby" });
  const save = el("button", { className: "primary" }, "Save");
  const cancel = el("button", {}, "Cancel");
  save.onclick = () => { hideMenu(); onSave(name.value.trim() || suggestion, area.value.trim()); };
  cancel.onclick = hideMenu;
  name.addEventListener("keydown", (event) => { if (event.key === "Enter") save.click(); });
  area.addEventListener("keydown", (event) => {
    if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) save.click();
  });
  menu.replaceChildren(
    el("div", { className: "menu-title" }, what === "spot" ? "Save the spot under this name" : "Save the building under this name"),
    name, area,
    el("div", { className: "row" }, save, cancel),
    el("div", { className: "small" }, "Notes can be left empty. Cmd/Ctrl+Enter saves."));
  placeMenu(x, y);
  name.focus();
  name.select();
}

// Where to open the save form for a button in the panels: just under it.
const underButton = (button) => { const r = button.getBoundingClientRect(); return [r.left, r.bottom]; };

function addSaved(place) {
  savedPlaces.push(place);
  if (!writeSaved()) { savedPlaces.pop(); return false; }
  savedChanged();
  say(`Saved: ${place.label}`);
  return true;
}

function saveBuilding(row, x, y) {
  askSave(x, y, "building", nameOf(row), (label, note) => {
    if (savedBuilding(row)) return;                                // saved meanwhile (another way)
    addSaved({ id: newId(), kind: "building", key: savedKey(row), label, created: nowText(), ...(note && { note }) });
  });
}

function spotPlace(label) {
  return { id: newId(), kind: "spot", key: savedKey(spot.row), label, created: nowText(),
           point: spot.surfacePoint.toArray().map((v) => Math.round(v * 100) / 100),
           bearing: Math.round(spot.bearing * 100) / 100, description: spot.description };
}

function saveSpot(x, y) {
  if (!spot) return;
  const asked = spot;                                              // the spot the form was opened for
  askSave(x, y, "spot", nameOf(spot.row), (label, note) => {
    if (spot !== asked || spot.saved) return;                      // the spot changed while the form was open
    const place = { ...spotPlace(label), ...(note && { note }) };
    spot.saved = place;
    if (!addSaved(place)) spot.saved = null;
    showSpotText();
  });
}

// The note of the spot (menu: "Add notes about the spot"). An unsaved spot is saved with it, under the
// building's name (rename it in the Saved list). An empty note removes the note, not the spot.
function saveNote(text) {
  if (!spot) return;
  if (!spot.saved) {
    if (!text) return;
    const place = { ...spotPlace(nameOf(spot.row)), note: text };
    spot.saved = place;
    if (!addSaved(place)) { spot.saved = null; return; }
  } else {
    if (text) spot.saved.note = text;
    else delete spot.saved.note;
    if (!writeSaved()) return;
    savedChanged();
    say(text ? "Note saved" : "Note removed");
  }
  showSpotText();
  showInfo(spot.row, savedLines(spot.saved));
}

// The note of a building (menu: "Add notes about the building"). An unsaved building is saved with it, under its
// name. An empty note removes the note, not the building.
function saveBuildingNote(row, text) {
  let place = savedBuilding(row);
  if (!place) {
    if (!text) return;
    place = { id: newId(), kind: "building", key: savedKey(row), label: nameOf(row), created: nowText(), note: text };
    if (!addSaved(place)) return;
  } else {
    if (text) place.note = text;
    else delete place.note;
    if (!writeSaved()) return;
    savedChanged();
    say(text ? "Note saved" : "Note removed");
  }
  showInfo(row, savedLines(place));
}

// The info box lines for a saved place. A saved spot's words ("Floor 5 of 7 (estimated), south-facing") are
// in the panel on the right, so they are not repeated here.
function savedLines(place) {
  return [`★ ${place.label}`, place.note && `Note: ${place.note}`, `Saved ${place.created}`].filter(Boolean);
}

function removeSaved(place) {
  if (!window.confirm(`Remove "${place.label}" from Saved?`)) return;
  savedPlaces = savedPlaces.filter((p) => p !== place);
  writeSaved();
  if (spot && spot.saved === place) { spot.saved = null; showSpotText(); }
  savedChanged();
}

function savedChanged() {
  drawSaved();
  if (shownInfo.row) showInfo(shownInfo.row, shownInfo.extra);     // its Save buttons change
  render();
}

// --- Export to CSV: every saved building and spot, with its note, the building's main details and a Google Maps
// link, as a file the browser downloads. Made here in the page: nothing is sent anywhere.
//
// Written as UTF-16 text with TABS between the columns (Excel's own "Unicode text"): a comma-separated file lands
// in one column in Excel wherever the computer's region uses ";" as the list separator, and Excel reads this one
// into columns in every region, with accents and symbols in notes intact. Numbers and Google Sheets read it too.
const CSV_COLUMNS = ["Saved name", "Type", "Building", "Address", "Floors", "Height (ft)", "Land use",
                     "Year built", "Spot", "Note", "Saved on", "Google Maps"];

function csvCell(value) {
  let text = value == null ? "" : String(value);
  if (/^[=+\-@\t\r]/.test(text)) text = `'${text}`;               // a spreadsheet would run it as a formula
  return /[",\t\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

// A Google Maps search for the building's street address ("899 Congress Street, Boston, MA"): the address from
// its names (as Copy address), else the property record's address (named buildings like "Boston University -
// School of Law" keep it there). Only a building with no address at all gets a pin on its latitude, longitude
// (lat_lon: export_web.py takes it from the catalog's Google Maps link).
function googleMapsUrl(row) {
  const street = streetAddress(row) || (row.address && streetAddress({ name: row.address }));
  if (street) return `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(`${street}, Boston, MA`)}`;
  return row.lat_lon ? `https://www.google.com/maps/search/?api=1&query=${row.lat_lon[0].toFixed(6)},${row.lat_lon[1].toFixed(6)}` : null;
}

// The link cell: the plain web address. (A HYPERLINK formula shows as text when Excel opens this file, since it
// reads the tab-separated text without running formulas.)
const linkCell = (url) => csvCell(url || "");

// UTF-16 little-endian with its byte-order mark (FF FE): JavaScript strings are UTF-16 already.
function utf16le(text) {
  const bytes = new Uint8Array(2 + text.length * 2);
  bytes[0] = 0xff; bytes[1] = 0xfe;
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    bytes[2 + i * 2] = code & 0xff;
    bytes[3 + i * 2] = code >> 8;
  }
  return bytes;
}

function savedCsv() {
  const lines = savedPlaces.map((place) => {
    const row = rowsBySavedKey.get(place.key);
    const floors = row && row.floor_count != null ? `${row.floor_source === "estimate" ? "~" : ""}${row.floor_count}` : "";
    return [
      place.label,
      place.kind,
      row ? nameOf(row) : "(not in the map's data any more)",
      row ? streetAddress(row) : "",
      floors,
      row && row.height_ft != null ? Math.round(row.height_ft) : "",
      row ? row.land_use : "",
      row ? row.year_built : "",
      place.kind === "spot" ? place.description : "",
      place.note,
      place.created,
    ].map(csvCell).concat(linkCell(row && googleMapsUrl(row))).join("\t");
  });
  return [CSV_COLUMNS.join("\t"), ...lines].join("\r\n") + "\r\n";   // Excel expects CRLF line ends
}

function exportSaved() {
  if (!savedPlaces.length) return;
  const url = URL.createObjectURL(new Blob([utf16le(savedCsv())], { type: "text/csv;charset=utf-16le" }));
  const day = new Date().toISOString().slice(0, 10);
  el("a", { href: url, download: `boston3d-saved-${day}.csv` }).click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  say(`Exported ${savedPlaces.length} saved place${savedPlaces.length === 1 ? "" : "s"}`);
}
$("saved-export").onclick = exportSaved;

// Where a saved spot is: its wall point and the wall's outward direction.
function savedSpotGeometry(place) {
  const normal = rayDirection(place.bearing, 0);
  return { normal, surfacePoint: new THREE.Vector3(...place.point) };
}

// Draw every saved place (a ball and a label for a spot, a label over the roof for a building) and list them.
function drawSaved() {
  for (const item of savedItems) scene.remove(item.label);
  for (const child of [...savedGroup.children]) { savedGroup.remove(child); child.geometry.dispose(); }
  savedItems = [];
  for (const place of savedPlaces) {
    const row = rowsBySavedKey.get(place.key);
    if (!row) { savedItems.push({ place, row: null }); continue; }  // its building isn't in this export
    if (!row.box) { savedItems.push({ place, row }); continue; }    // its tile's table is still loading: listed only
    let point;
    if (place.kind === "spot") {
      const { normal, surfacePoint } = savedSpotGeometry(place);
      point = surfacePoint.addScaledVector(normal, SPOT_OUT_FT);
      const marker = new THREE.Mesh(new THREE.SphereGeometry(LABEL_SETTINGS.markerRadiusFt, 16, 12),
                                    new THREE.MeshBasicMaterial({ color: LABEL_SETTINGS.savedColor }));
      marker.position.copy(point);
      savedGroup.add(marker);
    } else {
      const [xMin, yMin, , xMax, yMax, zMax] = row.box;
      point = new THREE.Vector3((xMin + xMax) / 2, (yMin + yMax) / 2, zMax);
    }
    const above = place.kind === "spot" ? LABEL_SETTINGS.savedAboveFt : LABEL_SETTINGS.savedAboveRoofFt;
    const label = makeLabel(`★ ${place.label}`, "saved-label", point.clone().add(new THREE.Vector3(0, 0, above)),
                            `border-left-color:${LABEL_SETTINGS.savedColor}`);
    label.visible = DISPLAY.saved;
    savedItems.push({ place, row, point, label });
  }

  $("saved-list").replaceChildren(...savedItems.map((item) => {
    const { place, row } = item;
    const what = place.kind === "spot" ? "spot" : "building";
    const note = place.note ? `\nNote: ${place.note}` : "";
    const go = el("button", { className: "go", title: row ? `${place.label}: ${nameOf(row)} (${what}, saved ${place.created})${note}`
                                                           : "This building isn't in the map's data any more" },
                  swatch(LABEL_SETTINGS.savedColor), `${place.label} `, el("span", { className: "small" }, `(${what})`));
    go.disabled = !row;
    go.onclick = () => openSaved(item, true);
    // ✎ = notes (adding or editing; renaming isn't offered any more), × = remove.
    const notes = el("button", { className: "tool", title: place.note ? `Edit notes: ${place.note}` : "Add notes" }, "✎");
    const remove = el("button", { className: "tool", title: "Remove from Saved" }, "×");
    remove.onclick = () => removeSaved(place);
    const li = el("li", {}, go, notes, remove);
    notes.onclick = () => editSavedNote(place, li);
    return li;
  }));
  $("saved-count").textContent = savedPlaces.length ? `(${savedPlaces.length})` : "";
  $("saved-export").disabled = savedPlaces.length === 0;
  $("saved-note").textContent = savedPlaces.length === 0
    ? "Click a building to save and add notes." : "";
}

// The ✎ button in the Saved list: a small note editor right under that saved building or spot.
// Saving it empty removes the note. Kept in this browser, like the saved places.
function editSavedNote(place, li) {
  const open = li.nextElementSibling;
  if (open && open.classList.contains("note-editor")) { open.remove(); return; }   // second click closes it
  const area = el("textarea", { rows: 3, placeholder: "e.g. ask about the corner unit, sun until 2 pm" });
  area.value = place.note || "";
  const save = el("button", { className: "primary" }, "Save note");
  const cancel = el("button", {}, "Cancel");
  const editor = el("li", { className: "note-editor" }, area, el("div", { className: "row" }, save, cancel));
  save.onclick = () => {
    const text = area.value.trim();
    if (text) place.note = text; else delete place.note;
    if (!writeSaved()) return;
    if (spot && spot.saved === place) showSpotText();                // the Spot panel shows the note too
    savedChanged();
    if (shownInfo.row && savedKey(shownInfo.row) === place.key) select(shownInfo.row, savedLines(place));
    say(text ? "Note saved" : "Note removed");
  };
  cancel.onclick = () => editor.remove();
  area.addEventListener("keydown", (event) => {
    if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) save.click();
    if (event.key === "Escape") editor.remove();
  });
  li.after(editor);
  area.focus();
}

// Open a saved place: a building is shown and highlighted; a spot also opens the spot tools exactly there.
// A spot needs its building's 3D tile (the spot sits on its wall): a tile not loaded is loaded first.
async function openSaved(item, fly) {
  const { place, row } = item;
  if (!row) return;
  if (!row.box) await rowDetails(row);
  if (!row.box) { say(`${place.label}: couldn't load its building. Try again in a moment.`); return; }
  if (place.kind === "spot" && !row.layerRef) {
    say(`${place.label}: loading its tile...`);
    if (fly) flyTo(buildingView(row));
    await loadTileSoon(tileStates.get(row.tile));
    if (!row.layerRef) { say(`${place.label}: couldn't load its tile. Try again in a moment.`); return; }
  }
  if (place.kind === "spot") {
    const { normal, surfacePoint } = savedSpotGeometry(place);
    setSpotFrom({ layer: row.layerRef, buildingNumber: row.index, row, saved: place, normal, surfacePoint });
    select(row, savedLines(place));
    if (fly) flyTo(spotView(spot, "wall"));
  } else {
    select(row, savedLines(place));
    if (fly) flyTo(buildingView(row));
  }
  say(place.label);
}

// A click this close to a saved spot's ball opens it.
function nearestSaved(point) {
  if (!DISPLAY.saved) return null;
  let best = null, bestDistance = LABEL_SETTINGS.clickNearFt;
  for (const item of savedItems) {
    if (item.place.kind !== "spot" || !item.point) continue;
    const distance = item.point.distanceTo(point);
    if (distance <= bestDistance) [best, bestDistance] = [item, distance];
  }
  return best;
}

// --- the controls (Step 8)

function controlsChanged() {
  DISPLAY.saved = $("saved-box").checked;
  DISPLAY.streetNames = $("streets-box").checked;
  DISPLAY.majorOnly = $("major-box").checked;
  DISPLAY.minStreetLengthFt = Number($("length-slider").value);
  $("length-value").textContent = `${DISPLAY.minStreetLengthFt.toLocaleString()} ft`;
  // The street options only matter while Street names is on.
  $("street-options").classList.toggle("off", !DISPLAY.streetNames);
  $("major-box").disabled = $("length-slider").disabled = !DISPLAY.streetNames;
  savedGroup.visible = DISPLAY.saved;
  for (const item of savedItems) if (item.label) item.label.visible = DISPLAY.saved;
  for (const label of streetLabels) label.behind = false;          // re-checked once the controls settle
  lastHiddenCheck = "";                                            // (even if the camera hasn't moved)
  scheduleHiddenCheck();
  render();
}
for (const id of ["saved-box", "streets-box", "major-box", "length-slider"]) {
  $(id).addEventListener("input", controlsChanged);
}
// The Building details checkbox: drawn windows, wall colors and roof photos (facade.js) on or off.
$("windows-box").addEventListener("input", () => { setFacadeOn($("windows-box").checked); render(); });

// ------------------------------------------------------------------ clicking

// Left click: pick the building (and the spot, on a wall). Right click: open the menu of the selected
// building and spot, wherever you click (it changes nothing); with nothing selected, it picks first.
// Middle click: toggleTilt. Drags are left to the controls.
const raycaster = new THREE.Raycaster();
let pointerDown = null;
renderer.domElement.addEventListener("pointerdown", (event) => {
  hideMenu();
  pointerDown = { x: event.clientX, y: event.clientY, button: event.button };
});
renderer.domElement.addEventListener("mousedown", (event) => {   // no browser auto-scroll on a middle press
  if (event.button === 1) event.preventDefault();
});
renderer.domElement.addEventListener("wheel", hideMenu, { passive: true });
renderer.domElement.addEventListener("pointerup", (event) => {
  if (!pointerDown || event.button !== pointerDown.button) return;
  const moved = Math.hypot(event.clientX - pointerDown.x, event.clientY - pointerDown.y);
  pointerDown = null;
  if (moved > 5) return;                                         // a drag (pan / rotate), not a click
  if (event.button === 1) { toggleTilt(); return; }
  if (event.button !== 0 && event.button !== 2) return;
  const withMenu = event.button === 2;
  if (withMenu && highlighted) {                                 // something is selected: just its menu, same spot
    showMenu(event.clientX, event.clientY, highlighted);
    return;
  }
  const pointer = new THREE.Vector2((event.clientX / window.innerWidth) * 2 - 1, -(event.clientY / window.innerHeight) * 2 + 1);
  raycaster.setFromCamera(pointer, camera);
  const hit = pick(world, raycaster.ray);
  if (!hit || hit.terrain) {                                     // the ground or the sky
    const square = noDataAt(raycaster, hit);
    if (square) showNoData(square); else select(null);
    return;
  }
  const near = nearestSaved(hit.point);                         // a saved ball: the click lands on the wall behind it
  if (near) { openSaved(near, false); if (withMenu) showMenu(event.clientX, event.clientY, near.row); return; }
  const row = hit.layer.rows[hit.buildingNumber];
  if (!isBuilding(row)) {                                        // a wall, dock or bridge: what it is, no spot
    if (spot) clearSpot();
    select(row);
    if (withMenu) showMenu(event.clientX, event.clientY, row);
    return;
  }
  const description = setSpot(hit, row);
  if (!description && spot && spot.row !== row) clearSpot();     // a roof: don't leave the spot on the last building
  // The spot's words ("Floor 5 of 7 (estimated), south-facing") and apartment are in the panel on the right only.
  select(row, description ? [] : ["That's a roof. Double-click to get to the nearest wall."]);
  if (withMenu) showMenu(event.clientX, event.clientY, row);
});

// A square around Boston without 3D data (setUpTiles), if the ray meets one before any loaded ground. Out: its
// manifest entry, or null.
let noDataCredit = "";
function noDataAt(ray, groundHit) {
  const [first] = ray.intersectObjects(noDataMeshes, false);
  if (!first) return null;
  if (groundHit && groundHit.point.distanceTo(ray.ray.origin) < first.distance) return null;
  return first.object.userData.noData;
}

function showNoData(square) {
  select(null);
  const info = $("info");
  const close = el("button", { className: "close" }, "×");
  close.onclick = () => select(null);
  info.replaceChildren(close, el("div", { className: "name" }, square.town || "No data"),
    el("div", { className: "small" }, "No 3D data is available here: the city's 3D model covers Boston only."),
    ...(noDataCredit ? [el("div", { className: "small data-note" }, noDataCredit)] : []));
  info.style.display = "block";
}

// Double left click on a roof: the spot goes on the building's wall nearest to the click, just under the roof.
// (On a wall, the two clicks already set the spot there.)
renderer.domElement.addEventListener("dblclick", (event) => {
  const pointer = new THREE.Vector2((event.clientX / window.innerWidth) * 2 - 1, -(event.clientY / window.innerHeight) * 2 + 1);
  raycaster.setFromCamera(pointer, camera);
  const hit = pick(world, raycaster.ray);
  if (!hit || hit.terrain) return;
  const row = hit.layer.rows[hit.buildingNumber];
  if (!isBuilding(row)) return;                                  // walls, docks, bridges get no spot
  if (spot && spot.row === row && spot.surfacePoint.distanceTo(hit.point) < 1) return;   // a wall: already set
  const description = nearestWallSpot(hit, row);
  if (!description) { say("Couldn't find a wall of this building near that point: click a wall instead."); return; }
  select(row);
  say(nameOf(row));                                                // just the building's address
});

// Rays from outside the building, every 5°, aimed level at the point just under the clicked roof spot. The
// first wall of THIS building they meet (closest to the click) gets the spot. A neighbour in the way skips a ray.
function nearestWallSpot(hit, row) {
  const [xMin, yMin, , xMax, yMax] = row.box;
  const reach = Math.hypot(xMax - xMin, yMax - yMin) + 50;
  const under = new THREE.Vector3(hit.point.x, hit.point.y, hit.point.z - 4);
  let best = null;
  for (let bearing = 0; bearing < 360; bearing += 5) {
    const out = rayDirection(bearing, 0);
    const wallHit = pick(world, new THREE.Ray(under.clone().addScaledVector(out, reach), out.clone().negate()));
    if (!wallHit || wallHit.terrain || wallHit.layer !== hit.layer || wallHit.buildingNumber !== hit.buildingNumber) continue;
    const normal = wallHit.normal.clone().normalize();
    if (normal.dot(out) < 0) normal.negate();                     // outward = toward where the ray came from
    if (Math.abs(normal.z) >= VERTICAL_LIMIT) continue;
    const distance = Math.hypot(wallHit.point.x - under.x, wallHit.point.y - under.y);
    if (!best || distance < best.distance) best = { distance, wallHit, normal };
  }
  if (!best) return null;
  best.normal.z = 0;
  best.normal.normalize();
  return setSpotFrom({ layer: hit.layer, buildingNumber: hit.buildingNumber, row,
                       surfacePoint: best.wallHit.point.clone(), normal: best.normal });
}
renderer.domElement.addEventListener("contextmenu", (event) => event.preventDefault());   // not the browser's menu

// --- the left-click menu

const menu = $("click-menu");
function hideMenu() { menu.style.display = "none"; }
document.addEventListener("keydown", (event) => { if (event.key === "Escape") hideMenu(); });
window.addEventListener("resize", hideMenu);

function placeMenu(x, y) {                                       // at the mouse, but inside the window
  menu.style.display = "block";
  const { width, height } = menu.getBoundingClientRect();
  menu.style.left = `${Math.max(8, Math.min(x + 4, window.innerWidth - width - 8))}px`;
  menu.style.top = `${Math.max(8, Math.min(y + 4, window.innerHeight - height - 8))}px`;
}

function showMenu(x, y, row) {
  const hasSpot = spot && spot.row === row;                       // false after a roof click
  const building = savedBuilding(row);
  const noSpot = "Click a wall (not a roof) to set a spot first";
  const item = (text, action, { enabled = true, title = "", keepOpen = false } = {}) => {
    const button = el("button", { title }, text);
    button.disabled = !enabled;
    button.onclick = () => { if (!keepOpen) hideMenu(); action(); };
    return button;
  };
  if (!isBuilding(row)) {                    // a wall, dock or bridge: no saving, notes or spot; just views and address
    menu.replaceChildren(el("div", { className: "menu-title" }, row.struct_type || "Structure"),
      item("View from top", () => { flyTo(topView(row)); say(nameOf(row)); }),
      item("View from side", () => { flyTo(sideView(row)); say(nameOf(row)); }),
      el("hr"),
      item("Copy address", () => copyAddress(row), { enabled: Boolean(streetAddress(row)) }));
    placeMenu(x, y);
    return;
  }
  menu.replaceChildren(
    el("div", { className: "menu-title" }, nameOf(row)),
    // Saved: the item shows ★ and removes it again (with a confirm).
    item(building ? `★ Remove the building from Saved` : "☆ Save the building",
         // Saving opens the name + notes form in the menu's place, so the menu isn't closed first.
         () => (building ? (hideMenu(), removeSaved(building)) : saveBuilding(row, x, y)),
         { title: building ? `Saved as "${building.label}"` : "", keepOpen: true }),
    item(hasSpot && spot.saved ? `★ Remove the spot from Saved` : "☆ Save the spot",
         () => (spot.saved ? (hideMenu(), removeSaved(spot.saved)) : saveSpot(x, y)),
         { enabled: hasSpot, title: hasSpot ? (spot.saved ? `Saved as "${spot.saved.label}"` : "") : noSpot, keepOpen: true }),
    item(building?.note ? "✎ Edit notes about the building" : "✎ Add notes about the building",
         () => editNote(x, y, "building", row), { keepOpen: true }),
    item(hasSpot && spot.saved?.note ? "✎ Edit notes about the spot" : "✎ Add notes about the spot",
         () => editNote(x, y, "spot", row), { enabled: hasSpot, title: hasSpot ? "" : noSpot, keepOpen: true }),
    el("hr"),
    item("View from top", () => { flyTo(topView(row)); say(nameOf(row)); }),
    item("View from front", () => {
      flyTo(frontView(row));
      say(nameOf(row));
    }),
    item("View from side", () => { flyTo(sideView(row)); say(nameOf(row)); }),
    el("hr"),
    item("Copy address", () => copyAddress(row)));
  placeMenu(x, y);
}

// The note editor, in the menu's place. what = "spot" (the clicked spot) or "building" (row).
function editNote(x, y, what, row) {
  if (what === "spot" && !spot) return;
  const place = what === "spot" ? spot.saved : savedBuilding(row);
  const area = el("textarea", { rows: 4, placeholder: what === "spot"
    ? "e.g. bedroom window, sun until 2 pm, ask about this unit" : "e.g. visited Sunday, nice lobby, ask about parking" });
  area.value = place?.note || "";
  const save = el("button", { className: "primary" }, "Save note");
  const cancel = el("button", {}, "Cancel");
  save.onclick = () => {
    hideMenu();
    if (what === "spot") saveNote(area.value.trim());
    else saveBuildingNote(row, area.value.trim());
  };
  cancel.onclick = hideMenu;
  area.addEventListener("keydown", (event) => {
    if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) save.click();
  });
  menu.replaceChildren(
    el("div", { className: "menu-title" }, what === "spot" ? "Notes about this spot" : `Notes about ${nameOf(row)}`), area,
    el("div", { className: "row" }, save, cancel),
    el("div", { className: "small" }, place ? "Empty = remove the note. Cmd/Ctrl+Enter saves."
                                            : `Saving a note also saves the ${what}. Cmd/Ctrl+Enter saves.`));
  placeMenu(x, y);
  area.focus();
}

// --- copy address

// First the city's address points (SAM) inside the building, when export_web.py found one ("725 Albany St").
// Else: the city's building names are mostly addresses in capitals ("82 90 DARTMOUTH ST"): pick the first name
// that starts with a number (a building's other names first, e.g. Ora's "899 Congress Street"). A building
// named otherwise ("BUMC - New Ambulatory Care Center") gets its parcel's address from the property records.
function streetAddress(row) {
  const names = [row.sam_address, ...(row.unitsData?.details?.also_known_as || []), row.catalogName, row.name, row.address];
  let text = names.find((name) => /^\s*\d/.test(name || ""));
  if (!text) return null;
  // "680 - 696" or "82 90" -> "680-696", "82-90"; a range written high to low is turned around: "6 4" -> "4-6".
  text = text.replace(/\s+/g, " ").trim().replace(/^(\d+)([A-Z]?)(?: ?- ?| )(\d+)([A-Z]?) /, (_, n1, s1, n2, s2) =>
    (Number(n1) > Number(n2) ? `${n2}${s2}-${n1}${s1}` : `${n1}${s1}-${n2}${s2}`) + " ");
  if (text === text.toUpperCase()) text = text.toLowerCase().replace(/\b[a-z]/g, (c) => c.toUpperCase());
  return text;
}

// "899 Congress Street, Apt 712, Boston, MA": the apartment only when the clicked spot is in a known one.
// No floor.
function addressText(row) {
  const street = streetAddress(row);
  if (!street) return null;
  const parts = [street];
  if (spot && spot.row === row && spot.unit) parts.push(`Apt ${spot.unit.unit}`);
  parts.push("Boston, MA");
  return parts.join(", ");
}

async function copyAddress(row) {
  const text = addressText(row);
  if (!text) { say(`The city data has no street address for "${nameOf(row)}".`); return; }
  try {
    await navigator.clipboard.writeText(text);
    say(`Copied: ${text}`);
  } catch {
    window.prompt("Copy the address:", text);                    // clipboard blocked (e.g. not localhost / https)
  }
}

// ------------------------------------------------------------------ drawing

let renderRequested = false;
function render() {
  if (renderRequested) return;
  renderRequested = true;
  requestAnimationFrame(frame);
}

function frame(now) {
  renderRequested = false;
  if (flight) {
    const t = Math.min((now - flight.start) / 800, 1);
    const eased = t < 0.5 ? 2 * t * t : 1 - (-2 * t + 2) ** 2 / 2;
    if (flight.orbit) {                                          // toggleTilt: along an arc around the target
      camera.position.copy(orbitPosition(flight, flight.fromTilt + (flight.toTilt - flight.fromTilt) * eased));
      controls.target.copy(flight.target);
    } else {
      camera.position.lerpVectors(flight.fromPosition, flight.toPosition, eased);
      controls.target.lerpVectors(flight.fromTarget, flight.toTarget, eased);
    }
    if (t === 1) flight = null;
  }
  const moving = controls.update();
  updateLabelVisibility();
  turnStreetLabels();
  for (const child of spotOverlay.children) child.userData.fitWidth?.();   // rays: the same width on screen
  renderer.render(scene, camera);
  labelRenderer.render(scene, camera);
  if (flight || moving) {
    render();
    // While the camera moves (a drag, then its glide, which lasts a few seconds), check the tiles now and then too:
    // otherwise the area it moves into only starts loading once it has stopped.
    if (now - lastMovingTileUpdate > STREAM.whileMovingMs) {
      lastMovingTileUpdate = now;
      updateTiles();
    }
  } else {                                                       // the camera stopped:
    scheduleHiddenCheck();                                       // which labels are behind buildings?
    scheduleTileUpdate();                                        // which tiles should be loaded now?
  }
}

controls.addEventListener("change", render);
window.addEventListener("resize", () => {
  camera.aspect = window.innerWidth / window.innerHeight;
  camera.updateProjectionMatrix();
  renderer.setSize(window.innerWidth, window.innerHeight);
  labelRenderer.setSize(window.innerWidth, window.innerHeight);
  render();
});

// ------------------------------------------------------------------ loading

// Roofs get the tile's aerial photo instead of the plain roof color. Not future buildings: the photo (2023)
// shows what stands there now, not them.

// One building layer of a tile (today's buildings, or the future ones). tableRows: the tile table's rows of this
// layer, by building number (mergeTable).
function addLayer(kind, tile, header, arrays, tableRows, photo = null) {
  const { mesh, colors, building } = makeBuildings(header, arrays);
  let rowCount = 0;
  for (let p = 0; p < building.length; p++) rowCount = Math.max(rowCount, building[p] + 1);
  const layer = { kind, tile: tile.name, mesh, colors, building, buildingColors: new Uint8Array(rowCount * 3), rows: [],
                  collision: buildCollision(header, arrays) };
  for (let i = 0; i < rowCount; i++) {
    // (A building missing from the table shouldn't happen: it would be drawn, nameless.)
    const row = tableRows[i] || { layer: kind, tile: tile.name, index: i };
    row.layerRef = layer;
    layer.rows.push(row);
  }
  const roofPhoto = kind === "current" ? photo : null;
  useFacade(mesh, building, layer.rows, buildingMaterial, roofPhoto);   // drawn wall colors and windows (facade.js)
  mesh.visible = kind === "current" || $("future-box").checked;
  world.layers.push(layer);
  recolor(layer);
  scene.add(mesh);
  return layer;
}

// Only the tiles near the camera are loaded, so the page works the same with 15 tiles or 100: each visitor
// downloads only the area they look at, and the graphics card holds only that. When the camera stops (frame),
// updateTiles works out which tiles are close enough to the point the camera looks at, downloads the missing ones
// nearest first, and unloads the farthest ones it doesn't need any more.
const STREAM = {
  radiusPerDistance: 1.2,  // tiles closer to the aimed-at point than 1.2 x the camera's distance to it are loaded,
  minRadiusFt: 5000,       // but at least those within 5,000 ft (one tile all round)
  maxRadiusFt: 10000,      // and at most within 10,000 ft (the overview would otherwise load the whole city)
  keepExtraFt: 5000,       // a loaded tile stays until it is this much farther than that (no reloading back and forth)
  maxLoaded: 30,           // and at most this many stay loaded, plus the ones the spot needs (pinnedTiles)
  maxLoadedInView: 45,     // ... except tiles on screen, which stay (a tilted view sees past the radius) up to this many
  downloadsAtOnce: 3,      // all at once would share the bandwidth and all finish late; a few lets the nearest come first
  whileMovingMs: 500,      // while the camera moves, the tiles are checked this often (ms)
};
let lastMovingTileUpdate = 0;

// Is any part of the tile on screen? (its square, from below the lowest ground to above the tallest roofs)
const viewFrustum = new THREE.Frustum();
const viewMatrix = new THREE.Matrix4();
const tileBox = new THREE.Box3();
function tileInView(tile) {
  camera.updateMatrixWorld();
  viewFrustum.setFromProjectionMatrix(viewMatrix.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse));
  const [left, right, bottom, top] = tile.bounds;
  tileBox.min.set(left, bottom, -100);
  tileBox.max.set(right, top, 1500);
  return viewFrustum.intersectsBox(tileBox);
}

const tileStates = new Map();    // tile name -> { name, entry (its manifest entry), bounds, status, layers, terrain, ... }
const tilesByCell = new Map();   // "i,j" (its place in the tile grid) -> the same
const pinnedTiles = new Set();   // kept loaded while the spot is set (tilesAroundSpotReady)
const failedTiles = [];          // tile names that couldn't load (after fetchBytes' retries): left empty
let tileQueue = [];              // tiles waiting to download, the most needed first
let downloading = 0;
let unitsData = null;            // building_units.json (export_web.py --with-units), or null

// The overview (export_web.py, section 10): a small flat picture of every tile, shown at once and hidden while the
// tile itself is loaded, so there are no empty gaps while tiles download; and the squares around Boston that the
// 3D model doesn't cover (Cambridge, Brookline, ...), with the town's name written on the photo.
const overviewGroup = new THREE.Group();
scene.add(overviewGroup);
const noDataMeshes = [];
function flatPicture(bounds, z, url) {
  const [left, right, bottom, top] = bounds;
  const geometry = new THREE.PlaneGeometry(right - left, top - bottom);
  geometry.translate((left + right) / 2, (bottom + top) / 2, z);
  const texture = new THREE.TextureLoader().load(url, () => render());
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.anisotropy = renderer.capabilities.getMaxAnisotropy();
  return new THREE.Mesh(geometry, new THREE.MeshBasicMaterial({ map: texture }));
}

function setUpTiles(manifest) {
  const size = manifest.tile_size || 5000;
  const [x0, , y0] = manifest.tiles[0].bounds;                     // bounds: left, right, bottom, top
  for (const entry of manifest.tiles) {
    const [left, , bottom] = entry.bounds;
    const tile = { name: entry.name, entry, bounds: entry.bounds, status: "idle", layers: [], terrain: null,
                   terrainCollision: null, table: null, waiting: [], picture: null };
    if (entry.thumb) {
      tile.picture = flatPicture(entry.bounds, entry.ground_ft ?? 0, `data/${entry.thumb}`);
      overviewGroup.add(tile.picture);
    }
    tileStates.set(entry.name, tile);
    tilesByCell.set(`${Math.round((left - x0) / size)},${Math.round((bottom - y0) / size)}`, tile);
  }
  for (const square of manifest.no_data || []) {
    const mesh = flatPicture(square.bounds, square.ground_ft ?? 0, `data/${square.image}`);
    mesh.userData.noData = square;
    noDataMeshes.push(mesh);
    overviewGroup.add(mesh);
  }
  noDataCredit = (manifest.credits || []).join(". ");
  // The rays' data area (rays.js, distanceToEdge): the tiles loaded now.
  world.area = { x0, y0, size, has: (i, j) => tilesByCell.get(`${i},${j}`)?.status === "loaded" };
}

// How far (ft) the point x, y is from a tile, seen from above (0 inside it).
function tileDistance(tile, x, y) {
  const [left, right, bottom, top] = tile.bounds;
  return Math.hypot(Math.max(left - x, 0, x - right), Math.max(bottom - y, 0, y - top));
}

// The tiles within radius ft of x, y, nearest first.
function tilesNear(x, y, radius) {
  return [...tileStates.values()].filter((tile) => tileDistance(tile, x, y) <= radius)
    .sort((a, b) => tileDistance(a, x, y) - tileDistance(b, x, y));
}

let tileUpdateTimer = null;
function scheduleTileUpdate() {
  clearTimeout(tileUpdateTimer);
  tileUpdateTimer = setTimeout(updateTiles, 200);
}

// How far (ft) around the point the camera looks at tiles are loaded: farther when zoomed out.
function loadRadius() {
  return THREE.MathUtils.clamp(STREAM.radiusPerDistance * camera.position.distanceTo(controls.target),
                               STREAM.minRadiusFt, STREAM.maxRadiusFt);
}

function updateTiles() {
  if (!tileStates.size) return;
  refreshColoredCount();
  const { x, y } = controls.target;
  const radius = loadRadius();
  const wanted = tilesNear(x, y, radius);
  // Tiles asked for directly (loadTileSoon: a saved spot, the spot's checks) first, then the wanted ones, nearest
  // first. A tile waiting in the queue that isn't wanted any more (the camera moved on) is dropped.
  const asked = tileQueue.filter((tile) => tile.waiting.length > 0);
  tileQueue = [...asked, ...wanted.filter((tile) => tile.status === "idle" && !asked.includes(tile))];
  pumpTiles();

  const loaded = [...tileStates.values()].filter((tile) => tile.status === "loaded");
  const unneeded = loaded.filter((tile) => !pinnedTiles.has(tile) && !wanted.includes(tile))
    .sort((a, b) => tileDistance(b, x, y) - tileDistance(a, x, y));    // farthest first
  let count = loaded.length;
  for (const tile of unneeded) {
    // A tile still on screen stays (so the far part of a tilted view doesn't vanish), unless far too many are loaded.
    if (tileInView(tile) && count <= STREAM.maxLoadedInView) continue;
    if (tileDistance(tile, x, y) > radius + STREAM.keepExtraFt || count > STREAM.maxLoaded) {
      unloadTile(tile);
      count -= 1;
    }
  }
}

function pumpTiles() {
  while (downloading < STREAM.downloadsAtOnce && tileQueue.length) {
    const tile = tileQueue.shift();
    if (tile.status !== "idle") continue;
    downloading += 1;
    loadTile(tile).finally(() => { downloading -= 1; pumpTiles(); });
  }
}

// Load this tile as soon as possible, whatever the camera shows. Out: a promise, done when it is loaded (or failed).
function loadTileSoon(tile) {
  if (!tile || tile.status === "loaded" || tile.status === "failed") return Promise.resolve();
  const done = new Promise((resolve) => tile.waiting.push(resolve));
  if (tile.status === "idle") {
    tileQueue = [tile, ...tileQueue.filter((other) => other !== tile)];
    pumpTiles();
  }
  return done;
}

async function loadTile(tile) {
  tile.status = "loading";
  try {
    const [table, current, future] = await Promise.all([
      tileTable(tile),
      readTileFile(`data/${tile.entry.file}`),
      tile.entry.future_file ? readTileFile(`data/${tile.entry.future_file}`) : null,
    ]);
    const { header, arrays } = current;
    tile.terrain = makeTerrain(header, arrays.terrain_heights, `data/${tile.entry.photo}`);
    await tile.terrain.userData.photoReady;
    tile.terrainCollision = buildTerrainCollision(tile.terrain.geometry);
    world.terrains.push(tile.terrainCollision);
    scene.add(tile.terrain);
    tile.layers.push(addLayer("current", tile, header, arrays, table.current, tile.terrain.userData.photo));
    if (future) tile.layers.push(addLayer("future", tile, future.header, future.arrays, table.future));
    tile.status = "loaded";
    if (tile.picture) tile.picture.visible = false;                // the real tile is there now
  } catch (error) {                                                // the other tiles still load; this one stays empty
    console.error(`Tile ${tile.name}:`, error);
    unloadTile(tile);                                              // whatever part of it was added
    tile.status = "failed";
    failedTiles.push(tile.name);
    say(`Couldn't load ${failedTiles.join(", ")}: that area is empty. Reload the page to try again.`);
  }
  for (const resolve of tile.waiting.splice(0)) resolve();
  refreshColoredCount();
  lastHiddenCheck = "";                                            // street names: new buildings may hide some
  render();
}

// Take a tile off the map and free its memory on the graphics card. Its building rows stay (Saved, Recent and
// search still know them); they are drawn again when the tile loads again.
function unloadTile(tile) {
  for (const layer of tile.layers) {
    scene.remove(layer.mesh);
    layer.mesh.geometry.dispose();
    disposeFacade(layer.mesh);
    layer.collision.geometry.dispose();
    for (const row of layer.rows) if (row.layerRef === layer) row.layerRef = null;
  }
  world.layers = world.layers.filter((layer) => !tile.layers.includes(layer));
  if (tile.terrain) {
    scene.remove(tile.terrain);
    tile.terrain.geometry.dispose();
    tile.terrain.material.map?.dispose();
    tile.terrain.material.dispose();
    world.terrains = world.terrains.filter((collision) => collision !== tile.terrainCollision);
  }
  tile.layers = [];
  tile.terrain = tile.terrainCollision = null;
  tile.status = "idle";
  if (tile.picture) tile.picture.visible = true;                   // its flat picture again, until it loads again
  if (matches.length) updateMatchMarkers();                       // and the dots of its highlighted buildings
  render();
}

// ---- the building rows: search.json first, each tile's table (tiles/<tile>.json) when it is needed

// search.json: every building of today, as a stub row (rowsBySavedKey).
function loadSearchIndex(data) {
  const at = Object.fromEntries(data.columns.map((column, i) => [column, i]));
  searchRows = data.rows.map((values) => {
    const id = values[at.id];
    const known = rowsBySavedKey.get(id);                          // its tile's table came first
    if (known) {
      if (at.flags !== undefined) {
        known.res_use = (values[at.flags] & 2) !== 0;
        known.is_part = (values[at.flags] & 4) !== 0;
        known.center = values[at.cx] == null ? null : [values[at.cx] * 10, values[at.cy] * 10];
      }
      return known;
    }
    const row = { stub: true, layer: "current", id, name: values[at.name], sam_address: values[at.sam_address],
                  tile: data.tiles[values[at.tile]], index: values[at.index], height_ft: values[at.height_ft] };
    if (at.flags !== undefined) {                                  // what Highlight and Min. floors need (city-wide)
      const flags = values[at.flags];
      row.struct_type = flags & 1 ? "Building" : "Structure";      // (the real type comes with the tile's table)
      row.floor_count = values[at.floors];
      row.land_use_code = values[at.use];
      row.res_use = (flags & 2) !== 0;
      row.is_part = (flags & 4) !== 0;
      row.center = values[at.cx] == null ? null : [values[at.cx] * 10, values[at.cy] * 10];
    }
    row.searchName = searchText(row);
    rowsBySavedKey.set(id, row);
    return row;
  });
}

// A tile's building table, read once. Out: (a promise of) { current: [rows], future: [rows] } by building number.
function tileTable(tile) {
  tile.table ||= readBuildingTable(`data/${tile.entry.table}`).then((rows) => mergeTable(tile, rows))
    .catch((error) => { tile.table = null; throw error; });         // (tried again next time)
  return tile.table;
}

// The whole rows of a building's tile, merged into the stub row (row.box etc. are there afterwards).
async function rowDetails(row) {
  const tile = tileStates.get(row.tile);
  if (!tile) return;
  try { await tileTable(tile); } catch (error) { console.error(error); }
}

// A tile table's rows become the building rows: a building search.json made a stub for keeps its object (filled in
// here), so everything pointing at it stays right. Then what the page adds to each row.
function mergeTable(tile, rows) {
  const table = { current: [], future: [] };
  const merged = [];
  for (const full of rows) {
    full.tile = tile.name;
    const key = savedKey(full);
    const known = rowsBySavedKey.get(key);
    let row = full;
    if (known && known.tile === tile.name) {                       // (the same Model_ID in two tiles stays two rows)
      delete known.stub;
      row = Object.assign(known, full);
    } else if (!known) {
      rowsBySavedKey.set(key, row);
    }
    prepareRow(row);
    table[row.layer][row.index] = row;
    merged.push(row);
  }
  if (streetLabels.length) nameByNearestStreet(merged);
  linkParts(merged);
  return table;
}

function prepareRow(row) {
  if (!row.name && row.address) row.name = row.address;            // unnamed in the catalog: its parcel's address
  // Walls, docks and bridges have no floors: not the count estimated from their height, nor their parcel's.
  if (row.struct_type && !isBuilding(row)) row.floor_count = row.floor_source = row.floors = null;
  row.searchName = searchText(row);
  if (row.layer === "current" && unitsData?.buildings?.[row.id]) attachBuildingUnits(unitsData, new Map([[row.id, row]]), clean);
}

// Parts of one building (building_groups.csv, via part_of): each part points to its main model and the main model
// lists its parts, so a click on any part selects, colors and describes the whole building. (export_web.py already
// gave the parts their main model's wall material.) A part and its main model can be in different tiles: the link
// is made when both are loaded.
const partsWaiting = new Map();  // main model's id -> parts whose main model's table isn't loaded yet
function linkParts(rows) {
  const link = (part, main) => {
    if (part.main === main) return;
    part.main = main;
    (main.parts ||= []).push(part);
  };
  for (const row of rows) {
    if (row.layer !== "current") continue;
    // (A wall is never part of a building: it stays a wall, grey and without saving.)
    if (row.part_of && row.part_of !== row.id && isBuilding(row)) {
      const main = rowsBySavedKey.get(row.part_of);
      if (main && !main.stub) link(row, main);
      else partsWaiting.set(row.part_of, [...(partsWaiting.get(row.part_of) || []), row]);
    }
    for (const part of partsWaiting.get(row.id) || []) link(part, row);
    partsWaiting.delete(row.id);
  }
}

// building_units.json: on the rows known now, and (prepareRow) on those whose table loads later.
function attachUnits(data) {
  unitsData = data;
  const rows = new Map(Object.keys(data.buildings || {}).map((id) => [id, rowsBySavedKey.get(id)]).filter(([, row]) => row));
  attachBuildingUnits(data, rows, clean);
}

// building_sites.json (export_web.py, data/building_sites.csv): the buildings' own websites, by Model_ID ->
// [url, availability page or null, "rental" / "condo" / "mixed" or null, the building's own name or null]. Kept on
// the row as row.site.
function attachSites(data) {
  for (const [id, [url, availability, kind, name]] of Object.entries(data || {})) {
    const row = rowsBySavedKey.get(id);
    if (row) row.site = { url, availability, kind, name };
  }
}

// The click box's line for the building's own website: "Building website (Ora Seaport, rentals)   Availability".
// The name is given only when the model is called something else ("Parcel K").
function siteLinkElements(row) {
  if (!row.site) return [];
  const link = (href, text) => el("a", { href, target: "_blank", rel: "noopener" }, text);
  const kind = { rental: "rentals", condo: "condos", mixed: "rentals and condos" }[row.site.kind];
  const name = row.site.name && row.site.name !== nameOf(row) ? row.site.name : null;
  const about = [name, kind].filter(Boolean).join(", ");
  return [el("div", { className: "small site-links" }, link(row.site.url, "Building website"), about ? ` (${about})` : "",
    ...(row.site.availability ? ["   ", link(row.site.availability, "Availability")] : []))];
}

// The tile of a saved key: a Model_ID's from search.json, a future building's from its key ("future/<tile>/3").
const tileOfKey = (key) => (key.includes("/") ? key.split("/")[1] : rowsBySavedKey.get(key)?.tile);

async function main() {
  setView(STYLE.startView);
  render();
  const manifest = await (await fetch("data/manifest.json")).json();
  if (!manifest.search) throw new Error("these data files are from an older export_web.py: run it again");
  setUpTiles(manifest);
  $("floors-slider").max = Math.max(1, manifest.max_floor_count || 0);   // up to the tallest building
  updateLegend();

  // The tiles around the start view start downloading at once; search.json, street names and units alongside.
  updateTiles();
  const firstTiles = [...tileQueue, ...[...tileStates.values()].filter((tile) => tile.status === "loading")];
  const json = (name) => fetchBytes(`data/${name}`).then((bytes) => JSON.parse(new TextDecoder().decode(bytes)));
  const searchReady = json(manifest.search);
  const streetsReady = manifest.streets ? json(manifest.streets) : null;
  const unitsReady = manifest.building_units ? json(manifest.building_units) : null;   // export_web.py --with-units
  const sitesReady = manifest.building_sites ? json(manifest.building_sites).catch(() => null) : null;

  loadSearchIndex(await searchReady);
  if (sitesReady) attachSites(await sitesReady);
  if (filterActive()) updateMatches(true);
  if (unitsReady) attachUnits(await unitsReady);
  // The places saved in this browser (read before anything can be saved) and the recent buildings: their tiles'
  // tables first, for their names, boxes and details.
  savedPlaces = readSaved();
  recentKeys = readRecent();
  const tables = new Set([...savedPlaces.map((place) => place.key), ...recentKeys].map(tileOfKey).filter(Boolean));
  await Promise.all([...tables].map((name) => tileStates.has(name) && tileTable(tileStates.get(name)).catch(() => null)));
  drawSaved();
  drawRecent();

  if (streetsReady) {                                              // Notebook 8's street names
    loadStreets(await streetsReady);
    nameByNearestStreet(rowsBySavedKey.values());
    drawRecent();
    drawSaved();
  }
  controlsChanged();

  await Promise.all(firstTiles.map((tile) => loadTileSoon(tile)));
  if (firstTiles.length && firstTiles.every((tile) => tile.status === "failed")) throw new Error("no tile could be loaded");
  firstTilesLoaded = true;
}
let firstTilesLoaded = false;    // (for the tests: the tiles around the start view are in)

// --- the ? button: the help box
const helpBox = $("help"), helpButton = $("help-button");
function showHelp(open) {
  helpBox.style.display = open ? "block" : "none";
  helpButton.setAttribute("aria-expanded", String(open));
}
helpButton.onclick = () => showHelp(helpBox.style.display !== "block");
$("help-close").onclick = () => showHelp(false);
document.addEventListener("keydown", (event) => { if (event.key === "Escape") showHelp(false); });

// --- for the bug tests (web/tests): only with ?test in the address, a few read-only looks into the page.
if (new URLSearchParams(location.search).has("test")) {
  const rowById = (id) => loadedCurrentRows().find((row) => row.id === id) || null;
  // The stored bytes are linear (rgb255): give back the page's own "#rrggbb" that was turned into them.
  const hex = (layer, i) => {
    const bytes = layer.buildingColors.subarray(i * 3, i * 3 + 3);
    for (const [name, value] of colorCache) if (value.every((v, k) => v === bytes[k])) return name;
    return `rgb(${[...bytes].join(",")})`;
  };
  window.cityTest = {
    ready: () => firstTilesLoaded && loadedCurrentRows().length > 0,
    style: STYLE,
    // Every tile and whether it is loaded now ("idle", "loading", "loaded", "failed"), and its buildings' names.
    tiles: () => [...tileStates.values()].map((tile) => ({ name: tile.name, status: tile.status })),
    // Where on screen (pixels) the middle of a no-data square of this town is, or null if none is in view.
    noDataScreenPoint: (town) => {
      for (const mesh of noDataMeshes) {
        if (mesh.userData.noData.town !== town) continue;
        const [left, right, bottom, top] = mesh.userData.noData.bounds;
        const p = new THREE.Vector3((left + right) / 2, (bottom + top) / 2, mesh.userData.noData.ground_ft).project(camera);
        if (Math.abs(p.x) < 0.95 && Math.abs(p.y) < 0.95 && p.z < 1) {
          return { x: (p.x + 1) / 2 * window.innerWidth, y: (1 - p.y) / 2 * window.innerHeight };
        }
      }
      return null;
    },
    // Where the camera aims, and the tiles updateTiles wants loaded from there (nearest first).
    view: () => {
      const radius = loadRadius();
      return { target: [controls.target.x, controls.target.y], distance: camera.position.distanceTo(controls.target),
               radius, wanted: tilesNear(controls.target.x, controls.target.y, radius).map((tile) => tile.name),
               downloading, queue: tileQueue.map((tile) => tile.name) };
    },
    // How many dots mark matches whose tile isn't loaded, and how many buildings the list counts.
    matchMarkers: () => ({ dots: matchMarkers.geometry.getAttribute("position")?.count ?? 0, matches: matches.length }),
    namesIn: (tileName) => searchRows.filter((row) => row.tile === tileName && row.name).map((row) => row.name),
    // Open a building's info box (as a click does) and give back what Copy address would copy. Any tile: its
    // table is read first if needed (a promise, which page.evaluate waits for).
    selectByName: async (name) => {
      let named = searchRows.filter((r) => clean(r.name || "") === clean(name));
      await Promise.all(named.map(rowDetails));
      named = searchRows.filter((r) => clean(r.name || "") === clean(name));
      const row = named.find(isBuilding) || named[0];                 // walls carry their parcel's address as a name
      if (!row) throw new Error(`no building named ${name}`);
      select(row);
      return addressText(row);
    },
    selectById: (id) => { select(rowById(id)); },
    listedId: (index) => matchesListed[index]?.id ?? null,        // the id of the list's line number index
    // The color the page gave each building (what goes to the graphics card), as "#rrggbb".
    colors: () => {
      const out = [];
      for (const layer of world.layers) {
        if (layer.kind !== "current") continue;
        // A part of a building (building_groups.csv) is colored by its main model: report the main model's values.
        layer.rows.forEach((row, i) => {
          const b = row.main || row;
          out.push({ id: row.id, name: row.name, land_use_code: b.land_use_code, land_use: b.land_use,
            struct_type: row.struct_type, floor_count: b.floor_count, residential: isResidential(b), part: Boolean(row.main),
            color: hex(layer, i) });
        });
      }
      return out;
    },
    // Look at one building from several directions; for each, draw it and return the screen colors of the pixels
    // where a click would land on that building (rays.js pick). The building should look the same in all of them.
    // Its tile is loaded first if it isn't (only the tiles near the camera are).
    sampleBuilding: async (id, angles = [0, 25, 50, 75, 100, 135, 180, 225, 270, 315], step = 6) => {
      const known = rowsBySavedKey.get(id);
      if (known) await loadTileSoon(tileStates.get(known.tile));
      const row = rowById(id);
      if (!row) throw new Error(`no building ${id}`);
      const gl = renderer.getContext();
      const width = gl.drawingBufferWidth, height = gl.drawingBufferHeight;
      const pixel = new Uint8Array(4);
      const views = [];
      for (const angle of angles) {
        flight = null;
        setView(buildingView(row, angle, 35));
        camera.updateMatrixWorld();
        renderer.render(scene, camera);                            // read back in the same task: still in the buffer
        const samples = [];
        for (let y = 0; y < height; y += step) {
          for (let x = 0; x < width; x += step) {
            const pointer = new THREE.Vector2((x + 0.5) / width * 2 - 1, (y + 0.5) / height * 2 - 1);
            raycaster.setFromCamera(pointer, camera);
            const hit = pick(world, raycaster.ray);
            if (!hit || hit.terrain || hit.layer.rows[hit.buildingNumber] !== row) continue;
            gl.readPixels(x, y, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, pixel);
            samples.push([pixel[0], pixel[1], pixel[2]]);
          }
        }
        views.push({ angle, samples });
      }
      render();
      return views;
    },
  };
}

main().catch((error) => {
  say(`Could not load the map: ${error.message}`);
  console.error(error);
});
