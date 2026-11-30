#!/bin/sh
# Génère les 3 petites vidéos de test (9:16, 16:9, 1:1) utilisées par le faux back-end de l'audit.
cd "$(dirname "$0")" && mkdir -p media
for s in "v916 360x640" "v169 640x360" "v11 480x480"; do set -- $s
  ffmpeg -loglevel error -y -f lavfi -i "testsrc2=size=$2:rate=15:duration=4" -pix_fmt yuv420p -c:v libx264 -preset veryfast media/$1.mp4
done
