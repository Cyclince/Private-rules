import { describe, expect, it, vi } from 'vitest';
import { checkGeoSources } from '../../src/application/settings';

describe('geo source reachability checks (design r3 §5.5.2)', () => {
  it('returns no checks when nothing was filled in', async () => {
    const fetchImpl = vi.fn();
    expect(await checkGeoSources({}, { fetchImpl })).toEqual([]);
    expect(await checkGeoSources({ geoGeositeUrl: '   ' }, { fetchImpl })).toEqual([]);
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('rejects private / loopback addresses through the SSRF-safe client without any socket call', async () => {
    const fetchImpl = vi.fn();
    const checks = await checkGeoSources(
      { geoGeositeUrl: 'http://127.0.0.1/geosite.dat', geoGeoipUrl: 'http://10.0.0.8/geoip.dat' },
      { fetchImpl },
    );
    expect(fetchImpl).not.toHaveBeenCalled();
    expect(checks).toHaveLength(2);
    for (const check of checks) {
      expect(check.ok).toBe(false);
      expect(check.error).toContain('SSRF');
    }
  });

  it('reports an unreachable address as a warning instead of throwing', async () => {
    const fetchImpl = vi.fn(async () => {
      throw new Error('connect ECONNREFUSED');
    });
    const [check] = await checkGeoSources(
      { geoMmdbUrl: 'https://cdn.example.com/Country.mmdb' },
      { fetchImpl: fetchImpl as unknown as typeof fetch },
    );
    expect(check).toMatchObject({ key: 'geoMmdbUrl', ok: false });
    expect(check.error).toContain('ECONNREFUSED');
  });

  it('sends a HEAD request and reports success for reachable addresses', async () => {
    const fetchImpl = vi.fn(async (_url: string, init?: RequestInit) => {
      expect(init?.method).toBe('HEAD');
      return new Response(null, { status: 200 });
    });
    const [check] = await checkGeoSources(
      { geoAsnUrl: 'https://cdn.example.com/GeoLite2-ASN.mmdb' },
      { fetchImpl: fetchImpl as unknown as typeof fetch },
    );
    expect(check).toMatchObject({
      key: 'geoAsnUrl',
      url: 'https://cdn.example.com/GeoLite2-ASN.mmdb',
      ok: true,
      status: 200,
    });
  });

  it('treats a non-2xx HEAD response as a warning and stacks the GitHub mirror first', async () => {
    const seen: string[] = [];
    const fetchImpl = vi.fn(async (url: string) => {
      seen.push(url);
      return new Response(null, { status: 404 });
    });
    const [check] = await checkGeoSources(
      { geoGeositeUrl: 'https://raw.githubusercontent.com/MetaCubeX/meta-rules-dat/release/geosite.dat' },
      { fetchImpl: fetchImpl as unknown as typeof fetch, githubMirrorUrl: 'https://ghproxy.example.com' },
    );
    expect(seen[0]).toBe(
      'https://ghproxy.example.com/https://raw.githubusercontent.com/MetaCubeX/meta-rules-dat/release/geosite.dat',
    );
    expect(check).toMatchObject({ ok: false, status: 404 });
    expect(check.error).toContain('404');
  });

  it('probes one known file inside an .mrs / .srs base instead of the folder itself', async () => {
    const seen: string[] = [];
    const fetchImpl = vi.fn(async (url: string) => {
      seen.push(url);
      return new Response(null, { status: 200 });
    });
    const checks = await checkGeoSources(
      { geoMihomoMrsBase: 'https://cdn.example.com/mrs/', geoSingboxSrsBase: 'https://cdn.example.com/srs' },
      { fetchImpl: fetchImpl as unknown as typeof fetch },
    );
    expect(seen).toEqual(['https://cdn.example.com/mrs/geosite/cn.mrs', 'https://cdn.example.com/srs/geosite/cn.srs']);
    expect(checks.map((check) => check.ok)).toEqual([true, true]);
  });
});
