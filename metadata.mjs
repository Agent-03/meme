// Token metadata is public JSON linked by the PumpDev launch event's "uri".
// No PumpDev authentication or trading wallet is required.
const metadataHosts = new Set([
  'ipfs.io', 'ipfs.pump.fun', 'cf-ipfs.com', 'gateway.pinata.cloud',
  'pump.mypinata.cloud', 'cloudflare-ipfs.com', 'ipfs.filebase.io',
  'nftstorage.link', 'arweave.net', 'gateway.irys.xyz',
  'pumpdev.io', 'pump.fun'
]);
function safeHttps(value, { metadata = false } = {}) {
  if (typeof value !== 'string' || value.length > 1200) return null;
  const raw = value.trim();
  const normalized = raw.startsWith('ipfs://')
    ? 'https://ipfs.io/ipfs/' + raw.slice(7).replace(/^ipfs\//, '')
    : raw.startsWith('ar://')
      ? 'https://arweave.net/' + raw.slice(5)
      : raw;
  try {
    const url = new URL(normalized);
    const host = url.hostname.toLowerCase();
    if (url.protocol !== 'https:' || url.username || url.password || url.port) return null;
    if (host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local') ||
        host.endsWith('.internal') || /^\d+\.\d+\.\d+\.\d+$/.test(host) ||
        host.startsWith('[')) return null;
    if (metadata && !metadataHosts.has(host)) return null; // Avoid server-side requests to arbitrary URLs.
    return url.href;
  } catch { return null; }
}
function candidates(uri) {
  const primary = safeHttps(uri, {metadata:true});
  if (!primary) return [];
  const result = [primary];
  const match = new URL(primary).pathname.match(/\/ipfs\/([^?#]+)/);
  if (match) for (const host of ['ipfs.io', 'gateway.pinata.cloud', 'ipfs.pump.fun']) {
    const fallback = 'https://' + host + '/ipfs/' + match[1];
    if (!result.includes(fallback)) result.push(fallback);
  }
  return result.slice(0, 3);
}
const str = (v,max) => typeof v === 'string' ? v.slice(0,max) : '';
export function parseTokenMetadata(obj) {
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) throw Error('Invalid JSON object');
  const links = {};
  const social = obj.socials && typeof obj.socials === 'object' ? obj.socials : {};
  for (const [label, field] of Object.entries({
    x: obj.twitter || obj.x || social.twitter || social.x,
    telegram: obj.telegram || social.telegram,
    website: obj.website || social.website
  })) {
    const value = safeHttps(field);
    if (value) links[label] = value.slice(0,500);
  }
  const image = safeHttps(obj.image || obj.image_uri || obj.imageUrl || obj.image_url);
  return {
    name: str(obj.name,80),
    symbol: str(obj.symbol,32),
    description: str(obj.description,900),
    image: image || null,
    links
  };
}
export async function loadTokenMetadata(uri, {fetcher = fetch, timeoutMs = 6500} = {}) {
  const urls = candidates(uri);
  if (!urls.length) throw Error('unsupported metadata URI host or scheme');
  let lastError = 'unknown error';
  for (const url of urls) {
    try {
      const response = await fetcher(url, {
        signal: AbortSignal.timeout(timeoutMs),
        redirect: 'error',
        headers: {Accept:'application/json'}
      });
      if (!response.ok) throw Error('HTTP ' + response.status);
      const length = Number(response.headers?.get?.('content-length') || 0);
      if (length > 100000) throw Error('metadata too large');
      const raw = await response.text();
      if (raw.length > 100000) throw Error('metadata too large');
      return {...parseTokenMetadata(JSON.parse(raw)), metadataSource: url};
    } catch (error) { lastError = String(error?.message || error).slice(0,120); }
  }
  throw Error('metadata request failed: ' + lastError);
}
export const metadataUriAllowed = uri => candidates(uri).length > 0;
