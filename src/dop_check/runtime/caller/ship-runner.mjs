import { createHash } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { brotliCompressSync, constants } from "node:zlib";
import { shellQuote } from "./start-burst.mjs";

/**
 * How the files that run beside the tests reach a target: packed into one environment variable of
 * the task, and unpacked there into a folder of its own outside the checkout. The checkout stays as
 * `dop-burst` sent it, so its tree check still speaks of the project alone.
 */

/** The folder of the files that run beside the tests, on this machine. */
export const RUNNER_DIR = join(import.meta.dirname, "..", "runner");

/** The variable the packed files travel in. */
const PACKED_ENV = "DOP_CHECK_RUNNER";

/**
 * What the target runs to unpack them. Another task that did it first is as good, but the folder's
 * name can be known before: only a real folder of this user that no one else can write to is used.
 */
const UNPACK = [
  `const f=require("node:fs"),d=process.argv[1],t=d+"-"+process.pid`,
  `if(!f.existsSync(d)){f.mkdirSync(t,{mode:448})`,
  `const a=JSON.parse(require("node:zlib").brotliDecompressSync(Buffer.from(process.env.${PACKED_ENV},"base64")))`,
  `for(const n in a)f.writeFileSync(t+"/"+n,a[n])`,
  `try{f.renameSync(t,d)}catch{f.rmSync(t,{recursive:true})}}`,
  `const s=f.lstatSync(d)`,
  `if(!s.isDirectory()||s.uid!==process.getuid()||s.mode&18)throw new Error(d+" is not a folder of this user alone")`,
].join(";");

/**
 * The files that run beside the tests, ready to go with a task.
 *
 * @typedef {object} Shipped
 * @property {string} dir - Where they are on the target, named by their content
 * @property {string} env - `<name>=<value>` for the task's environment
 * @property {string} unpack - The shell command that puts them there
 */

/** @type {Shipped | null} */
let shipped = null;

/**
 * Pack the files that run beside the tests.
 *
 * @returns {Shipped} How a task takes them along
 */
export function shipRunner() {
  if (shipped) return shipped;
  const files = JSON.stringify(
    Object.fromEntries(
      readdirSync(RUNNER_DIR)
        .filter((name) => /\.(?:mjs|sh)$/.test(name))
        .sort()
        .map((name) => [name, readFileSync(join(RUNNER_DIR, name), "utf8")]),
    ),
  );
  const packed = brotliCompressSync(files, {
    params: { [constants.BROTLI_PARAM_MODE]: constants.BROTLI_MODE_TEXT },
  }).toString("base64");
  const id = createHash("sha256").update(files).digest("hex").slice(0, 12);
  const dir = `/tmp/dop-check-${id}`;
  shipped = {
    dir,
    env: `${PACKED_ENV}=${packed}`,
    unpack: `node -e ${shellQuote(UNPACK)} ${dir} || exit 78`,
  };
  return shipped;
}
