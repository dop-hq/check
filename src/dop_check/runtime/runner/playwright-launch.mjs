#!/usr/bin/env node
import { resolve } from "node:path";
import process from "node:process";
import { pathToFileURL } from "node:url";
import { launch } from "./playwright-adapter.mjs";

/**
 * Start Playwright for a project whose config knows nothing of `dop check`, in this process:
 *
 *     node playwright-launch.mjs <cli.js> test [args…]
 *
 * It reads the run's environment last of all, as `vitest-launch.mjs` does.
 */

const [cli = "", ...args] = process.argv.slice(2);
const script = resolve(cli);
const started = launch(args, process.env);
Object.assign(process.env, started.env);
process.argv = [process.execPath, script, ...started.args];
await import(pathToFileURL(script).href);
