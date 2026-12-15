"""Two-pass integrated loudness normalization with true peak headroom."""

import json
import subprocess


def loudness(path):
    report = subprocess.run(
        [
            "ffmpeg",
            "-hide_banner",
            "-nostats",
            "-i",
            path,
            "-vn",
            "-af",
            "loudnorm=I=-16:LRA=9:TP=-2:print_format=json",
            "-f",
            "null",
            "-",
        ],
        check=True,
        capture_output=True,
        text=True,
    ).stderr
    return json.loads(report[report.rindex("{") : report.rindex("}") + 1])


if __name__ == "__main__":
    stats = loudness("out/score.wav")
    filters = (
        "loudnorm=I=-16:LRA=9:TP=-2:linear=true:"
        "measured_I={input_i}:measured_LRA={input_lra}:measured_TP={input_tp}:"
        "measured_thresh={input_thresh}:offset={target_offset}"
    ).format(**stats)
    subprocess.run(
        [
            "ffmpeg",
            "-v",
            "error",
            "-y",
            "-i",
            "out/score.wav",
            "-af",
            filters,
            "-ar",
            "48000",
            "-ac",
            "2",
            "out/master.wav",
        ],
        check=True,
    )
