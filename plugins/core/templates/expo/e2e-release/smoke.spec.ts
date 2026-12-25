import { expect, test } from '@playwright/test';

// Comprobación mínima del bundle de release (release:verify), sin API. Agrega aquí las que no necesiten el ambiente completo.
test('el bundle carga y no lanza errores', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));

  // config.js no va en el bundle: lo publica cada ambiente.
  await page.route('**/config.js', (r) => r.fulfill({ contentType: 'text/javascript', body: 'window.__APP_CONFIG__ = { apiUrl: "http://localhost:3000" };' }));

  const response = await page.goto('/');

  expect(response?.ok()).toBe(true);
  await expect(page.locator('body')).not.toBeEmpty();
  expect(errors).toEqual([]);
});
