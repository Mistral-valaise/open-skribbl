#!/usr/bin/env bash
# Run from this directory. The clean source score avoids a second AAC generation.
set -euo pipefail
mkdir -p dist
python master.py
encode() {
  local width=$1 rate=$2 file=$3
  local video=(-vf "scale=$width:-2:flags=lanczos,format=yuv420p" -c:v libx264 -preset slow
               -r 30 -b:v "${rate}k" -passlogfile "out/x264-$width")
  ffmpeg -y -loglevel error -i out/picture.mp4 "${video[@]}" -pass 1 -an -f null /dev/null
  ffmpeg -y -loglevel error -i out/picture.mp4 -i out/master.wav -map 0:v:0 -map 1:a:0 \
    "${video[@]}" -pass 2 -c:a aac -ac 2 -ar 48000 -b:a 160k -map_metadata -1 \
    -movflags +faststart -t 42 "$file"
  python verify.py "$file" "$width"
}
encode 1920 910 dist/kritzel-promo.mp4
encode 1280 470 out/kritzel-promo.mp4
