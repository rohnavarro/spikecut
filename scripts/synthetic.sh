#!/bin/sh
# Makes a synthetic "stream" with no third-party content: an animated test pattern with a "facecam" box,
# quiet pink noise, and one loud burst. Usage: scripts/synthetic.sh out.mp4 [seconds=150] [burst_at=100] [size=1280x720]
set -eu
out=${1:?usage: synthetic.sh out.mp4 [seconds] [burst_at] [size]}
len=${2:-150}
at=${3:-100}
size=${4:-1280x720}
ffmpeg -hide_banner -loglevel error -y \
  -f lavfi -i "gradients=size=${size}:rate=30:speed=0.02:n=4:type=radial" \
  -f lavfi -i "testsrc2=size=320x240:rate=30" \
  -f lavfi -i "anoisesrc=color=pink:amplitude=0.03:duration=${len}" \
  -f lavfi -i "sine=frequency=330:duration=${len}" \
  -filter_complex "[1:v]drawbox=c=white@0.9:t=6[cam];[0:v][cam]overlay=W-w-24:24,format=yuv420p[v];[3:a]volume=enable='not(between(t,${at},${at}+8))':volume=0[tone];[2:a][tone]amix=inputs=2:normalize=0,volume=enable='between(t,${at},${at}+8)':volume=12[a]" \
  -map "[v]" -map "[a]" -t "$len" -c:v libx264 -preset ultrafast -crf 28 -c:a aac -b:a 96k "$out"
