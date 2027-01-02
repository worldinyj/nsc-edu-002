// QR SVG 생성 (joinUrl). 의존성: qrcode 1.5.4
import QRCode from 'qrcode';

const cache = new Map();

export async function qrSvg(text) {
  const hit = cache.get(text);
  if (hit) return hit;
  const svg = await QRCode.toString(text, {
    type: 'svg',
    errorCorrectionLevel: 'M',
    margin: 2,
    color: { dark: '#0F172A', light: '#FFFFFF' },
  });
  if (cache.size > 500) cache.clear();
  cache.set(text, svg);
  return svg;
}
