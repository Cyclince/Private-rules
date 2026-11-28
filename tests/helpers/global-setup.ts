import { E2E_ORIGIN } from './e2e-env';

/**
 * Shared e2e profile: mark the usage preference as already chosen so the B4-W8 first-run
 * choice page does not interrupt specs that assume a returning user. The onboarding spec
 * clears the row itself to exercise the fresh-install path.
 */
export default async function globalSetup() {
  const headers = { origin: E2E_ORIGIN, 'content-type': 'application/json' };
  const login = await fetch(`${E2E_ORIGIN}/api/auth/login`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ password: 'e2e-password' }),
  });
  if (!login.ok) throw new Error(`e2e global setup login failed: HTTP ${login.status}`);

  const cookies = login.headers.getSetCookie?.() ?? [];
  const cookie = cookies.length
    ? cookies.map((entry) => entry.split(';')[0]).join('; ')
    : (login.headers.get('set-cookie') ?? '').split(';')[0];
  if (!cookie) throw new Error('e2e global setup: no session cookie returned');

  const saved = await fetch(`${E2E_ORIGIN}/api/settings`, {
    method: 'PATCH',
    headers: { ...headers, cookie },
    body: JSON.stringify({ experienceMode: 'beginner' }),
  });
  if (!saved.ok) throw new Error(`e2e global setup settings PATCH failed: HTTP ${saved.status}`);
}
