#!/usr/bin/env node
import { resolve } from "node:path";
import process from "node:process";
import { pathToFileURL } from "node:url";
import { launchArgs } from "./vitest-adapter.mjs";

/**
 * Start Vitest for a project whose config knows nothing of `dop check`, in this process:
 *
 *     node vitest-launch.mjs <vitest.mjs> <run|related> [args…]
 *
 * It reads the run's environment last of all, so whatever stands around it (the retry, the record of
 * the machine) has already said how many workers there are and which reports are wanted.
 */

const [vitest = "", ...args] = process.argv.slice(2);
const script = resolve(vitest);
process.argv = [
  process.execPath,
  script,
  ...launchArgs(args, process.env, import.meta.dirname),
];
await import(pathToFileURL(script).href);
