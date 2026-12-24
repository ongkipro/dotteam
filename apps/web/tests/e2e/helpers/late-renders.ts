import type { Page } from "@playwright/test";

/**
 * Delays every React render that follows a server answer on the current
 * document by `ms`, far beyond the next animation frame. Focus moved on a
 * fixed frame then finds the old page, as on a slow device; focus moved after
 * the render still arrives. React schedules those renders with `MessageChannel`.
 */
export async function delayRenders(page: Page, ms = 100): Promise<void> {
  await page.evaluate((delay) => {
    const post = MessagePort.prototype.postMessage as (this: MessagePort, message: unknown) => void;
    MessagePort.prototype.postMessage = function delayed(this: MessagePort, message: unknown) {
      setTimeout(() => post.call(this, message), delay);
    };
  }, ms);
}
