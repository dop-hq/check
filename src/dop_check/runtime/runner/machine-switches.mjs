/**
 * What the machine a run is on can and cannot do, one switch each, as environment variables.
 */

/** `1`: a red file gets no isolated retry, `0`: it does; unset or empty it follows `CI`. */
const NO_RETRY_ENV = "DOP_CHECK_NO_RETRY";

/** `1`: the machine runs this one run alone. It does not follow `CI`. */
const DEDICATED_ENV = "DOP_CHECK_DEDICATED_RUNNER";

/**
 * @param {Record<string, string | undefined>} [env] - Environment
 * @returns {boolean} Whether a red file gets no isolated retry
 */
export function noRetry(env = process.env) {
  const own = env[NO_RETRY_ENV];
  return own ? own !== "0" : Boolean(env["CI"]);
}

/**
 * @param {Record<string, string | undefined>} [env] - Environment
 * @returns {boolean} Whether the machine runs this one run alone
 */
export function dedicatedRunner(env = process.env) {
  const own = env[DEDICATED_ENV];
  return Boolean(own) && own !== "0";
}
