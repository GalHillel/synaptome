// Decides where to send the user after login (the `?next=` parameter).

// Whitespace (incl. Unicode spaces), ASCII control characters and backslashes are all
// stripped or reinterpreted by browsers in ways that can turn a path into another origin.
const UNSAFE_CHARS = /[\s\u0000-\u001f\u007f\\]/;

/**
 * @param {unknown} input  value of the `next` query parameter
 * @param {{ allowedHosts?: string[], fallback?: string }} [options]
 * @returns {string} value for the Location header
 */
export function safeRedirectTarget(input, { allowedHosts = [], fallback = '/' } = {}) {
  if (typeof input !== 'string' || input.length === 0) return fallback;
  if (UNSAFE_CHARS.test(input)) return fallback;

  if (input.startsWith('/')) {
    if (input.startsWith('//')) return fallback;
    let decoded;
    try {
      decoded = decodeURIComponent(input);
    } catch {
      return fallback;
    }
    if (decoded.startsWith('//') || decoded.includes('\\')) return fallback;
    return input;
  }

  let url;
  try {
    url = new URL(input);
  } catch {
    return fallback;
  }
  if (url.protocol !== 'https:') return fallback;
  if (url.username !== '' || url.password !== '') return fallback;
  if (url.port !== '') return fallback; // the parser drops the default port 443
  const host = url.hostname.toLowerCase().replace(/\.$/, '');
  const allowed = new Set(allowedHosts.map((h) => String(h).toLowerCase()));
  if (!allowed.has(host)) return fallback;
  return url.href;
}
