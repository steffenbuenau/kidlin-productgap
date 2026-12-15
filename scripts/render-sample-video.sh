#!/usr/bin/env bash
# Renders a short, invented screen recording for Party B from samples/party-b:
# three title cards with a synthetic voice reading recording-script.txt.
# Needs ffmpeg and espeak-ng. Usage: scripts/render-sample-video.sh out/recording.mp4
set -euo pipefail
out="${1:-out/recording.mp4}"
here="$(cd "$(dirname "$0")/.." && pwd)"
tmp="$(mktemp -d)"; trap 'rm -rf "$tmp"' EXIT
mkdir -p "$(dirname "$out")"
espeak-ng -s 150 -w "$tmp/voice.wav" -f "$here/samples/party-b/recording-script.txt"
dur="$(ffprobe -v error -show_entries format=duration -of csv=p=0 "$tmp/voice.wav")"
third="$(python3 -c "print(round(float('$dur')/3, 2))")"
font=/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf
card() { echo "drawtext=fontfile=$font:fontsize=46:fontcolor=white:x=(w-tw)/2:y=(h-th)/2:text='$1':enable='between(t,$2,$3)'"; }
sub="drawtext=fontfile=$font:fontsize=24:fontcolor=0xA0B4C8:x=(w-tw)/2:y=h-80:text='Sample product - screen recording'"
ffmpeg -hide_banner -loglevel error -y \
  -f lavfi -i "color=c=0x1F2A44:size=1280x720:rate=10:duration=$dur" -i "$tmp/voice.wav" \
  -vf "$(card 'Bank feeds - automatic matching' 0 "$third"),$(card 'Mobile app - receipt capture' "$third" "$(python3 -c "print($third*2)")"),$(card '13-week cash flow forecast - DATEV export' "$(python3 -c "print($third*2)")" "$dur"),$sub" \
  -c:v libx264 -pix_fmt yuv420p -c:a aac -shortest "$out"
echo "Rendered $out (${dur}s)"
