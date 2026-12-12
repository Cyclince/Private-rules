import { expect, test } from '@playwright/test';
import { E2E_ORIGIN } from '../helpers/e2e-env';

const headers = { origin: E2E_ORIGIN, 'content-type': 'application/json' };
const nameFirst =
  '[Proxy Group]\nA=select,DIRECT\nB=select,REJECT\n[Rule]\nDOMAIN,a.example,A\nDOMAIN,b.example,B\nDOMAIN,c.example,A\nFINAL,DIRECT';
const yaml =
  'proxy-groups:\n  - name: A\n    type: select\n    proxies: [DIRECT]\n  - name: B\n    type: select\n    proxies: [REJECT]\nrules:\n  - DOMAIN,a.example,A\n  - DOMAIN,b.example,B\n  - DOMAIN,c.example,A\n  - MATCH,DIRECT';
const cases = [
  { format: 'yaml', text: yaml },
  {
    format: 'quantumult-x',
    text: '[policy]\nstatic=A,DIRECT\nstatic=B,REJECT\n[filter_local]\nHOST,a.example,A\nHOST,b.example,B\nHOST,c.example,A\nFINAL,DIRECT',
  },
  { format: 'loon', text: nameFirst },
  { format: 'surge-conf', text: nameFirst },
  { format: 'shadowrocket-conf', text: nameFirst },
  { format: 'stash-yaml', text: yaml },
  {
    format: 'sing-box-json',
    text: JSON.stringify({
      outbounds: [
        { type: 'direct', tag: 'DIRECT' },
        { type: 'block', tag: 'REJECT' },
        { type: 'selector', tag: 'A', outbounds: ['DIRECT'] },
        { type: 'selector', tag: 'B', outbounds: ['REJECT'] },
      ],
      route: {
        rules: [
          { domain: ['a.example'], outbound: 'A' },
          { domain: ['b.example'], outbound: 'B' },
          { domain: ['c.example'], outbound: 'A' },
        ],
        final: 'DIRECT',
      },
    }),
  },
];

for (const { format, text } of cases) {
  test(`previews and saves the ${format} native routing structure`, async ({ page }) => {
    expect((await page.request.post('/api/auth/login', { data: { password: 'e2e-password' }, headers })).status()).toBe(
      200,
    );
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto('/admin/templates');
    await page.getByTestId('templates-import-btn').click();
    await page.getByTestId(`import-format-${format}`).click();
    const name = `native-review-${format}`;
    await page.getByTestId('import-template-name').fill(name);
    await page.getByTestId('import-content-textarea').fill(text);
    await page.getByTestId('import-preview-btn').click();
    await expect(page.getByTestId('import-compatibility-report')).toBeVisible();
    await expect(page.getByTestId('import-confirm-save-btn')).toBeEnabled();
    await page.getByTestId('import-confirm-save-btn').click();
    await expect(page.getByTestId('import-template-dialog')).toBeHidden();
    await expect(page).toHaveURL(/\/admin\/templates\/(?!new(?:[?#]|$))[^/?#]+/);
    await expect(page.getByTestId('template-detail-title')).toHaveText(name);
    await expect(page.getByTestId('template-detail-title')).toBeVisible();
  });
}

test('preserves the native input when an undefined policy blocks save', async ({ page }) => {
  expect((await page.request.post('/api/auth/login', { data: { password: 'e2e-password' }, headers })).status()).toBe(
    200,
  );
  await page.goto('/admin/templates');
  await page.getByTestId('templates-import-btn').click();
  await page.getByTestId('import-format-quantumult-x').click();
  const text = '[policy]\nstatic=A,DIRECT\n[filter_local]\nHOST,a.example,Missing\nFINAL,DIRECT';
  await page.getByTestId('import-content-textarea').fill(text);
  await page.getByTestId('import-preview-btn').click();
  await expect(page.getByTestId('native-preview-item-block').first()).toBeVisible();
  await expect(page.getByTestId('import-confirm-save-btn')).toBeDisabled();
  await page.getByRole('button', { name: '返回修改' }).click();
  await expect(page.getByTestId('import-content-textarea')).toHaveValue(text);
});
