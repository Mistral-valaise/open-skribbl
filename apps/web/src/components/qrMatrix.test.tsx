import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { inviteLink } from '../features/lobby/inviteLink.js';
import { QrCode } from './QrCode.js';
import { encodeQrMatrix, qrSvgPath } from './qrMatrix.js';

describe('QR matrix & QrCode (spec 013)', () => {
  it('AC-013-12: encodes valid ISO 18004 matrices locally across versions 1..10 with finder and timing patterns', () => {
    const shortUrl = 'http://localhost:3000/r/ABC234';
    const matrix = encodeQrMatrix(shortUrl);
    expect(matrix.version).toBeGreaterThanOrEqual(2);
    expect(matrix.version).toBeLessThanOrEqual(10);
    expect(matrix.size).toBe(17 + matrix.version * 4);
    expect(matrix.modules).toHaveLength(matrix.size * matrix.size);

    const at = (r: number, c: number) => matrix.modules[r * matrix.size + c];
    // Top-left, top-right, bottom-left 7x7 finder pattern corners and centers are dark.
    for (const [top, left] of [
      [0, 0],
      [0, matrix.size - 7],
      [matrix.size - 7, 0],
    ] as const) {
      expect(at(top, left)).toBe(true);
      expect(at(top + 3, left + 3)).toBe(true);
      expect(at(top + 1, left + 1)).toBe(false);
    }
    // Timing pattern alternates along row 6 and col 6.
    for (let i = 8; i < matrix.size - 8; i += 1) {
      expect(at(6, i)).toBe(i % 2 === 0);
      expect(at(i, 6)).toBe(i % 2 === 0);
    }
    // Dark module at (size - 8, 8).
    expect(at(matrix.size - 8, 8)).toBe(true);

    // Deterministic output for identical input.
    expect(encodeQrMatrix(shortUrl)).toEqual(matrix);

    // Longer URLs select higher versions (including version 7+ with version bits).
    const longUrl = `https://kritzel.example.org/play/${'a'.repeat(115)}/r/ABC234`;
    const high = encodeQrMatrix(longUrl);
    expect(high.version).toBeGreaterThanOrEqual(7);
    expect(high.size).toBe(17 + high.version * 4);

    // Payload exceeding version 10 throws RangeError.
    expect(() => encodeQrMatrix('x'.repeat(250))).toThrow(RangeError);
  });

  it('AC-013-12: renders inline SVG QR code with quiet zone and zero external URLs or secrets', () => {
    const link = inviteLink('https://play.example.org', 'ABC234');
    expect(link).toBe('https://play.example.org/r/ABC234');
    expect(link).not.toContain('password');
    expect(link).not.toContain('token');

    const matrix = encodeQrMatrix(link);
    const { viewBoxSize, path } = qrSvgPath(matrix, 4);
    expect(viewBoxSize).toBe(matrix.size + 8);
    expect(path.startsWith('M')).toBe(true);

    const html = renderToStaticMarkup(<QrCode value={link} label="QR for ABC234" />);
    expect(html).toContain('data-testid="invite-qr"');
    expect(html).toContain('<svg');
    expect(html).toContain('<path');
    expect(html).not.toContain('<img');
    expect(html).not.toContain('http://');
    expect(html).not.toContain('https://');
  });
});
