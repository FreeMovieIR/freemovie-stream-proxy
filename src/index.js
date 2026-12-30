const MAX_REDIRECTS = 5;
const ALLOWED_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);
const DEFAULT_ALLOWED_ORIGINS = [
  'https://freemovieir.github.io',
  'http://127.0.0.1:8080',
  'http://localhost:8080'
];

const FORWARDED_RESPONSE_HEADERS = [
  'accept-ranges',
  'cache-control',
  'content-disposition',
  'content-length',
  'content-range',
  'content-type',
  'etag',
  'last-modified'
];

function parseAllowedOrigins(env) {
  const raw = env?.ALLOWED_ORIGINS;
  if (!raw || typeof raw !== 'string') return DEFAULT_ALLOWED_ORIGINS;
  return raw
    .split(',')
    .map(s => s.trim())
    .filter(Boolean);
}

function resolveCorsOrigin(request, env) {
  const origin = request.headers.get('Origin');
  const allowed = parseAllowedOrigins(env);
  if (!origin) {
    // Allow direct <video src="..."> requests that do not send Origin header,
    // while still checking Referer if present.
    const referer = request.headers.get('Referer');
    if (!referer) return allowed[0] || '*';
    try {
      const refOrigin = new URL(referer).origin;
      return allowed.includes(refOrigin) ? refOrigin : null;
    } catch {
      return null;
    }
  }
  return allowed.includes(origin) ? origin : null;
}

function withCors(headers, allowedOrigin) {
  const out = new Headers(headers);
  if (allowedOrigin) {
    out.set('Access-Control-Allow-Origin', allowedOrigin);
    out.set('Vary', 'Origin');
  }
  out.set('Access-Control-Allow-Methods', 'GET, HEAD, OPTIONS');
  out.set('Access-Control-Allow-Headers', 'Range, Content-Type');
  out.set('Access-Control-Expose-Headers', 'Accept-Ranges, Content-Length, Content-Range, Content-Type, ETag');
  return out;
}

export function isBlockedHostname(hostname) {
  const host = String(hostname || '').toLowerCase().replace(/^\[|\]$/g, '');
  if (!host) return true;
  if (host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local') || host.endsWith('.internal')) {
    return true;
  }
  if (host === '0.0.0.0' || host === '::' || host === '::1' || host.startsWith('fe80:') || host.startsWith('fc') || host.startsWith('fd')) {
    return true;
  }
  // IPv4-mapped IPv6 addresses
  if (host.startsWith('::ffff:')) {
    return isBlockedHostname(host.slice(7));
  }
  const ipv4 = host.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (ipv4) {
    const [a, b] = [Number(ipv4[1]), Number(ipv4[2])];
    if (a === 0 || a === 10 || a === 127) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 100 && b >= 64 && b <= 127) return true;
    if (a >= 224) return true;
  }
  return false;
}

export function validateTargetUrl(raw) {
  let parsed;
  try {
    parsed = new URL(String(raw || ''));
  } catch {
    return { ok: false, error: 'Invalid target URL' };
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return { ok: false, error: 'Only http and https URLs are allowed' };
  }
  if (parsed.username || parsed.password) {
    return { ok: false, error: 'Embedded credentials are not allowed' };
  }
  if (isBlockedHostname(parsed.hostname)) {
    return { ok: false, error: 'Target host is blocked' };
  }
  return { ok: true, url: parsed };
}

function guessContentType(pathname, upstreamType) {
  const lower = String(pathname || '').toLowerCase();
  if (upstreamType && upstreamType !== 'application/octet-stream') {
    return upstreamType;
  }
  if (lower.endsWith('.mp4') || lower.endsWith('.m4v')) return 'video/mp4';
  if (lower.endsWith('.webm')) return 'video/webm';
  if (lower.endsWith('.mkv')) return 'video/x-matroska';
  if (lower.endsWith('.m3u8')) return 'application/vnd.apple.mpegurl';
  if (lower.endsWith('.ts')) return 'video/mp2t';
  if (lower.endsWith('.vtt')) return 'text/vtt; charset=utf-8';
  return upstreamType || 'application/octet-stream';
}

function jsonResponse(body, status, corsOrigin) {
  const headers = withCors({ 'Content-Type': 'application/json; charset=utf-8' }, corsOrigin);
  return new Response(JSON.stringify(body), { status, headers });
}

async function fetchWithValidatedRedirects(initialUrl, method, rangeHeader, fetchImpl) {
  let current = initialUrl;
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    const reqHeaders = new Headers();
    if (rangeHeader) reqHeaders.set('Range', rangeHeader);
    reqHeaders.set('User-Agent', 'Mozilla/5.0 (compatible; FreeMovieStreamProxy/1.0)');

    const res = await fetchImpl(current.href, {
      method,
      headers: reqHeaders,
      redirect: 'manual'
    });

    if ([301, 302, 303, 307, 308].includes(res.status)) {
      const location = res.headers.get('Location');
      if (!location) {
        return { error: 'Upstream redirect missing Location header', status: 502 };
      }
      if (hop === MAX_REDIRECTS) {
        return { error: 'Too many redirects', status: 502 };
      }
      let nextUrl;
      try {
        nextUrl = new URL(location, current.href).href;
      } catch {
        return { error: 'Invalid redirect Location URL', status: 502 };
      }
      const check = validateTargetUrl(nextUrl);
      if (!check.ok) {
        return { error: `Blocked redirect: ${check.error}`, status: 403 };
      }
      current = check.url;
      continue;
    }

    return { response: res, finalUrl: current };
  }
  return { error: 'Too many redirects', status: 502 };
}

export async function handleRequest(request, env = {}, fetchImpl = fetch) {
  if (!ALLOWED_METHODS.has(request.method)) {
    return jsonResponse({ error: 'Method not allowed' }, 405, null);
  }

  const reqUrl = new URL(request.url);
  const corsOrigin = resolveCorsOrigin(request, env);

  if (request.method === 'OPTIONS') {
    if (!corsOrigin) {
      return new Response('Forbidden origin', { status: 403 });
    }
    return new Response(null, {
      status: 204,
      headers: withCors({}, corsOrigin)
    });
  }

  if (reqUrl.pathname === '/' || reqUrl.pathname === '/health') {
    return jsonResponse(
      {
        ok: true,
        service: 'freemovie-stream-proxy',
        usage: '/proxy?url=<http-or-https-video-url>'
      },
      200,
      corsOrigin
    );
  }

  if (reqUrl.pathname !== '/proxy') {
    return jsonResponse({ error: 'Not found' }, 404, corsOrigin);
  }

  if (!corsOrigin) {
    return jsonResponse({ error: 'Origin not allowed' }, 403, null);
  }

  const rawTarget = reqUrl.searchParams.get('url');
  if (!rawTarget) {
    return jsonResponse({ error: 'Missing url query parameter' }, 400, corsOrigin);
  }

  const check = validateTargetUrl(rawTarget);
  if (!check.ok) {
    return jsonResponse({ error: check.error }, 400, corsOrigin);
  }

  const rangeHeader = request.headers.get('Range');
  const start = Date.now();
  try {
    const result = await fetchWithValidatedRedirects(check.url, request.method, rangeHeader, fetchImpl);
    if (result.error) {
      console.log(JSON.stringify({ event: 'proxy_error', status: result.status, reason: result.error, host: check.url.hostname }));
      return jsonResponse({ error: result.error }, result.status, corsOrigin);
    }

    const upstream = result.response;
    const outHeaders = withCors({}, corsOrigin);
    for (const h of FORWARDED_RESPONSE_HEADERS) {
      const val = upstream.headers.get(h);
      if (val) outHeaders.set(h, val);
    }
    const contentType = guessContentType(result.finalUrl.pathname, upstream.headers.get('Content-Type'));
    outHeaders.set('Content-Type', contentType);
    if (!outHeaders.has('Accept-Ranges')) {
      outHeaders.set('Accept-Ranges', 'bytes');
    }

    console.log(JSON.stringify({
      event: 'proxy_ok',
      status: upstream.status,
      host: result.finalUrl.hostname,
      range: Boolean(rangeHeader),
      ms: Date.now() - start
    }));

    return new Response(request.method === 'HEAD' ? null : upstream.body, {
      status: upstream.status,
      statusText: upstream.statusText,
      headers: outHeaders
    });
  } catch (err) {
    console.log(JSON.stringify({ event: 'proxy_exception', host: check.url.hostname, message: err?.message || String(err) }));
    return jsonResponse({ error: 'Upstream fetch failed' }, 502, corsOrigin);
  }
}

export default {
  fetch(request, env) {
    return handleRequest(request, env, fetch);
  }
};
