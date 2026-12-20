import { defineConfig, devices } from '@playwright/test';

// Only for browser tests; a real server uses its own long random key.
export const E2E_ADMIN_SETUP_KEY = 'e2e-admin-setup-key-0123456789';

const port = Number(process.env.E2E_PORT ?? 3000);

export default defineConfig({
  testDir: './e2e',
  timeout: 60_000,
  retries: process.env.CI ? 1 : 0,
  workers: 1,
  reporter: process.env.CI ? [['list'], ['html', { open: 'never' }]] : 'list',
  use: {
    baseURL: `http://localhost:${port}`,
    trace: 'off',
    screenshot: 'only-on-failure',
  },
  projects: [
    { name: 'desktop', use: { ...devices['Desktop Chrome'] }, grepInvert: /@phone/ },
    { name: 'phone', use: { ...devices['Pixel 7'] }, grep: /@phone/ },
    { name: 'tablet', use: { ...devices['Galaxy Tab S4'], browserName: 'chromium' }, grep: /@tablet/ },
  ],
  webServer: {
    // Builds are done beforehand (npm run build); this just starts the real server.
    command: 'npm start',
    url: `http://localhost:${port}/api/health`,
    reuseExistingServer: !process.env.CI,
    timeout: 60_000,
    env: { PORT: String(port), NODE_ENV: 'development', AUTH_RATE_LIMIT: '200', ADMIN_SETUP_KEY: E2E_ADMIN_SETUP_KEY },
  },
});
