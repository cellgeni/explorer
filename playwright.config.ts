import { defineConfig, devices } from '@playwright/test'

export default defineConfig({
  testDir: './tests/e2e',
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 1 : 0,
  reporter: [['list'], ['html', { open: 'never' }]],
  use: {
    baseURL: 'http://127.0.0.1:4173',
    trace: 'on-first-retry',
  },
  webServer: {
    command: 'npm run preview -- --host 127.0.0.1',
    port: 4173,
    reuseExistingServer: !process.env.CI,
  },
  projects: [
    {
      name: 'chromium',
      use: { ...devices['Desktop Chrome'] },
    },
    // The essential reading, navigation, selection and link flows, tagged
    // @cross-browser, in Firefox and WebKit too (review 2026-11-28). Install
    // them with `npx playwright install firefox webkit`, or pass
    // `--project chromium`.
    {
      name: 'firefox',
      use: {
        ...devices['Desktop Firefox'],
        // Firefox blocks WebGL 2, which deck.gl needs, on a machine with no
        // GPU such as a CI runner, and headless it has no display to open
        // GL on: the view and the screenshot drew nothing. The preference
        // lets it use software GL (Mesa); CI runs it headed under Xvfb
        // (E2E_FIREFOX_HEADED) for a display.
        launchOptions: { firefoxUserPrefs: { 'webgl.force-enabled': true } },
        ...(process.env.E2E_FIREFOX_HEADED === undefined ? {} : { headless: false }),
      },
      grep: /@cross-browser/,
    },
    {
      name: 'webkit',
      use: { ...devices['Desktop Safari'] },
      grep: /@cross-browser/,
    },
  ],
})
