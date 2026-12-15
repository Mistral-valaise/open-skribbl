#!/usr/bin/env node
/**
 * 100% Original, License-Free Procedural Soundtrack for Kritzel (40s, 116 BPM)
 * Playful Lo-Fi Indie Funk groove synced to Kritzel's live drawing cuts + ops outro.
 */
import fs from 'node:fs';
import path from 'node:path';

const SAMPLE_RATE = 48000;

function midiToFreq(m) {
  return 440 * Math.pow(2, (m - 69) / 12);
}

function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function writeWav(filePath, left, right) {
  const numSamples = left.length;
  const dataSize = numSamples * 4;
  const buf = Buffer.alloc(44 + dataSize);
  buf.write('RIFF', 0);
  buf.writeUInt32LE(36 + dataSize, 4);
  buf.write('WAVE', 8);
  buf.write('fmt ', 12);
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20);
  buf.writeUInt16LE(2, 22);
  buf.writeUInt32LE(SAMPLE_RATE, 24);
  buf.writeUInt32LE(SAMPLE_RATE * 4, 28);
  buf.writeUInt16LE(4, 32);
  buf.writeUInt16LE(16, 34);
  buf.write('data', 36);
  buf.writeUInt32LE(dataSize, 40);
  let off = 44;
  for (let i = 0; i < numSamples; i++) {
    buf.writeInt16LE(Math.round(Math.max(-1, Math.min(1, left[i])) * 32767), off);
    buf.writeInt16LE(Math.round(Math.max(-1, Math.min(1, right[i])) * 32767), off + 2);
    off += 4;
  }
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, buf);
}

const duration = 40;
const bpm = 116;
const secPerBeat = 60 / bpm;
const secPerBar = secPerBeat * 4;
const secPerEighth = secPerBeat / 2;
const totalSamples = Math.ceil(duration * SAMPLE_RATE);
const left = new Float32Array(totalSamples);
const right = new Float32Array(totalSamples);
const rand = mulberry32(40917);

// Bright, playful Cmaj7 -> Am7 -> Dm9 -> G13 indie-funk progression
const chords = [
  [60, 64, 67, 71],
  [57, 60, 64, 67],
  [62, 65, 69, 72],
  [55, 59, 62, 65],
];
const bassRoots = [48, 45, 50, 43];
const pluckOrder = [0, 2, 1, 3, 2, 3, 1, 0];
const sceneCuts = [5.4, 9.4, 12.2, 15.4, 18.8, 21.4, 24.0, 27.0, 31.0, 37.2];

const numBars = Math.ceil(duration / secPerBar);

// Warm electric piano chords
for (let bar = 0; bar < numBars; bar++) {
  const chord = chords[bar % chords.length];
  const barStart = bar * secPerBar;
  const barEnd = Math.min(duration, (bar + 1) * secPerBar);
  const s0 = Math.floor(barStart * SAMPLE_RATE);
  const s1 = Math.min(totalSamples, Math.floor(barEnd * SAMPLE_RATE));
  for (let i = s0; i < s1; i++) {
    const t = i / SAMPLE_RATE;
    const lt = t - barStart;
    const env = Math.min(1, lt / 0.14) * Math.min(1, Math.max(0, (barEnd - t) / 0.2));
    const beatPhase = (t % secPerBeat) / secPerBeat;
    const groove = 0.74 + 0.26 * Math.min(1, beatPhase / 0.3);
    let sl = 0;
    let sr = 0;
    for (const m of chord) {
      const f = midiToFreq(m);
      sl +=
        Math.sin(2 * Math.PI * f * 0.9985 * t) * 0.72 +
        Math.sin(4 * Math.PI * f * 0.9985 * t) * 0.2;
      sr +=
        Math.sin(2 * Math.PI * f * 1.0015 * t) * 0.72 +
        Math.sin(4 * Math.PI * f * 1.0015 * t) * 0.2;
    }
    const g = (0.14 / chord.length) * env * groove;
    left[i] += sl * g;
    right[i] += sr * g;
  }
}

// Bouncy syncopated bassline (3 funky hits per bar)
for (let bar = 0; bar < numBars; bar++) {
  const root = bassRoots[bar % bassRoots.length];
  const hits = [
    [0, root],
    [secPerBeat * 1.5, root + 7],
    [secPerBeat * 2.5, root],
  ];
  for (const [offset, midi] of hits) {
    const st = bar * secPerBar + offset;
    if (st >= duration - 1.0) continue;
    const f = midiToFreq(midi);
    const len = Math.min(secPerBeat * 0.95, duration - st);
    const s0 = Math.floor(st * SAMPLE_RATE);
    const s1 = Math.min(totalSamples, Math.floor((st + len) * SAMPLE_RATE));
    for (let i = s0; i < s1; i++) {
      const lt = i / SAMPLE_RATE - st;
      const env = Math.min(1, lt / 0.01) * Math.exp(-lt * 3.8);
      const val =
        (Math.sin(2 * Math.PI * f * lt) * 0.82 + Math.sin(4 * Math.PI * f * lt) * 0.18) *
        env *
        0.27;
      left[i] += val;
      right[i] += val;
    }
  }
}

// Playful marimba/kalimba plucks
const numEighths = Math.floor(duration / secPerEighth);
for (let step = 0; step < numEighths; step++) {
  const st = step * secPerEighth;
  if (st >= duration - 1.4 || step % 8 === 7) continue;
  const bar = Math.floor(st / secPerBar);
  const chord = chords[bar % chords.length];
  const f = midiToFreq(chord[pluckOrder[step % pluckOrder.length]] + 12);
  const len = Math.min(0.32, duration - st);
  const s0 = Math.floor(st * SAMPLE_RATE);
  const s1 = Math.min(totalSamples, Math.floor((st + len) * SAMPLE_RATE));
  const pan = step % 2 === 0 ? 0.32 : 0.68;
  const gL = Math.cos(pan * Math.PI * 0.5);
  const gR = Math.sin(pan * Math.PI * 0.5);
  const vel = step % 4 === 0 ? 1.0 : 0.72;
  for (let i = s0; i < s1; i++) {
    const lt = i / SAMPLE_RATE - st;
    const env = Math.min(1, lt / 0.004) * Math.exp(-lt * 10.5);
    const w =
      Math.sin(2 * Math.PI * f * lt) * 0.8 +
      Math.sin(2 * Math.PI * f * 3.98 * lt) * Math.exp(-lt * 35) * 0.2;
    const v = w * env * vel * 0.16;
    left[i] += v * gL;
    right[i] += v * gR;
  }
}

// Light snappy drums
const numBeats = Math.floor(duration / secPerBeat);
for (let beat = 0; beat < numBeats; beat++) {
  const st = beat * secPerBeat;
  if (st >= duration - 1.5) break;
  const ks0 = Math.floor(st * SAMPLE_RATE);
  const ks1 = Math.min(totalSamples, Math.floor((st + 0.13) * SAMPLE_RATE));
  let phase = 0;
  for (let i = ks0; i < ks1; i++) {
    const lt = i / SAMPLE_RATE - st;
    phase += (2 * Math.PI * (50 + 100 * Math.exp(-lt * 36))) / SAMPLE_RATE;
    const v = Math.sin(phase) * Math.min(1, lt / 0.003) * Math.exp(-lt * 19) * 0.38;
    left[i] += v;
    right[i] += v;
  }
  if (beat % 2 === 1) {
    const ss0 = Math.floor(st * SAMPLE_RATE);
    const ss1 = Math.min(totalSamples, Math.floor((st + 0.09) * SAMPLE_RATE));
    let lp = 0;
    for (let i = ss0; i < ss1; i++) {
      const lt = i / SAMPLE_RATE - st;
      lp = lp * 0.5 + (rand() * 2 - 1) * 0.5;
      const body = Math.sin(2 * Math.PI * 240 * lt) * Math.exp(-lt * 45) * 0.45;
      const v = (lp * 0.5 + body) * Math.exp(-lt * 32) * 0.18;
      left[i] += v;
      right[i] += v;
    }
  }
  for (const sub of [0, 0.5]) {
    const ht = st + sub * secPerBeat;
    if (ht >= duration - 1.5) continue;
    const hs0 = Math.floor(ht * SAMPLE_RATE);
    const hs1 = Math.min(totalSamples, Math.floor((ht + 0.04) * SAMPLE_RATE));
    let prev = 0;
    for (let i = hs0; i < hs1; i++) {
      const lt = i / SAMPLE_RATE - ht;
      const n = rand() * 2 - 1;
      const hp = n - prev * 0.85;
      prev = n;
      const v = hp * Math.exp(-lt * 70) * (sub === 0.5 ? 0.075 : 0.035);
      left[i] += v * 0.9;
      right[i] += v * 1.1;
    }
  }
}

// Scene transition pops/swells
for (const cut of sceneCuts) {
  const s0 = Math.floor(Math.max(0, cut - 0.28) * SAMPLE_RATE);
  const s1 = Math.min(totalSamples, Math.floor(Math.min(duration, cut + 0.2) * SAMPLE_RATE));
  let lp = 0;
  for (let i = s0; i < s1; i++) {
    const dist = Math.abs(i / SAMPLE_RATE - cut);
    lp = lp * 0.8 + (rand() * 2 - 1) * 0.2;
    const v = lp * Math.exp(-dist * 11) * 0.12;
    left[i] += v * 0.85;
    right[i] += v * 1.15;
  }
}

// Stereo bounce & master polish
const dL = Math.floor(secPerBeat * 0.75 * SAMPLE_RATE);
const dR = Math.floor(secPerBeat * 0.5 * SAMPLE_RATE);
for (let i = Math.max(dL, dR); i < totalSamples; i++) {
  left[i] += right[i - dL] * 0.14;
  right[i] += left[i - dR] * 0.14;
}

const fadeIn = Math.floor(0.25 * SAMPLE_RATE);
const fadeOut = Math.floor(1.8 * SAMPLE_RATE);
for (let i = 0; i < totalSamples; i++) {
  let g = 1.0;
  if (i < fadeIn) g = i / fadeIn;
  else if (i > totalSamples - fadeOut) g = Math.max(0, (totalSamples - i) / fadeOut);
  left[i] = Math.tanh(left[i] * g * 1.15) * 0.88;
  right[i] = Math.tanh(right[i] * g * 1.15) * 0.88;
}

const out = process.argv[2] || 'assets/soundtrack.wav';
writeWav(out, left, right);
console.log(`Generated original Kritzel soundtrack: ${out}`);
