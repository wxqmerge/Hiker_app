import { describe, it, expect } from 'vitest';
import { readFileSync, existsSync } from 'fs';
import { resolve, dirname } from 'path';
import { fileURLToPath } from 'url';
import { manifestHref } from '../manifest-loader';

const __dirname = dirname(fileURLToPath(import.meta.url));
const projectRoot = resolve(__dirname, '..', '..');
const publicDir = resolve(projectRoot, 'public');

describe('PWA', () => {
  it('manifest is served dynamically from server with required installability fields', () => {
    // Manifest is now served by Express, not a static file
    const serverCode = readFileSync(resolve(projectRoot, 'server', 'src', 'index.ts'), 'utf-8');
    expect(serverCode).toContain('manifest');
    expect(serverCode).toContain('webmanifest');
    expect(serverCode).toContain("application/manifest+json");
    expect(serverCode).toContain("x-app-name");
    expect(serverCode).toContain("start_url");
    expect(serverCode).toContain("display");
    // Verify icon sizes
    expect(serverCode).toContain('192x192');
    expect(serverCode).toContain('512x512');
    expect(serverCode).toContain('maskable');
  });

  it('service worker exists and contains the expected caching logic', () => {
    const sw = readFileSync(resolve(publicDir, 'sw.js'), 'utf-8');
    expect(sw).toContain('hiker-shell-');
    expect(sw).toContain('hiker-api-');
    expect(sw).toContain('hiker-weather-');
    expect(sw).toContain('skipWaiting');
    expect(sw).toContain('clients.claim');
    expect(sw).toContain('/api/schedule');
    expect(sw).toContain('NO_CACHE_API');
    expect(sw).toContain('/api/data/export-zip');
    expect(sw).toContain('/api/data/export-changes-zip');
    expect(sw).toContain('/api/schedule/history');
    // Tides are fetched through the same-origin /api/tide-proxy, so the SW
    // must not hold a tide-host branch.
    expect(sw).not.toContain('api.tidesandcurrents.noaa.gov');
    expect(sw).toContain('api.weather.gov');
  });

  it('service worker invalidates cached API reads after data writes', () => {
    const sw = readFileSync(resolve(publicDir, 'sw.js'), 'utf-8');
    expect(sw).toContain('invalidateDataCache');
    expect(sw).toContain('isDataWrite');
    expect(sw).toContain("'/api/data'");
    expect(sw).toContain("'/api/trails'");
  });

  it('icons exist and are valid PNGs at the expected sizes', () => {
    for (const size of [192, 512]) {
      const iconPath = resolve(publicDir, 'icons', `icon-${size}.png`);
      expect(existsSync(iconPath)).toBe(true);
      const buf = readFileSync(iconPath);
      expect(buf.slice(0, 8).toString('hex')).toBe('89504e470d0a1a0a');
      expect(buf.readUInt32BE(16)).toBe(size);
      expect(buf.readUInt32BE(20)).toBe(size);
    }
  });

  it('index.html references the manifest, theme color, and iOS meta tags', () => {
    const html = readFileSync(resolve(projectRoot, 'index.html'), 'utf-8');
    // The manifest link is injected by a module file: the server CSP
    // (script-src 'self') forbids the inline script that used to do this.
    expect(html).toContain('manifest-loader');
    const loader = readFileSync(resolve(projectRoot, 'src', 'manifest-loader.js'), 'utf-8');
    expect(loader).toContain('manifest.webmanifest');
    expect(html).toContain('theme-color');
    expect(html).toContain('apple-mobile-web-app-capable');
    expect(html).toContain('apple-touch-icon');
  });

  it('manifest href stays at the root on dev SPA routes but keeps the prod subpath guess', () => {
    // Dev (Vite): the app lives at the server root - SPA routes like
    // /schedule are not subpaths, and guessing would request
    // /schedule/manifest.webmanifest, which falls through to index.html
    // and makes the browser log a manifest JSON syntax error.
    expect(manifestHref('/schedule', false)).toBe('/manifest.webmanifest');
    expect(manifestHref('/sothh-app/schedule', false)).toBe('/manifest.webmanifest');
    expect(manifestHref('/', false)).toBe('/manifest.webmanifest');
    // Prod: deployed under /NAME/ - the server's manifest route derives the
    // app name from that first segment.
    expect(manifestHref('/sothh-app/schedule', true)).toBe('/sothh-app/manifest.webmanifest');
    expect(manifestHref('/ramblers-dev/', true)).toBe('/ramblers-dev/manifest.webmanifest');
    expect(manifestHref('/', true)).toBe('/manifest.webmanifest');
  });

  it('main.jsx registers the service worker in production only', () => {
    const main = readFileSync(resolve(projectRoot, 'src', 'main.jsx'), 'utf-8');
    expect(main).toContain("import.meta.env.PROD");
    expect(main).toContain('serviceWorker');
    expect(main).toContain('sw.js');
    expect(main).toContain('BASE_URL');
  });
});
