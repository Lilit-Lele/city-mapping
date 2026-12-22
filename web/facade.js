// Drawn walls and windows: every building gets a wall color from its material (the city's assessment, see
// export_web.py facade_material) and rows of windows, one row per floor of its floor plan (floors.js).
//
// The windows are NOT the real windows: the city data has no window positions. Rows follow the estimated floors
// (the same numbers as floors.js, so the drawn 5th row is "floor 5"); columns are a rule: one window every
// FACADE.spacingFt along each wall. Everything is drawn in the building material's shader, per pixel, from the
// pixel's position in feet: no extra geometry, and the click / view / sun rays (rays.js) don't see any of it.
import * as THREE from "three";
import { landUseCategory } from "./landuse.js";

// The knobs. Sizes in feet; colors as on the page (sRGB hex), muted to suit the light map.
export const FACADE = {
  spacingFt: 10,           // one window column every 10 ft along a wall
  windowFt: 4.5,           // window width
  sillFt: 3,               // window bottom, above the floor
  windowShare: 0.55,       // window height, as a share of the floor height
  topGapFt: 4.5,           // the top floor's windows stop at least this far below the roof
  maxSlope: 0.15,          // surfaces tilted more than ~9 degrees from vertical get no windows (spires, steep roofs)
  shopSillFt: 1,           // shop fronts (ground floor of buildings with shops): bottom above the floor ...
  shopTopGapFt: 2.5,       // ... and wall left above them
  shopFrameFt: 1.2,        // wall between two shop windows
  glassLineFt: 0.7,        // glass buildings: the band at every floor ...
  mullionEveryFt: 5,       // ... and a thin vertical line this often
  fadeFrom: 0.12,          // windows fade out when a 10 ft column gets smaller than about 1 / fadeFrom pixels ...
  fadeTo: 0.3,             // ... and are gone at 1 / fadeTo pixels (no flicker far away)
  // unknown (no exterior finish in the city's records): no tint, the plain building color, windows only.
  tints: { brick: "#c9a08f", siding: "#eceae4", wood: "#e3d3b8", glass: "#a9cdea", concrete: "#b4bac1", unknown: "#fbfaf6" },
  windowColor: "#5d6670",
  shopColor: "#6f7d88",
  glassLineColor: "#7f9fbd",   // the floor and mullion lines on glass: a darker blue than the glass
  coloredDepthPull: 0.999,     // colored buildings drawn 0.1% nearer (depth only), so they win over a duplicate
};

const MATERIAL_CODES = { brick: 1, siding: 2, wood: 3, glass: 4, concrete: 5, unknown: 6 };   // 0 = none: no windows
const UNKNOWN = MATERIAL_CODES.unknown;
// A building's material code. "concrete" without a recorded exterior finish was only export_web.py's guess for
// "unknown" (older buildings.json files): it gets the unknown look, so grey means real concrete.
function materialCode(row) {
  if (row.material === "concrete" && !row.ext_finish) return UNKNOWN;
  return MATERIAL_CODES[row.material] || 0;
}
const GLASS = MATERIAL_CODES.glass;
const PER_ROW = 1024;             // buildings per row of the data texture (2 texels each)

// One set of uniforms shared by every tile's material: the Windows checkbox and the colors change them all at once.
const linear = (hex) => new THREE.Color(hex);
const shared = {
  facadeOn: { value: 1 },
  facadeTintOn: { value: 1 },
  facadeDefault: { value: linear("#fbfaf6") },
  facadeStructure: { value: linear("#cfcac0") },
  facadeTints: { value: [linear("#000000"), ...Object.keys(MATERIAL_CODES).map((name) => linear(FACADE.tints[name]))] },
  facadeWindow: { value: linear(FACADE.windowColor) },
  facadeShop: { value: linear(FACADE.shopColor) },
  facadeLine: { value: linear(FACADE.glassLineColor) },
  facadeSizes: { value: new THREE.Vector4(FACADE.spacingFt, FACADE.windowFt, FACADE.sillFt, FACADE.windowShare) },
  facadeShopSizes: { value: new THREE.Vector4(FACADE.shopSillFt, FACADE.shopTopGapFt, FACADE.shopFrameFt, 0) },
  facadeGlassSizes: { value: new THREE.Vector4(FACADE.glassLineFt, FACADE.mullionEveryFt, FACADE.fadeFrom, FACADE.fadeTo) },
};

// The Windows checkbox: windows and wall colors on or off.
export function setFacadeOn(on) { shared.facadeOn.value = on ? 1 : 0; }
// Wall colors only on buildings that have the page's plain building color (so a "Color" choice stays readable).
export function setFacadeTint(on) { shared.facadeTintOn.value = on ? 1 : 0; }
// The plain building color (STYLE.buildingColor): only buildings drawn in it get their material's color.
export function setFacadeDefaultColor(hex) { shared.facadeDefault.value = linear(hex); }
// The plain color of walls, docks and bridges (STYLE.structureColor): plain too, so never pulled forward (below).
export function setFacadeStructureColor(hex) { shared.facadeStructure.value = linear(hex); }

// Shop fronts on the ground floor: the city counts commercial units there, or the land use is commercial / mixed.
const hasShops = (row) => (row.com_units || 0) > 0 || ["Commercial", "Mixed use"].includes(landUseCategory(row.land_use));

// Give one tile's building mesh the drawn walls and windows. rows[i] = building number i of the tile.
// roofPhoto (optional): { texture, bounds: [left, right, bottom, top] }, the tile's aerial photo, laid on its roofs.
export function useFacade(mesh, building, rows, baseMaterial, roofPhoto = null) {
  mesh.geometry.setAttribute("facadeBuilding", new THREE.BufferAttribute(building, 1));   // building number per point
  mesh.geometry.setAttribute("facadeTop", new THREE.BufferAttribute(wallTops(mesh, building), 1));
  fitFloorsToWalls(mesh, building, rows);                          // before the floor plans go to the shader
  mesh.material = facadeMaterial(baseMaterial, rows, roofPhoto);
}

// A tile taken off the map (app.js, unloadTile): free its material and building texture on the graphics card.
// (The roof photo belongs to the terrain, which frees it.)
export function disposeFacade(mesh) {
  mesh.material.userData.facadeData?.dispose();
  mesh.material.dispose();
}

// Tiles without a roof photo still need a texture in its place (one shader program for all tiles).
const NO_PHOTO = new THREE.DataTexture(new Uint8Array([255, 255, 255, 255]), 1, 1);
NO_PHOTO.needsUpdate = true;

// Per point: the height (ft) of the wall's top right above it = the highest point of the same building at the
// same x, y (a wall's top corners sit straight above its bottom ones). The shader interpolates it across each
// wall, so a lower wing or a rear section knows ITS roof line, not the whole building's: windows that would
// run into it are left out. The positions are 2-byte grid values, so equal x, y are exactly equal numbers.
function wallTops(mesh, building) {
  const q = mesh.geometry.attributes.position.array;              // x, y, z per point, 0..65535
  const highest = new Map();                                       // (x, y, building) -> highest z (grid units)
  const key = (p) => (q[p * 3] * 65536 + q[p * 3 + 1]) * 65536 + (building[p] % 65536);
  const count = q.length / 3;
  for (let p = 0; p < count; p++) {
    const k = key(p);
    const z = q[p * 3 + 2];
    if (!(highest.get(k) >= z)) highest.set(k, z);
  }
  const tops = new Float32Array(count);
  const low = mesh.position.z, range = mesh.scale.z;
  for (let p = 0; p < count; p++) tops[p] = low + (highest.get(key(p)) / 65535) * range;
  return tops;
}

// The floor plans split a building's FULL height (to the top of its roof, chimneys and all) into its floors.
// On a building with a tall roof (a Back Bay mansard, a gable) that makes every floor far too tall, and the top
// floors land on the roof, where no windows are drawn: 58 Beacon St, 4 floors in 79 ft, showed 2 rows.
// Here each building's floors are fitted under its main walls' roof line instead: the height that most of its
// vertical wall area reaches (area-weighted median of the wall triangles' tops). Only ever made shorter, never
// taller, and not below 9 ft a floor. This changes the row's plan itself, so floors.js (the spot's "floor 3 of 4")
// and the drawn rows always agree.
const MIN_FLOOR_FT = 9;
function fitFloorsToWalls(mesh, building, rows) {
  const q = mesh.geometry.attributes.position.array, index = mesh.geometry.index.array;
  const [lx, ly, lz] = mesh.position.toArray(), [sx, sy, sz] = mesh.scale.toArray();
  const at = (p) => [lx + (q[p * 3] / 65535) * sx, ly + (q[p * 3 + 1] / 65535) * sy, lz + (q[p * 3 + 2] / 65535) * sz];
  const walls = new Map();                                         // building number -> [[top, area], ...]
  for (let t = 0; t < index.length; t += 3) {
    const [a, b, c] = [at(index[t]), at(index[t + 1]), at(index[t + 2])];
    const u = [b[0] - a[0], b[1] - a[1], b[2] - a[2]], v = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
    const n = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
    const length = Math.hypot(...n);
    if (length < 1e-6 || Math.abs(n[2] / length) > 0.15) continue;   // roofs and slopes: not walls
    const number = building[index[t]];
    if (!walls.has(number)) walls.set(number, []);
    walls.get(number).push([Math.max(a[2], b[2], c[2]), length / 2]);
  }
  for (const [number, list] of walls) {
    const row = rows[number];
    if (!row || row.floor_count == null || row.floor_count < 1) continue;
    list.sort((x, y) => x[0] - y[0]);
    const total = list.reduce((sum, [, area]) => sum + area, 0);
    let seen = 0, eave = list[list.length - 1][0];
    for (const [top, area] of list) { seen += area; if (seen >= total / 2) { eave = top; break; } }
    const planTop = row.floor_ground + row.floor_first + (row.floor_count - 1) * row.floor_typical;
    const available = eave - row.floor_ground;
    if (planTop - eave < 0.5 * row.floor_typical) continue;        // already fits (within half a floor)
    if (available / row.floor_count < MIN_FLOOR_FT) continue;      // would make floors implausibly short
    const scale = available / (planTop - row.floor_ground);        // keep floor 1's share taller if it was
    row.floor_first *= scale;
    row.floor_typical *= scale;
  }
}

// Per building, 2 texels: (floor_ground, floor_first, floor_typical, floor_count) and
// (material, shops, x and y of the building's box corner: the origin for "feet along the wall").
function buildingTexture(rows) {
  const height = Math.max(1, Math.ceil(rows.length / PER_ROW));
  const data = new Float32Array(PER_ROW * 2 * height * 4);
  rows.forEach((row, i) => {
    if (!row) return;
    const at = (Math.floor(i / PER_ROW) * PER_ROW * 2 + (i % PER_ROW) * 2) * 4;
    if (row.floor_count != null) data.set([row.floor_ground, row.floor_first, row.floor_typical, row.floor_count], at);
    data[at + 4] = materialCode(row);
    // Flags: 1 = shop fronts on the ground floor (+ 2 would mean no windows at all: not used now).
    data[at + 5] = hasShops(row) ? 1 : 0;
    if (row.box) { data[at + 6] = row.box[0]; data[at + 7] = row.box[1]; }
  });
  const texture = new THREE.DataTexture(data, PER_ROW * 2, height, THREE.RGBAFormat, THREE.FloatType);
  texture.minFilter = texture.magFilter = THREE.NearestFilter;
  texture.needsUpdate = true;
  return texture;
}

function facadeMaterial(baseMaterial, rows, roofPhoto) {
  const material = baseMaterial.clone();
  const facadeData = { value: buildingTexture(rows) };
  material.userData.facadeData = facadeData.value;              // freed with the material (disposeFacade)
  const [left, right, bottom, top] = roofPhoto ? roofPhoto.bounds : [0, 1, 0, 1];
  const roof = {
    facadeRoofPhoto: { value: roofPhoto ? roofPhoto.texture : NO_PHOTO },
    facadeRoofOn: { value: roofPhoto ? 1 : 0 },
    facadeRoofBounds: { value: new THREE.Vector4(left, right, bottom, top) },
  };
  material.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, shared, { facadeData }, roof);
    shader.vertexShader = shader.vertexShader
      .replace("#include <common>", `#include <common>
attribute float facadeBuilding;
attribute float facadeTop;
varying vec3 vFacadeWorld;
varying vec3 vFacadeRel;
varying float vFacadeBuilding;
varying float vFacadeTop;
uniform vec3 facadeDefault, facadeStructure;`)
      .replace("#include <project_vertex>", `#include <project_vertex>
// Colored buildings (highlighted, a "Color" choice, Min. floors) are moved a hair toward the camera, in depth
// only: some buildings in the city's model lie inside another one's copy of the same walls and roof (20 Rev
// Richard A Burke is repeated, ~0.1 ft off, inside 271 E Eighth St), and the two surfaces fought, flickering
// orange / white as the camera moved (BUG-002). Scaling the view-space point keeps it on the same pixel.
#ifdef USE_COLOR
if (any(greaterThan(abs(vColor - facadeDefault), vec3(0.02))) &&
    any(greaterThan(abs(vColor - facadeStructure), vec3(0.02)))) {
  mvPosition.xyz *= ${FACADE.coloredDepthPull.toFixed(4)};
  gl_Position = projectionMatrix * mvPosition;
}
#endif
vFacadeWorld = (modelMatrix * vec4(transformed, 1.0)).xyz;
vFacadeRel = vFacadeWorld - cameraPosition;   // small numbers near the camera: precise screen derivatives
vFacadeBuilding = facadeBuilding;
vFacadeTop = facadeTop;`);
    shader.fragmentShader = shader.fragmentShader
      .replace("#include <common>", `#include <common>\n${FRAGMENT_CODE}`)
      .replace("#include <color_fragment>", "#include <color_fragment>\ndiffuseColor.rgb = facadeColor(diffuseColor.rgb);");
  };
  material.customProgramCacheKey = () => "facade-2";        // one shader program for all tiles
  return material;
}

const FRAGMENT_CODE = /* glsl */ `
uniform sampler2D facadeData;
uniform sampler2D facadeRoofPhoto;   // the tile's aerial photo (current buildings; future ones have none)
uniform float facadeRoofOn;
uniform vec4 facadeRoofBounds;       // the photo's left, right, bottom, top in feet
uniform float facadeOn, facadeTintOn;
uniform vec3 facadeDefault, facadeWindow, facadeShop, facadeLine;
uniform vec3 facadeTints[7];
uniform vec4 facadeSizes;       // spacing, window width, sill, window share of the floor
uniform vec4 facadeShopSizes;   // shop sill, gap above, frame between shop windows
uniform vec4 facadeGlassSizes;  // floor band, mullion spacing, fade from, fade to
varying vec3 vFacadeWorld;
varying vec3 vFacadeRel;        // the same point minus the camera position
varying float vFacadeBuilding;
varying float vFacadeTop;       // height of this wall's top right above (its own roof line)

// 1 between a and b, 0 outside, with soft edges aa wide.
float facadeBand(float x, float a, float b, float aa) {
  return smoothstep(a - aa, a + aa, x) * (1.0 - smoothstep(b - aa, b + aa, x));
}

vec3 facadeColor(vec3 base) {
  if (facadeOn < 0.5) return base;
  int i = int(vFacadeBuilding + 0.5);
  ivec2 at = ivec2((i % ${PER_ROW}) * 2, i / ${PER_ROW});
  vec4 plan = texelFetch(facadeData, at, 0);                  // floor_ground, floor_first, floor_typical, floor_count
  vec4 info = texelFetch(facadeData, at + ivec2(1, 0), 0);    // material, shops
  int material = int(info.x + 0.5);
  if (material == 0) return base;                             // walls, docks, bridges

  bool plain = all(lessThan(abs(base - facadeDefault), vec3(0.02)));
  bool tinted = plain && facadeTintOn > 0.5 && material != ${UNKNOWN};   // highlights, "Color" choices and
                                                              // unknown materials keep their color
  // The wall's direction from screen derivatives of the position RELATIVE to the camera: the world position is
  // ~15,000 ft from the origin, where neighboring pixels differ by less than float precision when zoomed in,
  // which made the direction (and the windows) random per pixel.
  vec3 n = normalize(cross(dFdx(vFacadeRel), dFdy(vFacadeRel)));
  if (abs(n.z) > 0.5) {
    // Roofs: the building's own wall color, with the aerial photo's light and dark on it (rooftop machinery, roof
    // decks, edges stay visible, but the roof matches its walls). Highlighted / colored buildings keep their color.
    if (facadeRoofOn > 0.5 && plain) {
      vec2 uv = (vFacadeWorld.xy - facadeRoofBounds.xz) / (facadeRoofBounds.yw - facadeRoofBounds.xz);
      vec3 photo = texture(facadeRoofPhoto, clamp(uv, 0.0, 1.0)).rgb;
      float light = dot(photo, vec3(0.2126, 0.7152, 0.0722));   // the photo's brightness (linear)
      float shade = clamp(0.75 + 1.4 * (light - 0.2), 0.35, 1.15); // ~0.2 = a typical roof: the wall color itself
      vec3 color = tinted ? facadeTints[material] : base;
      return color * shade * 0.92;                              // a little darker than the walls, so edges read
    }
    return tinted ? mix(base, facadeTints[material], 0.3) : base;   // roofs: only a hint of it
  }
  vec3 wall = tinted ? facadeTints[material] : base;
  if (plan.w < 0.5) return wall;                              // no floor plan: no windows
  if (abs(n.z) > ${FACADE.maxSlope.toFixed(2)}) return wall;  // sloped (spires, steep roofs, domes): no windows
  if (info.y > 1.5) return wall;                              // religious buildings: wall color only
  float h = vFacadeWorld.z - plan.x;                          // feet above where floor 1 starts
  if (h < 0.0) return wall;
  float floorNumber, local, floorHeight;                      // as floors.js, floorAtHeight
  if (h < plan.y) { floorNumber = 1.0; local = h; floorHeight = plan.y; }
  else {
    float k = floor((h - plan.y) / plan.z);
    floorNumber = 2.0 + k; local = h - plan.y - k * plan.z; floorHeight = plan.z;
  }
  if (floorNumber > plan.w + 0.5) return wall;                // above the top floor: roof structures

  vec2 along = normalize(vec2(-n.y, n.x));
  // Feet along the wall, measured from the building's own corner (info.zw), not from the map's origin ~15,000 ft
  // away: the direction has a tiny per-pixel wobble, and times 15,000 ft that moved windows by a foot or more
  // from pixel to pixel (the grainy edges); times ~100 ft it's invisible.
  float s = dot(vFacadeWorld.xy - info.zw, along);
  float aaS = fwidth(dot(vFacadeRel.xy, along)), aaH = fwidth(vFacadeRel.z);   // edge softness, from the precise copy
  float spacing = facadeSizes.x;
  float fade = 1.0 - smoothstep(facadeGlassSizes.z, facadeGlassSizes.w, max(aaS / spacing, aaH / floorHeight));
  if (fade <= 0.0) return wall;

  if (material == ${GLASS}) {                                 // glass: a band at every floor, thin vertical lines
    float band = 1.0 - facadeBand(local, facadeGlassSizes.x, floorHeight, aaH);
    float m = (fract(s / facadeGlassSizes.y) - 0.5) * facadeGlassSizes.y;
    float mullion = 1.0 - facadeBand(m, -facadeGlassSizes.y / 2.0 + 0.15, facadeGlassSizes.y / 2.0 - 0.15, aaS);
    return mix(wall, facadeLine, max(band, mullion) * fade);
  }

  float u = (fract(s / spacing) - 0.5) * spacing;             // feet from the middle of this window column
  float across, upDown, top;
  vec3 glass = facadeWindow;
  if (floorNumber < 1.5 && info.y > 0.5 && info.y < 1.5) {    // shop fronts
    float halfWidth = spacing / 2.0 - facadeShopSizes.z / 2.0;
    across = facadeBand(u, -halfWidth, halfWidth, aaS);
    top = floorHeight - facadeShopSizes.y;
    upDown = facadeBand(local, facadeShopSizes.x, top, aaH);
    glass = facadeShop;
  } else {
    across = facadeBand(u, -facadeSizes.y / 2.0, facadeSizes.y / 2.0, aaS);
    top = min(facadeSizes.z + facadeSizes.w * floorHeight, floorHeight - 1.0);
    // The top floor: at least FACADE.topGapFt of plain wall between its windows and the roof (a cornice band).
    if (floorNumber > plan.w - 0.5) top = min(top, floorHeight - ${FACADE.topGapFt.toFixed(1)});
    upDown = facadeBand(local, facadeSizes.z, top, aaH);
  }
  // This wall's own roof line (a lower wing, a rear section): a window that would end less than
  // FACADE.topGapFt below it is left out, so no window runs into a roof.
  // (1 ft less than the top floor's own gap, so a top floor fitted right under its roof line keeps its windows.)
  if (vFacadeWorld.z - local + top > vFacadeTop - ${(FACADE.topGapFt - 1).toFixed(1)}) return wall;
  return mix(wall, glass, across * upDown * fade);
}
`;
