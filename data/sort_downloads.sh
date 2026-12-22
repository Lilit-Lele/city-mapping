#!/usr/bin/env bash
# Move Boston 3D tile zips from your Downloads folder into one folder per tile:
#   bos3d_data/BOS_F_4/Buildings_OBJ/BOS_F_4_BldgModels_OBJ.zip
#
# Usage:
#   ./sort_downloads.sh                          # ~/Downloads -> ./bos3d_data
#   ./sort_downloads.sh ~/Downloads my_folder    # choose source and destination
#
# Then run ./unzip_and_clean.sh to unzip them and delete the zips.

set -u
SRC="${1:-$HOME/Downloads}"
OUT="${2:-bos3d_data}"
moved=0; dupes=0

shopt -s nullglob
for f in "$SRC"/BOS_*_*.zip "$SRC"/3D_Data_Documentation*.pdf "$SRC"/Bos3d_TileGrid*.zip; do
  name="$(basename "$f")"

  # Chrome ("name (1).zip") and Firefox ("name(1).zip") rename repeats: skip duplicates
  case "$name" in *"("[0-9]*")."*) dupes=$((dupes + 1)); continue ;; esac

  case "$name" in
    *_TerrainMesh_2011_OBJ.zip)  fmt="Terrain_OBJ" ;;
    *_BldgModels_OBJ.zip)        fmt="Buildings_OBJ" ;;
    *_Groundplan_2011_JPG.zip)   fmt="Groundplan_JPG" ;;
    *_Orthophoto_2023.zip)       fmt="Orthophoto_JPG" ;;
    *_Groundplan_DXF.zip)        fmt="Groundplan_DXF" ;;
    3D_Data_Documentation.pdf|Bos3d_TileGrid.zip)
      mkdir -p "$OUT"; mv -n "$f" "$OUT/"; moved=$((moved + 1)); continue ;;
    *) continue ;;
  esac

  # tile id = first three parts of the name, e.g. BOS_F_4
  tile="$(echo "$name" | cut -d_ -f1-3)"
  mkdir -p "$OUT/$tile/$fmt"
  mv -n "$f" "$OUT/$tile/$fmt/"
  moved=$((moved + 1))
done

echo "Moved $moved files into $OUT"
[ "$dupes" -gt 0 ] && echo "Left $dupes duplicate downloads like 'name (1).zip' in $SRC; you can delete them."
exit 0
