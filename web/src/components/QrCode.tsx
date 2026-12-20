import { useMemo } from 'react';
import QRCode from 'qrcode';

/**
 * A QR code drawn as crisp SVG squares (prints sharp at any size, works offline).
 * It holds the item's barcode number, so a phone camera or a 2D scanner types the same
 * digits as the barcode and billing finds the item the same way.
 */
export function QrCode({ value, size = 96, label }: { value: string; size?: number; label?: string }) {
  const matrix = useMemo(() => {
    try {
      const qr = QRCode.create(value, { errorCorrectionLevel: 'M' });
      return { n: qr.modules.size, data: qr.modules.data as Uint8Array | boolean[] };
    } catch {
      return null;
    }
  }, [value]);
  if (!value || !matrix) return <span className="warn-text small">Cannot make a QR code</span>;
  const quiet = 2; // white border so scanners lock on
  const dim = matrix.n + quiet * 2;
  let path = '';
  for (let r = 0; r < matrix.n; r++) {
    for (let c = 0; c < matrix.n; c++) {
      if (matrix.data[r * matrix.n + c]) path += `M${c + quiet} ${r + quiet}h1v1h-1z`;
    }
  }
  return (
    <svg className="qr" width={size} height={size} viewBox={`0 0 ${dim} ${dim}`} role="img" aria-label={label ?? `QR code ${value}`} shapeRendering="crispEdges">
      <rect width={dim} height={dim} fill="#fff" />
      <path d={path} fill="#000" />
    </svg>
  );
}
