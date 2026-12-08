// register() that throws: an unloadable uck that NO install can repair, which
// is why it must not make other commands fail. See ../load-failure.test.ts.
export function register() {
  throw new Error("boom in register");
}
export default { register };
