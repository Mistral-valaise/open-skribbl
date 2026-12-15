#!/usr/bin/env bash
set -euo pipefail
# Use the exact first cut for stable guess timings. Skip its invitation scene.
git show 975c59fbdf774934fa142c6ecfab59517dd61937:marketing/promo/dist/kritzel-promo.mp4 >out/original.mp4
cut_shot() {
  ffmpeg -loglevel error -y -ss "$1" -i out/original.mp4 -t "$2" -an -c:v libx264 -crf 12 -pix_fmt yuv420p "out/$3.mp4"
}
cut_shot 0 12.2 drawing
cut_shot 15.4 11.6 group
ffmpeg -loglevel error -y -i ../../docs/assets/readme/lobby.png -vf crop=1080:384:130:412 -frames:v 1 out/players.png
ffmpeg -loglevel error -y -i ../../docs/assets/readme/phone.png -vf crop=780:578:0:214 -frames:v 1 out/art.png
