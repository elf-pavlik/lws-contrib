// Cloudflare Worker for content negotiation.
//
// HTML comes from the Astro build, bound as the ASSETS static-assets binding
// (see wrangler.toml, which sets run_worker_first = true so every request
// reaches this script). HTML and RDF are negotiated for / and each record slug
// through the Accept header, serving internal RDF assets from /rdf/:
//   /                          -> /rdf/graph.{jsonld,ttl}
//   /<record-slug>             -> /rdf/<record-slug>.{jsonld,ttl}
// The /rdf/ assets are not public routes; direct requests return 404.
// Canonical URLs are https://w3id.org/lws/<record-uuid>, 303-redirected here by
// w3id. Topic IDs (implementations, specifications, languages, persons)
// 303-redirect to their catalog record (worker/redirects.js).
import topicRedirects from './redirects.js';

const RDF_TYPES = {
  jsonld: { ext: 'jsonld', contentType: 'application/ld+json; charset=utf-8' },
  turtle: { ext: 'ttl', contentType: 'text/turtle; charset=utf-8' },
};

function parseAccept(header) {
  if (!header || !header.trim()) return [{ range: '*/*', q: 1, index: 0 }];
  const ranges = [];
  header.split(',').forEach((part, index) => {
    const pieces = part.split(';').map((piece) => piece.trim()).filter(Boolean);
    if (!pieces.length) return;
    const range = pieces[0].toLowerCase();
    const [type, subtype] = range.split('/');
    if (!type || !subtype) return;
    let q = 1;
    for (const piece of pieces.slice(1)) {
      const [key, value] = piece.split('=');
      if (key && key.trim().toLowerCase() === 'q') {
        const parsed = Number.parseFloat((value || '').trim());
        q = Number.isFinite(parsed) ? parsed : 0;
      }
    }
    if (q > 0) ranges.push({ range, type, subtype, q, index });
  });
  ranges.sort((a, b) => b.q - a.q || a.index - b.index);
  return ranges;
}

function negotiate(acceptHeader) {
  const ranges = parseAccept(acceptHeader);
  if (!ranges.length) return null;
  // Preference order within one Accept range.
  const supported = [
    { name: 'html', types: ['text/html', 'application/xhtml+xml'] },
    { name: 'jsonld', types: ['application/ld+json'] },
    { name: 'turtle', types: ['text/turtle', 'application/x-turtle'] },
  ];
  for (const range of ranges) {
    if (range.range === '*/*') return 'html';
    for (const candidate of supported) {
      for (const mediaType of candidate.types) {
        const [type, subtype] = mediaType.split('/');
        if (range.type === type && (range.subtype === '*' || range.subtype === subtype)) {
          return candidate.name;
        }
      }
    }
  }
  return null;
}

function rdfCandidate(pathname, ext) {
  if (pathname === '/') return `/rdf/graph.${ext}`;
  if (
    pathname.startsWith('/rdf/') ||
    pathname.startsWith('/_astro/') ||
    pathname.startsWith('/pagefind/')
  ) {
    return null;
  }
  const clean = pathname.replace(/\/index\.html$/, '').replace(/\/+$/, '');
  if (!clean) return null;
  const lastSegment = clean.split('/').pop() || '';
  if (lastSegment.includes('.')) return null; // static file, e.g. favicon.svg
  return `/rdf${clean}.${ext}`;
}

function appendVary(headers, value) {
  const current = headers.get('Vary');
  if (!current) {
    headers.set('Vary', value);
    return;
  }
  const tokens = current.split(',').map((token) => token.trim().toLowerCase());
  if (!tokens.includes(value.toLowerCase())) headers.set('Vary', `${current}, ${value}`);
}

function addLink(headers, pathname) {
  if (pathname === '/') {
    headers.set('Link', '<https://w3id.org/lws/>; rel="canonical"');
    return;
  }
  const clean = pathname.replace(/\/index\.html$/, '').replace(/\/+$/, '');
  if (clean) headers.set('Link', `<https://w3id.org/lws${clean}>; rel="canonical"`);
}

async function fetchAsset(request, env, pathname, contentType) {
  const url = new URL(request.url);
  url.pathname = pathname;
  url.search = '';
  const asset = await env.ASSETS.fetch(
    new Request(url.toString(), {
      method: request.method === 'HEAD' ? 'HEAD' : 'GET',
      headers: request.headers,
    }),
  );
  if (!asset.ok) return null;
  const headers = new Headers(asset.headers);
  headers.set('Content-Type', contentType);
  appendVary(headers, 'Accept');
  return new Response(request.method === 'HEAD' ? null : asset.body, {
    status: asset.status,
    statusText: asset.statusText,
    headers,
  });
}

export default {
  async fetch(request, env) {
    if (request.method !== 'GET' && request.method !== 'HEAD') {
      return env.ASSETS.fetch(request);
    }

    const url = new URL(request.url);
    const pathname = url.pathname;

    if (pathname === '/rdf' || pathname.startsWith('/rdf/')) {
      return new Response(request.method === 'HEAD' ? null : 'Not Found\n', {
        status: 404,
        headers: {
          'Content-Type': 'text/plain; charset=utf-8',
          Vary: 'Accept',
        },
      });
    }

    const cleanPath = pathname.replace(/\/index\.html$/, '').replace(/\/+$/, '');
    const slug = cleanPath.startsWith('/') ? cleanPath.slice(1) : cleanPath;
    const recordSlug = topicRedirects[slug];
    if (recordSlug) {
      return new Response(null, {
        status: 303,
        headers: {
          Location: `/${recordSlug}${url.search}`,
          Vary: 'Accept',
        },
      });
    }

    const desired = negotiate(request.headers.get('Accept'));

    if (desired === 'jsonld' || desired === 'turtle') {
      const representation = RDF_TYPES[desired];
      const candidate = rdfCandidate(pathname, representation.ext);
      if (candidate) {
        const response = await fetchAsset(request, env, candidate, representation.contentType);
        if (response) {
          addLink(response.headers, pathname);
          return response;
        }
      }
    }

    if (desired === null && rdfCandidate(pathname, RDF_TYPES.turtle.ext)) {
      const headers = new Headers({
        'Content-Type': 'text/plain; charset=utf-8',
        Vary: 'Accept',
      });
      addLink(headers, pathname);
      return new Response(
        'Not Acceptable. Available representations: text/html, application/ld+json, text/turtle.\n',
        { status: 406, headers },
      );
    }

    const response = await env.ASSETS.fetch(request);
    if (desired === 'html' && rdfCandidate(pathname, RDF_TYPES.turtle.ext)) {
      const headers = new Headers(response.headers);
      appendVary(headers, 'Accept');
      addLink(headers, pathname);
      return new Response(response.body, {
        status: response.status,
        statusText: response.statusText,
        headers,
      });
    }
    return response;
  },
};
