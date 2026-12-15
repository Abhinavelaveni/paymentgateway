/** Accepts only a base64 JPEG or PNG whose bytes match its declared type. */
export function parseImageDataUrl(value) {
  const match = /^data:(image\/(?:jpeg|png));base64,([A-Za-z0-9+/]+={0,2})$/.exec(String(value || ''));
  if (!match) return null;
  const signature = Buffer.from(match[2].slice(0, 16), 'base64').toString('hex');
  return signature.startsWith(match[1] === 'image/png' ? '89504e47' : 'ffd8ff') ? { mime: match[1], base64: match[2] } : null;
}
