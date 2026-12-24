import { expect, test } from '@playwright/test';

// Comprobación mínima del bundle de release (release:verify), sin API. Agrega aquí las que no necesiten el ambiente completo.
test('el bundle carga y no lanza errores', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));

  const response = await page.goto('/');

  expect(response?.ok()).toBe(true);
  await expect(page.locator('body')).not.toBeEmpty();
  expect(errors).toEqual([]);
});
