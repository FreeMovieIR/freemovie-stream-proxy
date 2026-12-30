import test from 'node:test';
import assert from 'node:assert/strict';
import { handleRequest, isBlockedHostname, validateTargetUrl } from '../src/index.js';

const ENV = { ALLOWED_ORIGINS: 'https://freemovieir.github.io' };

test('health endpoint returns ok', async () => {
  const res = await handleRequest(new Request('https://proxy.example/health'), ENV);
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.ok, true);
  assert.equal(body.service, 'freemovie-stream-proxy');
});

test('blocks SSRF internal and private hostnames', () => {
  for (const host of ['localhost', '127.0.0.1', '10.0.0.1', '172.16.5.4', '192.168.1.1', '169.254.169.254', '[::1]', '[::ffff:127.0.0.1]']) {
    assert.equal(isBlockedHostname(host), true, `expected ${host} to be blocked`);
  }
  assert.equal(isBlockedHostname('dl1.downlaodha.net'), false);
});

test('validateTargetUrl allows http/https and rejects others', () => {
  assert.equal(validateTargetUrl('http://dl1.downlaodha.net/a.mkv').ok, true);
  assert.equal(validateTargetUrl('https://cdn.example.com/v.mp4').ok, true);
  assert.equal(validateTargetUrl('file:///etc/passwd').ok, false);
  assert.equal(validateTargetUrl('http://user:pass@example.com/v.mp4').ok, false);
  assert.equal(validateTargetUrl('http://127.0.0.1/secret').ok, false);
});

test('rejects disallowed Origin on /proxy', async () => {
  const req = new Request('https://proxy.example/proxy?url=http%3A%2F%2Fexample.com%2Fv.mp4', {
    headers: { Origin: 'https://evil.example' }
  });
  const res = await handleRequest(req, ENV);
  assert.equal(res.status, 403);
});

test('proxies Range requests with 206, CORS, and MIME type normalization', async () => {
  let capturedHeaders;
  const mockFetch = async (url, init) => {
    capturedHeaders = init.headers;
    return new Response('chunk-bytes', {
      status: 206,
      headers: {
        'Content-Type': 'application/octet-stream',
        'Content-Range': 'bytes 0-10/100',
        'Content-Length': '11',
        'Accept-Ranges': 'bytes',
        'Set-Cookie': 'secret=1'
      }
    });
  };

  const req = new Request(
    'https://proxy.example/proxy?url=http%3A%2F%2Fdl1.downlaodha.net%2Fmovie.mkv',
    {
      headers: {
        Origin: 'https://freemovieir.github.io',
        Range: 'bytes=0-10'
      }
    }
  );
  const res = await handleRequest(req, ENV, mockFetch);
  assert.equal(res.status, 206);
  assert.equal(capturedHeaders.get('Range'), 'bytes=0-10');
  assert.equal(res.headers.get('Access-Control-Allow-Origin'), 'https://freemovieir.github.io');
  assert.equal(res.headers.get('Content-Type'), 'video/x-matroska');
  assert.equal(res.headers.get('Content-Range'), 'bytes 0-10/100');
  assert.equal(res.headers.get('Set-Cookie'), null);
  assert.equal(await res.text(), 'chunk-bytes');
});

test('follows valid redirect and blocks redirect to private IP', async () => {
  const safeFetch = async (url) => {
    if (url.includes('dl1.downlaodhaa.net')) {
      return new Response(null, {
        status: 301,
        headers: { Location: 'http://dl1.downlaodha.net/movie.mp4' }
      });
    }
    return new Response('ok', { status: 200 });
  };
  const okRes = await handleRequest(
    new Request('https://proxy.example/proxy?url=http%3A%2F%2Fdl1.downlaodhaa.net%2Fmovie.mp4'),
    ENV,
    safeFetch
  );
  assert.equal(okRes.status, 200);

  const ssrfFetch = async () => new Response(null, {
    status: 302,
    headers: { Location: 'http://169.254.169.254/latest/meta-data/' }
  });
  const blockedRes = await handleRequest(
    new Request('https://proxy.example/proxy?url=http%3A%2F%2Fpublic.example.com%2Fv.mp4'),
    ENV,
    ssrfFetch
  );
  assert.equal(blockedRes.status, 403);
});
