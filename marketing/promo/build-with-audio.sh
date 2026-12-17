#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "$SCRIPT_DIR/../.." && pwd)"
BASE_GAMEPLAY="$SCRIPT_DIR/dist/kritzel-gameplay-base.mp4"
OUT_MP4="$SCRIPT_DIR/dist/kritzel-promo.mp4"

mkdir -p "$SCRIPT_DIR/assets" "$SCRIPT_DIR/dist" "$SCRIPT_DIR/outro/assets"

# Extract the clean original 31s 4-browser live gameplay cut from main if not present
if [ ! -f "$BASE_GAMEPLAY" ]; then
  git -C "$REPO_ROOT" show origin/main:marketing/promo/dist/kritzel-promo.mp4 > "$BASE_GAMEPLAY"
fi

if [ ! -f "$SCRIPT_DIR/assets/music.wav" ] || [ ! -f "$SCRIPT_DIR/outro/assets/qr.svg" ]; then
  echo "Missing assets/music.wav or outro/assets/qr.svg (see marketing/promo/CREDITS.md)" >&2
  exit 1
fi

cd "$SCRIPT_DIR"
npx --yes hyperframes@0.9.104 render outro --output dist/outro-silent.mp4 --quality standard

# Join 31.0s live gameplay + 11.4s blueprint ops/QR outro with 0.4s dip-fade -> 42.0s + real CC-BY track
ffmpeg -y -v error \
  -i "$BASE_GAMEPLAY" \
  -i dist/outro-silent.mp4 \
  -i assets/music.wav \
  -filter_complex "[0:v]fps=30,scale=1920:1080,format=yuv420p,settb=AVTB[v0];[1:v]fps=30,scale=1920:1080,format=yuv420p,settb=AVTB[v1];[v0][v1]xfade=transition=fadeblack:duration=0.4:offset=30.6[vout]" \
  -map "[vout]" -map 2:a:0 \
  -c:v libx264 -preset medium -crf 23 -pix_fmt yuv420p -movflags +faststart \
  -c:a aac -b:a 160k -ar 48000 -ac 2 \
  -t 42.0 "$OUT_MP4"

rm -f "$BASE_GAMEPLAY" dist/outro-silent.mp4 assets/music.wav outro/assets/qr.svg

echo "Built: $OUT_MP4"
ls -lh "$OUT_MP4"
