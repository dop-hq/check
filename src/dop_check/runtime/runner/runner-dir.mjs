/**
 * The variable that tells a project's own body where these files are: beside the caller here, unpacked
 * outside the checkout on a target.
 */
export const RUNNER_DIR_ENV = "DOP_CHECK_RUNNER_DIR";

/** The variable and its value, for the environment of a body. */
export const RUNNER_DIR = { [RUNNER_DIR_ENV]: import.meta.dirname };
