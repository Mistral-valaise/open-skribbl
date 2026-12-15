#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "$SCRIPT_DIR/../.." && pwd)"
BASE_GAMEPLAY="$SCRIPT_DIR/dist/kritzel-gameplay-base.mp4"
OUT_MP4="$SCRIPT_DIR/dist/kritzel-promo.mp4"

mkdir -p "$SCRIPT_DIR/assets" "$SCRIPT_DIR/dist" "$SCRIPT_DIR/outro/assets"
cp "$REPO_ROOT/docs/assets/readme/hero-banner.jpg" "$SCRIPT_DIR/outro/assets/hero-banner.jpg"

# Preserve the existing 31s real 4-browser gameplay cut on first run
if [ ! -f "$BASE_GAMEPLAY" ]; then
  cp "$OUT_MP4" "$BASE_GAMEPLAY"
fi

cd "$SCRIPT_DIR"

# 1. Generate 100% original 40s playful soundtrack
node generate-audio.mjs assets/soundtrack.wav

# 2. Render 9.4s Ops/Config + Brand Endcard via HyperFrames (Apache 2.0)
npx --yes hyperframes@0.9.104 render outro --output dist/outro-silent.mp4 --quality standard

# 3. Concatenate 31s live gameplay + 9.4s ops/config outro with 0.4s crossfade -> 40.0s + mastered AAC audio
ffmpeg -y -v error \
  -i "$BASE_GAMEPLAY" \
  -i dist/outro-silent.mp4 \
  -i assets/soundtrack.wav \
  -filter_complex "[0:v]fps=30,scale=1920:1080,format=yuv420p,settb=AVTB[v0];[1:v]fps=30,scale=1920:1080,format=yuv420p,settb=AVTB[v1];[v0][v1]xfade=transition=fade:duration=0.4:offset=30.6[vout];[2:a]highpass=f=30,loudnorm=I=-16:TP=-1.5:LRA=11[aout]" \
  -map "[vout]" -map "[aout]" \
  -c:v libx264 -preset medium -crf 23 -pix_fmt yuv420p -movflags +faststart \
  -c:a aac -b:a 160k -ar 48000 -ac 2 \
  -t 40.0 "$OUT_MP4"

# Clean temporary intermediate files not tracked in git
rm -f "$BASE_GAMEPLAY" dist/outro-silent.mp4 assets/soundtrack.wav outro/assets/hero-banner.jpg

echo "Built: $OUT_MP4"
ls -lh "$OUT_MP4"
