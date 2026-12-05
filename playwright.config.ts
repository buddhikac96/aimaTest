import { defineConfig } from '@playwright/test';
import { cfg, students } from './src/config';

const sessionMs = cfg.sessionMinutes * 60_000;
const testTimeout =
  cfg.rampUpSeconds * 1000 +
  sessionMs +
  (cfg.avatarTimeoutSeconds + cfg.lectureStartTimeoutSeconds) * 1000 +
  cfg.answerTimeoutSeconds * 1000 +
  120_000;

export default defineConfig({
  testDir: './tests',
  fullyParallel: true,
  workers: Math.max(1, students.length),
  retries: 0,
  timeout: testTimeout,
  reporter: [['list'], ['html', { open: 'never' }]],
  use: {
    headless: cfg.headless,
    viewport: { width: 1280, height: 800 },
    permissions: ['microphone', 'camera'],
    launchOptions: {
      args: [
        '--use-fake-ui-for-media-stream',
        '--use-fake-device-for-media-stream',
        '--autoplay-policy=no-user-gesture-required',
        '--mute-audio',
        '--disable-dev-shm-usage',
      ],
    },
    trace: 'off',
    screenshot: 'only-on-failure',
  },
});
