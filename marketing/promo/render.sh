#!/usr/bin/env bash
set -euo pipefail
export HF_TELEMETRY_DISABLED=1
cd "$(dirname "$0")"
mkdir -p out/dist
if [[ ! -s out/dist/gsap.min.js ]]; then
  npm install --ignore-scripts --no-save --prefix out/tools gsap@3.15.0
  cp out/tools/node_modules/gsap/dist/gsap.min.js out/dist/
fi
bash footage.sh
python music.py
python hero.py
hf() { npx --yes hyperframes@0.9.104 "$@"; }
hf check --json
hf snapshot --review --output out/stills
hf render --fps 30 --quality delivery --workers 3 --output out/picture.mp4
bash encode.sh
