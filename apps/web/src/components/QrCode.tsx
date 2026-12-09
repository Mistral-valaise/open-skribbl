import { useMemo } from 'react';
import { encodeQrMatrix, qrSvgPath } from './qrMatrix.js';

interface QrCodeProps {
  /** Exact URL to encode locally; must never include passwords or session tokens. */
  value: string;
  label: string;
  size?: number;
  className?: string;
}

/**
 * 100% locally rendered SVG QR code (spec 013, AC-013-12).
 * Makes zero network requests and uses design tokens (`bg-paper`, `text-ink`).
 */
export function QrCode({ value, label, size = 120, className }: QrCodeProps) {
  const { viewBoxSize, path } = useMemo(() => qrSvgPath(encodeQrMatrix(value)), [value]);
  return (
    <svg
      data-testid="invite-qr"
      role="img"
      aria-label={label}
      width={size}
      height={size}
      viewBox={`0 0 ${viewBoxSize} ${viewBoxSize}`}
      shapeRendering="crispEdges"
      className={className ?? 'shrink-0 rounded-md border border-line bg-paper text-ink'}
    >
      <rect width={viewBoxSize} height={viewBoxSize} fill="currentColor" opacity={0} />
      <path d={path} fill="currentColor" />
    </svg>
  );
}
