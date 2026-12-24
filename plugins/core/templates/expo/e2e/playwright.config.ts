import { defineConfig, devices } from '@playwright/test';

// E2E de la aplicación completa (compose.e2e.yaml). Cada test lleva su ID SC-@@TICKET_KEY@@-<n>-<m> en el nombre.
export default defineConfig({
  testDir: '.',
  outputDir: '/reports/test-results',
  globalTimeout: 10 * 60_000,
  forbidOnly: true,
  retries: 1,
  failOnFlakyTests: true,
  reporter: [['list'], ['junit', { outputFile: '/reports/junit.xml' }]],
  use: { baseURL: 'http://localhost:8081', trace: 'retain-on-failure' },
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'] } }],
});
