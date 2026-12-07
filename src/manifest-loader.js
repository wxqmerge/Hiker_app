// Injects the PWA manifest link with a subpath-aware absolute href
// (e.g. /sothh-dev/manifest.webmanifest). Lives in a module file rather than
// an inline <script> because the server CSP is script-src 'self'.
//
// The subpath guess (first URL segment) is only valid in production, where
// the app is deployed under /NAME/ and the server's manifest route derives
// the app name from that segment. In dev (Vite) the app lives at the server
// root: SPA routes like /schedule are not subpaths, and guessing would
// request /schedule/manifest.webmanifest - which falls through to
// index.html and makes the browser log a manifest JSON syntax error.
export function manifestHref(pathname, isProd) {
  const match = isProd && String(pathname || '').match(/^\/([^/]+)/);
  const base = match ? '/' + match[1] : '';
  return base + '/manifest.webmanifest';
}

const link = document.createElement('link');
link.rel = 'manifest';
link.href = manifestHref(window.location.pathname, import.meta.env.PROD);
document.head.appendChild(link);
