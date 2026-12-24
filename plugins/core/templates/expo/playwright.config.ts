import { defineConfig, devices } from '@playwright/test';

// E2E web sobre el build de Expo. Cada test lleva su ID SC-@@TICKET_KEY@@-<n>-<m> en el nombre.
export default defineConfig({
  // Comprobación del bundle de release (release:verify). La aplicación completa se prueba con e2e/ (harness e2e run).
  testDir: 'e2e-release',
  retries: process.env.CI ? 1 : 0,
  failOnFlakyTests: !!process.env.CI,
  reporter: [['list'], ['junit', { outputFile: 'reports/e2e-web.xml' }]],
  use: { baseURL: 'http://localhost:8081', trace: 'retain-on-failure' },
  webServer: { command: 'pnpm exec serve dist -l 8081 -s', port: 8081, reuseExistingServer: !process.env.CI },
  projects: [
    { name: 'mobile', use: { ...devices['Pixel 7'] } },
    { name: 'tablet', use: { ...devices['iPad (gen 7)'] } },
    { name: 'desktop', use: { ...devices['Desktop Chrome'] } },
  ],
});
