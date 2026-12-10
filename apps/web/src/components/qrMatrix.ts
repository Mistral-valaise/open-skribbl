/**
 * Pure-TypeScript ISO/IEC 18004 QR Code matrix encoder (Byte mode, ECC level M,
 * versions 1–10). Runs 100% locally with zero network calls or external packages
 * (spec 013, AC-013-12).
 */

export interface QrMatrix {
  readonly version: number;
  readonly size: number;
  /** Row-major boolean grid (`true` = dark module). */
  readonly modules: readonly boolean[];
}

interface VersionSpec {
  readonly version: number;
  readonly totalDataBytes: number;
  readonly ecPerBlock: number;
  readonly blocks: readonly { count: number; dataBytes: number }[];
  readonly alignment: readonly number[];
  readonly versionBits?: number;
}

/** ISO 18004 Table 9 (ECC Level M) and Annex E alignment centers for versions 1–10. */
const VERSIONS: readonly VersionSpec[] = [
  {
    version: 1,
    totalDataBytes: 16,
    ecPerBlock: 10,
    blocks: [{ count: 1, dataBytes: 16 }],
    alignment: [],
  },
  {
    version: 2,
    totalDataBytes: 28,
    ecPerBlock: 16,
    blocks: [{ count: 1, dataBytes: 28 }],
    alignment: [6, 18],
  },
  {
    version: 3,
    totalDataBytes: 44,
    ecPerBlock: 26,
    blocks: [{ count: 1, dataBytes: 44 }],
    alignment: [6, 22],
  },
  {
    version: 4,
    totalDataBytes: 64,
    ecPerBlock: 18,
    blocks: [{ count: 2, dataBytes: 32 }],
    alignment: [6, 26],
  },
  {
    version: 5,
    totalDataBytes: 86,
    ecPerBlock: 24,
    blocks: [{ count: 2, dataBytes: 43 }],
    alignment: [6, 30],
  },
  {
    version: 6,
    totalDataBytes: 108,
    ecPerBlock: 16,
    blocks: [{ count: 4, dataBytes: 27 }],
    alignment: [6, 34],
  },
  {
    version: 7,
    totalDataBytes: 124,
    ecPerBlock: 18,
    blocks: [{ count: 4, dataBytes: 31 }],
    alignment: [6, 22, 38],
    versionBits: 0x07c94,
  },
  {
    version: 8,
    totalDataBytes: 154,
    ecPerBlock: 22,
    blocks: [
      { count: 2, dataBytes: 38 },
      { count: 2, dataBytes: 39 },
    ],
    alignment: [6, 24, 42],
    versionBits: 0x085bc,
  },
  {
    version: 9,
    totalDataBytes: 182,
    ecPerBlock: 22,
    blocks: [
      { count: 3, dataBytes: 36 },
      { count: 2, dataBytes: 37 },
    ],
    alignment: [6, 26, 46],
    versionBits: 0x09a99,
  },
  {
    version: 10,
    totalDataBytes: 216,
    ecPerBlock: 26,
    blocks: [
      { count: 4, dataBytes: 43 },
      { count: 1, dataBytes: 44 },
    ],
    alignment: [6, 28, 50],
    versionBits: 0x0a4d3,
  },
];

// GF(256) tables with primitive polynomial x^8 + x^4 + x^3 + x^2 + 1 (0x11d).
const GF_EXP = new Uint8Array(512);
const GF_LOG = new Uint8Array(256);
{
  let value = 1;
  for (let i = 0; i < 255; i += 1) {
    GF_EXP[i] = value;
    GF_LOG[value] = i;
    value <<= 1;
    if (value & 0x100) value ^= 0x11d;
  }
  for (let i = 255; i < 512; i += 1) GF_EXP[i] = GF_EXP[i - 255]!;
}

function gfMul(a: number, b: number): number {
  if (a === 0 || b === 0) return 0;
  return GF_EXP[GF_LOG[a]! + GF_LOG[b]!]!;
}

function rsGenerator(degree: number): Uint8Array {
  let poly = new Uint8Array([1]);
  for (let i = 0; i < degree; i += 1) {
    const next = new Uint8Array(poly.length + 1);
    const factor = GF_EXP[i]!;
    for (let j = 0; j < poly.length; j += 1) {
      next[j] = next[j]! ^ poly[j]!;
      next[j + 1] = next[j + 1]! ^ gfMul(poly[j]!, factor);
    }
    poly = next;
  }
  return poly;
}

function rsRemainder(data: Uint8Array, ecCount: number): Uint8Array {
  const gen = rsGenerator(ecCount);
  const rem = new Uint8Array(ecCount);
  for (const byte of data) {
    const factor = byte ^ rem[0]!;
    rem.copyWithin(0, 1);
    rem[ecCount - 1] = 0;
    if (factor !== 0) {
      for (let j = 0; j < ecCount; j += 1) {
        rem[j] = rem[j]! ^ gfMul(gen[j + 1]!, factor);
      }
    }
  }
  return rem;
}

function selectVersion(byteLength: number): VersionSpec {
  for (const spec of VERSIONS) {
    const countBits = spec.version <= 9 ? 8 : 16;
    const neededBits = 4 + countBits + byteLength * 8;
    if (neededBits <= spec.totalDataBytes * 8) return spec;
  }
  throw new RangeError(`QR payload exceeds version 10 capacity (${byteLength} bytes)`);
}

function buildDataCodewords(payload: Uint8Array, spec: VersionSpec): Uint8Array {
  const bits: number[] = [];
  const pushBits = (value: number, length: number) => {
    for (let i = length - 1; i >= 0; i -= 1) bits.push((value >>> i) & 1);
  };
  // Mode indicator for Byte mode: 0100.
  pushBits(0b0100, 4);
  pushBits(payload.length, spec.version <= 9 ? 8 : 16);
  for (const byte of payload) pushBits(byte, 8);

  const capacityBits = spec.totalDataBytes * 8;
  const terminator = Math.min(4, capacityBits - bits.length);
  pushBits(0, terminator);
  while (bits.length % 8 !== 0) bits.push(0);

  const codewords = new Uint8Array(spec.totalDataBytes);
  let byteIdx = 0;
  for (let i = 0; i < bits.length; i += 8) {
    let byte = 0;
    for (let b = 0; b < 8; b += 1) byte = (byte << 1) | bits[i + b]!;
    codewords[byteIdx++] = byte;
  }
  const padBytes = [0xec, 0x11];
  let padIdx = 0;
  while (byteIdx < spec.totalDataBytes) {
    codewords[byteIdx++] = padBytes[padIdx++ % 2]!;
  }
  return codewords;
}

function interleaveCodewords(data: Uint8Array, spec: VersionSpec): Uint8Array {
  const dataBlocks: Uint8Array[] = [];
  const ecBlocks: Uint8Array[] = [];
  let offset = 0;
  for (const group of spec.blocks) {
    for (let i = 0; i < group.count; i += 1) {
      const slice = data.subarray(offset, offset + group.dataBytes);
      offset += group.dataBytes;
      dataBlocks.push(slice);
      ecBlocks.push(rsRemainder(slice, spec.ecPerBlock));
    }
  }
  const maxDataLen = Math.max(...dataBlocks.map((block) => block.length));
  const totalBytes = data.length + ecBlocks.length * spec.ecPerBlock;
  const out = new Uint8Array(totalBytes);
  let cursor = 0;
  for (let i = 0; i < maxDataLen; i += 1) {
    for (const block of dataBlocks) {
      if (i < block.length) out[cursor++] = block[i]!;
    }
  }
  for (let i = 0; i < spec.ecPerBlock; i += 1) {
    for (const block of ecBlocks) {
      out[cursor++] = block[i]!;
    }
  }
  return out;
}

/** 15-bit format info for ECC level M (00) + mask pattern (0..7). */
function formatInfoBits(mask: number): number {
  const data = (0b00 << 3) | (mask & 0b111);
  let rem = data << 10;
  for (let i = 4; i >= 0; i -= 1) {
    if ((rem >>> (i + 10)) & 1) rem ^= 0x537 << i;
  }
  return ((data << 10) | rem) ^ 0x5412;
}

const MASK_FNS: readonly ((row: number, col: number) => boolean)[] = [
  (r, c) => (r + c) % 2 === 0,
  (r) => r % 2 === 0,
  (_r, c) => c % 3 === 0,
  (r, c) => (r + c) % 3 === 0,
  (r, c) => (Math.floor(r / 2) + Math.floor(c / 3)) % 2 === 0,
  (r, c) => ((r * c) % 2) + ((r * c) % 3) === 0,
  (r, c) => (((r * c) % 2) + ((r * c) % 3)) % 2 === 0,
  (r, c) => (((r + c) % 2) + ((r * c) % 3)) % 2 === 0,
];

function placeFunctionPatterns(spec: VersionSpec): {
  size: number;
  isFunction: boolean[];
  modules: boolean[];
} {
  const size = 17 + spec.version * 4;
  const isFunction = new Array<boolean>(size * size).fill(false);
  const modules = new Array<boolean>(size * size).fill(false);

  const setFn = (r: number, c: number, dark: boolean) => {
    if (r < 0 || r >= size || c < 0 || c >= size) return;
    const idx = r * size + c;
    isFunction[idx] = true;
    modules[idx] = dark;
  };

  // Finder patterns (7x7) + 1-module white separator.
  const drawFinder = (top: number, left: number) => {
    for (let dy = -1; dy <= 7; dy += 1) {
      for (let dx = -1; dx <= 7; dx += 1) {
        const dist = Math.max(Math.abs(dy - 3), Math.abs(dx - 3));
        const dark = dist !== 2 && dist !== 4;
        setFn(top + dy, left + dx, dark);
      }
    }
  };
  drawFinder(0, 0);
  drawFinder(0, size - 7);
  drawFinder(size - 7, 0);

  // Timing patterns along row 6 and col 6.
  for (let i = 8; i < size - 8; i += 1) {
    const dark = i % 2 === 0;
    setFn(6, i, dark);
    setFn(i, 6, dark);
  }

  // Alignment patterns (skip corners overlapping finder patterns).
  for (const r of spec.alignment) {
    for (const c of spec.alignment) {
      const overlapsFinder =
        (r <= 8 && c <= 8) || (r <= 8 && c >= size - 9) || (r >= size - 9 && c <= 8);
      if (overlapsFinder) continue;
      for (let dy = -2; dy <= 2; dy += 1) {
        for (let dx = -2; dx <= 2; dx += 1) {
          const dist = Math.max(Math.abs(dy), Math.abs(dx));
          setFn(r + dy, c + dx, dist !== 1);
        }
      }
    }
  }

  // Reserve format info strips + fixed dark module.
  for (let i = 0; i <= 8; i += 1) {
    if (i !== 6) {
      setFn(8, i, false);
      setFn(i, 8, false);
    }
  }
  for (let i = 0; i < 8; i += 1) setFn(8, size - 1 - i, false);
  for (let i = 0; i < 7; i += 1) setFn(size - 1 - i, 8, false);
  setFn(size - 8, 8, true);

  // Version information blocks (versions 7–10).
  if (spec.versionBits !== undefined) {
    for (let i = 0; i < 18; i += 1) {
      const dark = ((spec.versionBits >>> i) & 1) === 1;
      const a = size - 11 + (i % 3);
      const b = Math.floor(i / 3);
      setFn(a, b, dark);
      setFn(b, a, dark);
    }
  }

  return { size, isFunction, modules };
}

function writeFormatInfo(modules: boolean[], size: number, mask: number): void {
  const bits = formatInfoBits(mask);
  const bit = (i: number) => ((bits >>> i) & 1) === 1;

  // Top-left strip (bit 0 at (0,8) .. bit 14 at (8,0)).
  for (let i = 0; i <= 5; i += 1) modules[8 * size + i] = bit(14 - i);
  modules[8 * size + 7] = bit(8);
  modules[8 * size + 8] = bit(7);
  modules[7 * size + 8] = bit(6);
  for (let i = 0; i <= 5; i += 1) modules[(5 - i) * size + 8] = bit(5 - i);

  // Bottom-left and top-right strips.
  for (let i = 0; i < 7; i += 1) modules[(size - 1 - i) * size + 8] = bit(14 - i);
  for (let i = 0; i < 8; i += 1) modules[8 * size + (size - 8 + i)] = bit(7 - i);
}

function penaltyScore(modules: readonly boolean[], size: number): number {
  let score = 0;

  // Rule 1: runs of 5+ same-color modules in rows and columns.
  const runPenalty = (get: (i: number) => boolean) => {
    let run = 1;
    let prev = get(0);
    for (let i = 1; i < size; i += 1) {
      const cur = get(i);
      if (cur === prev) {
        run += 1;
      } else {
        if (run >= 5) score += 3 + (run - 5);
        prev = cur;
        run = 1;
      }
    }
    if (run >= 5) score += 3 + (run - 5);
  };
  for (let r = 0; r < size; r += 1) {
    runPenalty((c) => modules[r * size + c]!);
    runPenalty((c) => modules[c * size + r]!);
  }

  // Rule 2: 2x2 blocks of identical color.
  for (let r = 0; r < size - 1; r += 1) {
    for (let c = 0; c < size - 1; c += 1) {
      const color = modules[r * size + c]!;
      if (
        modules[r * size + c + 1] === color &&
        modules[(r + 1) * size + c] === color &&
        modules[(r + 1) * size + c + 1] === color
      ) {
        score += 3;
      }
    }
  }

  // Rule 3: finder-like 1:1:3:1:1 patterns with 4-module light margin.
  const matchesFinderLike = (get: (i: number) => boolean, start: number) => {
    const p1 = [true, false, true, true, true, false, true, false, false, false, false];
    const p2 = [false, false, false, false, true, false, true, true, true, false, true];
    let m1 = true;
    let m2 = true;
    for (let k = 0; k < 11; k += 1) {
      const v = get(start + k);
      if (v !== p1[k]) m1 = false;
      if (v !== p2[k]) m2 = false;
    }
    return m1 || m2;
  };
  for (let r = 0; r < size; r += 1) {
    for (let i = 0; i <= size - 11; i += 1) {
      if (matchesFinderLike((c) => modules[r * size + c]!, i)) score += 40;
      if (matchesFinderLike((c) => modules[c * size + r]!, i)) score += 40;
    }
  }

  // Rule 4: dark module balance deviation from 50%.
  let darkCount = 0;
  for (const mod of modules) if (mod) darkCount += 1;
  const pct = (darkCount * 100) / (size * size);
  score += Math.floor(Math.abs(pct - 50) / 5) * 10;

  return score;
}

/** Encodes `text` as a standard ISO 18004 QR Code matrix (Byte mode, ECC Level M). */
export function encodeQrMatrix(text: string): QrMatrix {
  const payload = new TextEncoder().encode(text);
  const spec = selectVersion(payload.length);
  const data = buildDataCodewords(payload, spec);
  const stream = interleaveCodewords(data, spec);
  const { size, isFunction, modules: base } = placeFunctionPatterns(spec);

  // Place data bits in upward/downward two-column zigzag, skipping timing col 6.
  const placed = [...base];
  let bitIndex = 0;
  const totalBits = stream.length * 8;
  let upward = true;
  for (let right = size - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5;
    for (let step = 0; step < size; step += 1) {
      const row = upward ? size - 1 - step : step;
      for (let dx = 0; dx < 2; dx += 1) {
        const col = right - dx;
        const idx = row * size + col;
        if (isFunction[idx]) continue;
        let dark = false;
        if (bitIndex < totalBits) {
          const byte = stream[bitIndex >>> 3]!;
          dark = ((byte >>> (7 - (bitIndex & 7))) & 1) === 1;
          bitIndex += 1;
        }
        placed[idx] = dark;
      }
    }
    upward = !upward;
  }

  // Evaluate all 8 mask patterns and pick the lowest penalty.
  let bestModules = placed;
  let bestPenalty = Number.POSITIVE_INFINITY;
  for (let mask = 0; mask < 8; mask += 1) {
    const fn = MASK_FNS[mask]!;
    const candidate = placed.map((dark, idx) => {
      if (isFunction[idx]) return dark;
      const row = Math.floor(idx / size);
      const col = idx % size;
      return fn(row, col) ? !dark : dark;
    });
    writeFormatInfo(candidate, size, mask);
    const score = penaltyScore(candidate, size);
    if (score < bestPenalty) {
      bestPenalty = score;
      bestModules = candidate;
    }
  }

  return { version: spec.version, size, modules: bestModules };
}

/** Builds a compact SVG path (`M...h1v1h-1z`) for all dark modules with quiet zone. */
export function qrSvgPath(matrix: QrMatrix, quietZone = 4): { viewBoxSize: number; path: string } {
  const { size, modules } = matrix;
  const segments: string[] = [];
  for (let r = 0; r < size; r += 1) {
    let c = 0;
    while (c < size) {
      if (!modules[r * size + c]) {
        c += 1;
        continue;
      }
      const start = c;
      while (c < size && modules[r * size + c]) c += 1;
      const width = c - start;
      segments.push(`M${start + quietZone},${r + quietZone}h${width}v1h-${width}z`);
    }
  }
  return { viewBoxSize: size + quietZone * 2, path: segments.join('') };
}
