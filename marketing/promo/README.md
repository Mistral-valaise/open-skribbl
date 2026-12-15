# Kritzel film

The [shot list](SPEC.md) follows the English caption timings. The timeline is
`index.html`, the static poster is `hero.html` and the score is `music.py`.
Production tools are separate from the deployed application.

## Rebuild on a development machine

1. Install Node 24 with npm, Python 3.14 and FFmpeg with libx264, AAC and ffprobe.
   Use a full Git checkout so `footage.sh` can read the original 31-second film from its pinned source commit. A shallow clone needs the history first. The original source timeline is preserved as `legacy.html.template` alongside its scenes and `retime.mjs`.
2. Activate a disposable Python virtual environment and run the following in this directory.

```sh
python -m pip install numpy==2.4.3 playwright==1.58.0 Pillow==13.0.0
PLAYWRIGHT_SKIP_BROWSER_GC=1 python -m playwright install chromium
bash render.sh
```

3. Expect the [master](../../marketing/promo/dist/kritzel-promo.mp4) and [hero](../../docs/assets/readme/kritzel-hero.webp).
   See [the review](REVIEW.md) and check the five `out/review-1920-*.png` frames.
   The smaller web copy is in `out/` and shares the same caption file.
4. If a browser capture or validation fails, fix the source and rerun. Keep the existing
   files until the review passes. To undo the change, revert the media commit.

The first setup downloads the render tools. GSAP is loaded locally. After setup,
use `npx --yes hyperframes@0.9.104 preview` to edit or inspect the composition.
The music uses a fixed seed. Captured game scores, timing and browser rendering may
vary. To repeat an encode with the same inputs, keep `out/` and run `bash encode.sh`.
Change timings in the timeline and the VTT together.
