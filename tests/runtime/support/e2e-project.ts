/** A project with real Playwright tests that open no page, and so need no browser. */
export const E2E_PROJECT = {
  "package.json": '{ "type": "module" }\n',
  ".gitignore": "node_modules\n",
  "playwright.config.ts": `import { defineConfig } from "@playwright/test";
export default defineConfig({
  testDir: "e2e",
  reporter: "html",
  projects: [{ name: "one" }, { name: "two words" }],
});
`,
  "e2e/draw.spec.ts": `import { expect, test } from "@playwright/test";
test("draws a line", () => {});
test("draws a circle", () => {});
`,
  "e2e/sub/s(x).spec.ts": `import { test } from "@playwright/test";
test("has a name of its own", () => {});
`,
};
