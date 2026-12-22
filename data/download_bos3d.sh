#!/usr/bin/env bash
# Download all BPDA Boston 3D tiles (103 tiles x 5 formats, no SketchUp).
#
# Usage:
#   ./download_bos3d.sh                     # one folder per data type (default)
#   ./download_bos3d.sh by-tile             # one folder per tile
#   ./download_bos3d.sh by-tile my_folder   # choose the output folder too
#
# Safe to re-run: finished files are skipped, half-finished ones resume.
# Failed downloads are listed in <output folder>/failed.txt.

set -u

LAYOUT="${1:-by-type}"          # by-type | by-tile
OUT="${2:-bos3d_data}"
JOBS="${JOBS:-4}"               # parallel downloads, e.g. JOBS=6 ./download_bos3d.sh
BASE="${BOS3D_BASE:-https://maps.bostonplans.org/3d}"

if [ "$LAYOUT" != "by-type" ] && [ "$LAYOUT" != "by-tile" ]; then
  echo "First argument must be 'by-type' or 'by-tile'" >&2
  exit 1
fi

TILES="BOS_A_10 BOS_A_9 BOS_B_10 BOS_B_11 BOS_B_4 BOS_B_5 BOS_B_6 BOS_B_8 BOS_B_9
BOS_C_10 BOS_C_11 BOS_C_4 BOS_C_5 BOS_C_6 BOS_C_8 BOS_C_9 BOS_D_10 BOS_D_11 BOS_D_12
BOS_D_13 BOS_D_3 BOS_D_4 BOS_D_5 BOS_D_6 BOS_D_7 BOS_D_8 BOS_D_9 BOS_E_10 BOS_E_11
BOS_E_12 BOS_E_13 BOS_E_3 BOS_E_4 BOS_E_5 BOS_E_6 BOS_E_7 BOS_E_8 BOS_E_9 BOS_F_10
BOS_F_11 BOS_F_12 BOS_F_4 BOS_F_5 BOS_F_6 BOS_F_7 BOS_F_8 BOS_F_9 BOS_G_10 BOS_G_11
BOS_G_2 BOS_G_4 BOS_G_5 BOS_G_6 BOS_G_7 BOS_G_8 BOS_G_9 BOS_H_10 BOS_H_11 BOS_H_2
BOS_H_3 BOS_H_4 BOS_H_5 BOS_H_6 BOS_H_7 BOS_H_8 BOS_H_9 BOS_I_10 BOS_I_2 BOS_I_3
BOS_I_4 BOS_I_5 BOS_I_6 BOS_I_7 BOS_I_8 BOS_I_9 BOS_J_2 BOS_J_3 BOS_J_4 BOS_J_5
BOS_J_6 BOS_J_7 BOS_J_9 BOS_K_1 BOS_K_2 BOS_K_3 BOS_K_4 BOS_K_5 BOS_K_6 BOS_K_7
BOS_L_1 BOS_L_2 BOS_L_4 BOS_L_6 BOS_L_7 BOS_M_4 BOS_M_6 BOS_M_7 BOS_N_4 BOS_N_5
BOS_N_6 BOS_N_7 BOS_O_6 BOS_O_7"

# Tiles you already have: these are skipped entirely.
# Remove a tile from this list if you want it downloaded again.
SKIP_TILES="BOS_F_4 BOS_F_5 BOS_F_6 BOS_G_4 BOS_G_5 BOS_G_6 BOS_H_4 BOS_H_5 BOS_H_6
BOS_I_4 BOS_I_5 BOS_I_6 BOS_J_3 BOS_J_4 BOS_J_5 BOS_J_6 BOS_K_3"

# folder name | path on server ("TILE" is replaced by the tile id)
# Delete a line to skip that format.
LAYERS="Terrain_OBJ|Bos3d_Terrain_2011_OBJ/TILE_TerrainMesh_2011_OBJ.zip
Buildings_OBJ|Bos3d_BldgModels_20251204_OBJ/TILE_BldgModels_OBJ.zip
Groundplan_JPG|Bos3d_Groundplan_2011_JPG/TILE_Groundplan_2011_JPG.zip
Orthophoto_JPG|Bos3d_Orthophoto_2023_JPG/TILE_Orthophoto_2023.zip
Groundplan_DXF|Bos3d_Groundplan_DXF/TILE_Groundplan_DXF.zip"

mkdir -p "$OUT"
FAILED="$OUT/failed.txt"
: > "$FAILED"

fetch() {
  url="$1"; dest="$2"
  if [ -s "$dest" ]; then return 0; fi
  mkdir -p "$(dirname "$dest")"
  err=$(curl -fsSL --retry 4 --retry-delay 3 \
      -A "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Safari/605.1.15" \
      -o "$dest.part" "$url" 2>&1)
  if [ $? -eq 0 ]; then
    mv "$dest.part" "$dest"
    echo "ok      $(basename "$dest")"
  else
    rm -f "$dest.part"
    echo "FAILED  $url  ->  $err" | tee -a "$FAILED"
  fi
}
export -f fetch
export FAILED

# Build the list of (url, destination) pairs and download in parallel
{
  for tile in $TILES; do
    case " $(echo $SKIP_TILES) " in *" $tile "*) continue ;; esac
    echo "$LAYERS" | while IFS='|' read -r name path; do
      [ -z "$name" ] && continue
      file_path="${path//TILE/$tile}"
      url="$BASE/$file_path"
      file="${file_path##*/}"
      if [ "$LAYOUT" = "by-tile" ]; then
        dest="$OUT/$tile/$name/$file"
      else
        dest="$OUT/$name/$file"
      fi
      printf '%s\0%s\0' "$url" "$dest"
    done
  done
  printf '%s\0%s\0' "$BASE/3D_Data_Documentation.pdf" "$OUT/3D_Data_Documentation.pdf"
  printf '%s\0%s\0' "$BASE/Bos3d_CityWide_Data/Bos3d_TileGrid.zip" "$OUT/Bos3d_TileGrid.zip"
} | xargs -0 -n 2 -P "$JOBS" bash -c 'fetch "$1" "$2"' _

echo
if [ -s "$FAILED" ]; then
  echo "$(wc -l < "$FAILED" | tr -d ' ') downloads failed, see $FAILED. Run the script again to retry."
else
  rm -f "$FAILED"
  echo "All done. Saved in $OUT ($(du -sh "$OUT" | cut -f1))."
fi
