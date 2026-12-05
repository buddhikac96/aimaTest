import { test } from '@playwright/test';
import { assignments, cfg } from '../src/config';
import { pageHook } from '../src/page-hook';
import { Recorder } from '../src/recorder';
import { attachListeners, login, sleep } from '../src/common';
import { runInstructor } from '../src/instructor';
import { runMentor } from '../src/mentor';

for (const a of assignments) {
  const label = `learner ${String(a.index + 1).padStart(2, '0')} ${a.mode}${a.courseKey ? ` course ${a.courseKey}` : ''} ${a.cred.email}`;

  test(label, async ({ browser }) => {
    const rec = new Recorder(a);
    const delay = assignments.length > 1 ? Math.round((a.index * cfg.rampUpSeconds * 1000) / assignments.length) : 0;
    await sleep(delay);

    const context = await browser.newContext();
    await context.addInitScript(pageHook);
    const page = await context.newPage();
    const marks = attachListeners(page, rec);

    try {
      await login(page, a.cred, rec);
      if (a.mode === 'instructor') await runInstructor(page, rec, a, marks);
      else await runMentor(page, rec, marks);
    } catch (err) {
      rec.fail(err);
      await page.screenshot({ path: test.info().outputPath('failure.png') }).catch(() => {});
      throw err;
    } finally {
      const file = rec.save();
      test.info().annotations.push({ type: 'result', description: file });
      await context.close().catch(() => {});
    }
  });
}
