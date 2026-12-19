import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

interface IVercelHeader {
  key: string;
  value: string;
}

interface IVercelHeaderRule {
  source: string;
  headers: IVercelHeader[];
}

interface IVercelRedirectRule {
  source: string;
  destination: string;
  permanent?: boolean;
}

interface IVercelConfig {
  headers?: IVercelHeaderRule[];
  redirects?: IVercelRedirectRule[];
  ignoreCommand?: string;
}

const REPO_ROOT = resolve(__dirname, '../../../..');

function readVercelConfig(): IVercelConfig {
  return JSON.parse(
    readFileSync(resolve(REPO_ROOT, 'vercel.json'), 'utf8')
  ) as IVercelConfig;
}

function headersForSource(
  config: IVercelConfig,
  source: string
): Record<string, string> {
  const rule = (config.headers ?? []).find(entry => entry.source === source);
  expect(rule).toBeDefined();
  const map: Record<string, string> = {};
  for (const header of rule?.headers ?? []) {
    map[header.key] = header.value;
  }
  return map;
}

function matchesRedirectSource(source: string, targetPath: string): boolean {
  if (source === targetPath) {
    return true;
  }
  const regexPattern = source
    .replace(/:[^/()]+\*/g, '.*')
    .replace(/:[^/()]+\+/g, '.+')
    .replace(/:[^/()]+/g, '[^/]+');
  try {
    return new RegExp(`^${regexPattern}$`).test(targetPath);
  } catch {
    return false;
  }
}

describe('vercel.json hosting configuration', () => {
  it('preserves COOP/COEP, service worker, HTML/config no-cache headers, and ignoreCommand', () => {
    const config = readVercelConfig();

    expect(headersForSource(config, '/(.*)')).toEqual({
      'Cross-Origin-Opener-Policy': 'same-origin',
      'Cross-Origin-Embedder-Policy': 'credentialless'
    });

    expect(headersForSource(config, '/service-worker.js')).toEqual({
      'Cache-Control': 'no-cache, no-store, must-revalidate',
      'Service-Worker-Allowed': '/'
    });

    expect(headersForSource(config, '/(.*\\.html)')).toEqual({
      'Cache-Control': 'no-cache, no-store, must-revalidate'
    });

    expect(headersForSource(config, '/jupyter-lite.json')).toEqual({
      'Cache-Control': 'no-cache, no-store, must-revalidate'
    });

    expect(config.ignoreCommand).toBe(
      'case "$VERCEL_GIT_COMMIT_REF" in main|preview/*) exit 1 ;; *) exit 0 ;; esac'
    );
  });

  it('contains no redirect matching /lab, /lab/, or /lab/index.html', () => {
    const config = readVercelConfig();
    const redirects = config.redirects ?? [];
    const protectedPaths = ['/lab', '/lab/', '/lab/index.html'];

    for (const rule of redirects) {
      for (const path of protectedPaths) {
        expect(matchesRedirectSource(rule.source, path)).toBe(false);
      }
    }
  });
});

describe('site/index.html landing page CTAs', () => {
  it('gives every ./lab/index.html href an explicit path query parameter', () => {
    const html = readFileSync(resolve(REPO_ROOT, 'site/index.html'), 'utf8');
    const hrefRegex = /href=(?:"([^"]+)"|'([^']+)')/g;
    const hrefMatches: string[] = [];
    let match = hrefRegex.exec(html);
    while (match !== null) {
      hrefMatches.push(match[1] ?? match[2] ?? '');
      match = hrefRegex.exec(html);
    }

    const labHrefs = hrefMatches.filter(href =>
      /(?:^|\/)lab(?:\/index\.html)?(?:[?#]|$)/.test(href)
    );
    expect(labHrefs.length).toBeGreaterThan(0);

    for (const rawHref of labHrefs) {
      const decoded = rawHref.replace(/&amp;/g, '&');
      const parsed = new URL(decoded, 'https://example.test/');
      expect(parsed.pathname).toBe('/lab/index.html');

      const notebookPath = parsed.searchParams.get('path');
      expect(notebookPath).toBeTruthy();
      expect(notebookPath?.trim()).toBe(notebookPath);
    }
  });
});
