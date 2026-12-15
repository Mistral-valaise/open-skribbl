"""An original stereo instrumental. Run from the promo directory with NumPy."""

import wave

import numpy as np

# Length, bars, harmonic roots, melody intervals, rhythmic accents and timbre.
SECONDS, BARS, ROOTS, HOOK, GROOVE, COLOR, CUES = (
    42,
    21,
    [(48, 4), (45, 3), (41, 4), (43, 4)],
    [[0, None, 7, 9, None, 7, 4, None], [7, 12, None, 7, None, 3, 7, None]],
    [0, 1.5, 2, 3.5],
    1.22,
    [5.4, 7.6, 12.2, 24, 29, 38],
)
RATE = 48000
beat = SECONDS / (BARS * 4)
mix = np.zeros((RATE * SECONDS, 2))
rng = np.random.default_rng(20261215 + BARS)
tau = 2 * np.pi


def add(start, length, sound, gain, pan=0, attack=0.005, release=0.05):
    pos = round(start * RATE)
    n = min(round(length * RATE), len(mix) - pos)
    if n <= 0:
        return
    t = np.arange(n) / RATE
    envelope = np.minimum(1, t / attack) * np.minimum(1, (n / RATE - t) / release)
    mono = sound(t) * envelope * gain
    mix[pos : pos + n] += mono[:, None] * np.sqrt([1 - pan, 1 + pan])


def voice(at, note, beats, gain, pan, kind):
    freq = 440 * 2 ** ((note - 69) / 12)

    def tone(t):
        phase = freq * tau * t
        if kind == "pad":
            return (
                0.5 * np.sin(phase * 0.997)
                + 0.5 * np.sin(phase * 1.003)
                + 0.16 * np.sin(2 * phase)
            ) * (0.84 + 0.16 * np.cos(tau * t / beat))
        if kind == "bass":
            return np.tanh(1.3 * np.sin(phase) + 0.26 * np.sin(phase * 2)) * np.exp(
                -2 * t
            )
        bell = np.sin(phase + COLOR * np.exp(-10 * t) * np.sin(phase * 2))
        return (bell + 0.20 * np.sin(phase * 3.002)) * np.exp(-4.4 * t)

    soft = kind == "pad"
    add(
        at * beat,
        beats * beat,
        tone,
        gain,
        pan,
        0.18 if soft else 0.008,
        0.35 if soft else 0.06,
    )


def hat(t):
    return np.diff(rng.normal(size=len(t) + 1)) * np.exp(-38 * t)


for bar in range(BARS):
    start = bar * 4
    root, third = ROOTS[bar % len(ROOTS)]
    chord = (0, third, 7, 14)
    last = bar == BARS - 1
    for i, interval in enumerate(chord):
        voice(start, root + 12 + interval, 4.65, 0.063, (-1) ** i * 0.53, "pad")
    for step in GROOVE if 0 < bar < BARS - 1 else [0]:
        at = start + step
        voice(at, root - 12 + (7 if step == 3.5 else 0), 1.28, 0.185, 0, "bass")
        add(
            at * beat,
            0.32,
            lambda t: (
                np.sin(tau * (49 * t + 1.48 * (1 - np.exp(-43 * t)))) * np.exp(-12 * t)
            ),
            0.32,
            attack=0.001,
        )
    if 1 < bar < BARS - 1:
        for i in range(8):
            add(
                (start + i / 2) * beat,
                0.11,
                hat,
                0.011 if i % 2 else 0.004,
                0.36 * (-1) ** i,
            )
        for offset in (1, 3):
            add(
                (start + offset) * beat,
                0.2,
                lambda t: (
                    (0.45 * rng.normal(size=len(t)) + np.sin(190 * tau * t))
                    * np.exp(-24 * t)
                ),
                0.098,
            )
    for i, interval in enumerate(HOOK[bar % 2]):
        if interval is None or (last and i > 0):
            continue
        at = start + i / 2
        note = root + 24 + interval
        voice(at, note, 1.55, 0.108, 0.22 * (-1) ** i, "lead")
        voice(at + 0.75, note, 1.4, 0.024, 0.67 * (-1) ** (i + 1), "lead")
    if BARS // 3 <= bar < BARS - 2:
        for i in range(4):
            voice(
                start + i + 0.25,
                root + 12 + chord[i],
                0.85,
                0.042,
                0.54 * (-1) ** i,
                "lead",
            )

# Rising filtered air, then two resolving notes on picture cuts.
for cue in CUES:
    add(
        cue - 0.56,
        0.56,
        lambda t: (
            np.convolve(rng.normal(size=len(t)), np.ones(18) / 18, "same")
            * (t / 0.56) ** 3
        ),
        0.11,
    )
    for i, pitch in enumerate((0, 7)):
        voice(
            cue / beat + i * 0.16,
            ROOTS[int(cue / beat / 4) % len(ROOTS)][0] + 24 + pitch,
            1.65,
            0.09,
            0.3 * (-1) ** i,
            "lead",
        )
mix[-RATE:] *= np.linspace(1, 0, RATE)[:, None]
with wave.open("out/score.wav", "wb") as stream:
    stream.setparams((2, 2, RATE, 0, "NONE", "NONE"))
    stream.writeframes((np.tanh(mix) * 30000).astype("<i2").tobytes())
