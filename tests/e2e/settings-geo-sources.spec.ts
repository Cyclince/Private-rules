import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { E2E_ORIGIN } from '../helpers/e2e-env';

const JSON_HEADERS = { origin: E2E_ORIGIN, 'content-type': 'application/json' };
const BASELINE_DIR = join(process.cwd(), '.baseline', 'b4-w10b');

async function signInAdmin(page: Page) {
  const res = await page.request.post('/api/auth/login', {
    data: { password: 'e2e-password' },
    headers: JSON_HEADERS,
  });
  expect(res.status()).toBe(200);
}

/** Restores the default geo section so the shared E2E database stays neutral for other specs. */
async function resetGeoSettings(page: Page) {
  const res = await page.request.patch('/api/settings', {
    data: {
      geoDataSource: 'metacubex',
      geoGeositeUrl: '',
      geoGeoipUrl: '',
      geoMmdbUrl: '',
      geoAsnUrl: '',
      geoMihomoMrsBase: '',
      geoSingboxSrsBase: '',
      geoAutoUpdate: false,
      geoUpdateIntervalHours: 24,
    },
    headers: JSON_HEADERS,
  });
  expect(res.status()).toBe(200);
}

test.describe('B4-W10b geo data source settings', () => {
  test('desktop (1280x800): switch preset, fill an override, see the unsupported note and check results', async ({
    page,
  }) => {
    test.setTimeout(90_000);
    await mkdir(BASELINE_DIR, { recursive: true });
    await signInAdmin(page);
    await resetGeoSettings(page);
    await page.setViewportSize({ width: 1280, height: 800 });

    try {
      await page.goto('/admin/settings');
      const geoCard = page.getByTestId('settings-geo-card');
      await expect(geoCard).toBeVisible();

      const preset = page.getByTestId('settings-geo-preset');
      await expect(preset).toHaveValue('metacubex');
      await expect(page.getByTestId('settings-geo-geosite')).toHaveAttribute(
        'placeholder',
        'https://raw.githubusercontent.com/MetaCubeX/meta-rules-dat/release/geosite.dat',
      );

      await preset.selectOption('loyalsoldier');
      await expect(page.getByTestId('settings-geo-geosite')).toHaveAttribute(
        'placeholder',
        'https://raw.githubusercontent.com/Loyalsoldier/v2ray-rules-dat/release/geosite.dat',
      );
      await expect(page.getByTestId('settings-geo-mrs-base')).toHaveAttribute(
        'placeholder',
        'https://raw.githubusercontent.com/MetaCubeX/meta-rules-dat/meta/geo',
      );

      // Unsupported apps are called out in plain language.
      await expect(page.getByTestId('settings-geo-unsupported')).toContainText('Surge');
      await expect(page.getByTestId('settings-geo-unsupported')).toContainText('Loon');
      await expect(page.getByTestId('settings-geo-unsupported')).toContainText('Quantumult X');
      await expect(page.getByTestId('settings-geo-unsupported')).toContainText('该客户端不支持');

      // A private address is rejected by the SSRF-safe check: warning only, saving still succeeds.
      await page.getByTestId('settings-geo-mmdb').fill('http://127.0.0.1/Country.mmdb');
      await page.getByTestId('settings-save-btn').click();
      await expect(page.getByTestId('settings-geo-checks')).toBeVisible();
      await expect(page.getByTestId('settings-geo-checks')).toContainText('暂时打不开');
      await expect(page.getByTestId('settings-geo-checks')).toContainText('http://127.0.0.1/Country.mmdb');

      const saved = await page.request.get('/api/settings');
      const payload = (await saved.json()) as {
        settings: { geoDataSource: string; geoMmdbUrl: string };
      };
      expect(payload.settings.geoDataSource).toBe('loyalsoldier');
      expect(payload.settings.geoMmdbUrl).toBe('http://127.0.0.1/Country.mmdb');

      await page.waitForTimeout(600);
      await page.screenshot({ path: join(BASELINE_DIR, 'geo-settings-desktop.png'), fullPage: true });
    } finally {
      await resetGeoSettings(page);
    }
  });

  test('mobile (390x844): geo section has no horizontal overflow and is fully visible', async ({ page }) => {
    test.setTimeout(90_000);
    await mkdir(BASELINE_DIR, { recursive: true });
    await signInAdmin(page);
    await resetGeoSettings(page);
    await page.setViewportSize({ width: 390, height: 844 });

    try {
      await page.goto('/admin/settings');
      await expect(page.getByTestId('settings-geo-card')).toBeVisible();
      await page.getByTestId('settings-geo-preset').selectOption('loyalsoldier');
      await page.getByTestId('settings-geo-srs-base').fill('http://192.168.1.9/srs');
      await page.getByTestId('settings-save-btn').click();
      await expect(page.getByTestId('settings-geo-checks')).toBeVisible();

      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
      expect(overflow).toBeLessThanOrEqual(1);

      await page.waitForTimeout(600);
      await page.screenshot({ path: join(BASELINE_DIR, 'geo-settings-mobile.png'), fullPage: true });
    } finally {
      await resetGeoSettings(page);
    }
  });
});
