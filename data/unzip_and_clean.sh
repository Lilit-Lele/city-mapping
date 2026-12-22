#!/usr/bin/env bash
# Unzip every .zip under a folder, then delete each zip once it has unzipped OK.
#
# Usage:
#   ./unzip_and_clean.sh                 # works on ./bos3d_data
#   ./unzip_and_clean.sh my_folder
#   KEEP_ZIPS=1 ./unzip_and_clean.sh     # unzip but keep the zip files
#
# Each zip is extracted into a folder of the same name next to it:
#   Buildings_OBJ/BOS_F_4_BldgModels_OBJ.zip  ->  Buildings_OBJ/BOS_F_4_BldgModels_OBJ/
# A zip is only deleted if unzipping it succeeded, so a broken download stays
# put and you can re-download it.

set -u
DIR="${1:-bos3d_data}"
KEEP_ZIPS="${KEEP_ZIPS:-0}"

if [ ! -d "$DIR" ]; then
  echo "Folder not found: $DIR" >&2
  exit 1
fi

ok=0; bad=0
while IFS= read -r -d '' z; do
  target="${z%.zip}"
  if unzip -q -o "$z" -d "$target"; then
    [ "$KEEP_ZIPS" = "1" ] || rm "$z"
    ok=$((ok + 1))
    echo "ok      $z"
  else
    bad=$((bad + 1))
    echo "FAILED  $z (zip kept)"
  fi
done < <(find "$DIR" -type f -name '*.zip' -print0)

# Clean up macOS junk folders some zips contain
find "$DIR" -type d -name '__MACOSX' -prune -exec rm -rf {} +

echo
echo "Unzipped: $ok   Failed: $bad"
