import { GIB } from "./worker-count.mjs";

/** How Playwright takes its workers. */

/** The variable the count reaches Playwright in. */
export const WORKERS_ENV = "DOP_CHECK_PLAYWRIGHT_WORKERS";

/**
 * A worker is a browser with the page of one test. A script of the project's own that starts
 * Playwright also starts what its pages come from, and sizes both itself.
 *
 * @type {import("./worker-count.mjs").Workers}
 */
export const PLAYWRIGHT_WORKERS = {
  env: WORKERS_ENV,
  perWorkerBytes: 1.5 * GIB,
  handed: false,
};
