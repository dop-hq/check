/** Keeps what the run around this one says of itself out of every test. */
for (const name of Object.keys(process.env))
  if (/^(?:DOP_|GIT_|CI$)/.test(name)) delete process.env[name];
