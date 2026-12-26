import { defineConfig } from '@playwright/test';

// Set PW_CHROMIUM to use a Chromium that is already installed instead of Playwright's own download.
const launchOptions = process.env.PW_CHROMIUM ? { executablePath: process.env.PW_CHROMIUM } : {};

export default defineConfig({
  testDir: 'tests/e2e',
  timeout: 45_000,
  workers: process.env.CI ? 1 : 2,
  reporter: 'list',
  use: { baseURL: 'http://localhost:4173', launchOptions, trace: 'retain-on-failure' },
  projects: [
    { name: 'desktop-1280x800', use: { viewport: { width: 1280, height: 800 } }, testIgnore: /mobile/ },
    { name: 'mobile-390x844', use: { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, deviceScaleFactor: 2 }, testIgnore: /desktop/ },
  ],
  webServer: { command: 'npm run preview -- --port 4173 --strictPort', url: 'http://localhost:4173', reuseExistingServer: !process.env.CI },
});
