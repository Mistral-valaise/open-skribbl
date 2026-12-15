"""Validate the delivery file, captions and five review frames. Run without -O."""

import json
import re
import subprocess
import sys
from pathlib import Path

from master import loudness

if not __debug__:
    raise SystemExit("Media checks require assertions. Disable Python optimization.")

movie = Path(sys.argv[1])
width = int(sys.argv[2])
duration = 42
info = json.loads(
    subprocess.check_output(
        [
            "ffprobe",
            "-v",
            "error",
            "-show_streams",
            "-show_format",
            "-of",
            "json",
            movie,
        ]
    )
)
v, a = info["streams"]
assert (v["width"], v["height"]) == (width, width * 9 // 16)
assert (v["codec_name"], v["pix_fmt"], v["avg_frame_rate"]) == (
    "h264",
    "yuv420p",
    "30/1",
)
assert int(v["nb_frames"]) == 30 * duration
assert (a["codec_name"], a["channels"], a["sample_rate"]) == ("aac", 2, "48000")
assert abs(float(a["duration"]) - duration) < 0.05
data = movie.read_bytes()
assert len(data) <= (6000000 if width == 1920 else 3500000)
assert data.index(b"moov") < data.index(b"mdat")
stats = loudness(str(movie))
assert abs(float(stats["input_i"]) + 16) <= 1 and float(stats["input_tp"]) <= -1.5, (
    stats
)
print(movie, len(data), "bytes", stats["input_i"], "LUFS", stats["input_tp"], "dBTP")


def timestamp(s):
    assert re.fullmatch(r"00:00:[0-5]\d\.\d{3}", s), s
    return float(s.split(":")[-1])


header, *blocks = Path("dist/kritzel-promo.vtt").read_text().strip().split("\n\n")
assert header == "WEBVTT" and blocks
last = 0
for block in blocks:
    timing, *lines = block.splitlines()
    start, end = map(timestamp, timing.split(" --> "))
    assert last <= start < end <= duration and 1 <= len(lines) <= 2
    assert max(map(len, lines)) <= 48
    last = end
assert last >= duration - 0.5
subprocess.run(
    ["ffmpeg", "-v", "error", "-xerror", "-i", movie, "-f", "null", "-"], check=True
)
for second in [2, 13, 25, 33, 41]:
    subprocess.run(
        [
            "ffmpeg",
            "-v",
            "error",
            "-y",
            "-ss",
            str(second),
            "-i",
            movie,
            "-frames:v",
            "1",
            f"out/review-{width}-{second:02d}.png",
        ],
        check=True,
    )
