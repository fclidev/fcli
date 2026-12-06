# RED-without-fix proof (kept as the record; run by hand, not in CI):

 The fix module is `src/ucks/fj-http.ts`. Without it the import itself fails,
 so every case in test/fj-body-passthrough.test.ts is RED — measured with the
 file temporarily moved aside:

   $ mv src/ucks/fj-http.ts /tmp/fj-http.ts.bak
   $ F_HOME=/tmp/fakehome-fjtest HOME=/tmp/fakehome-fjtest npx vitest run test/fj-body-passthrough.test.ts
   FAIL  test/fj-body-passthrough.test.ts [ test/fj-body-passthrough.test.ts ]
   Error: Failed to load .../src/ucks/fj-http.js ...  Test Files 1 failed (1)

 The behavioral class the card measured in the field lives in the `f fj`
 quoting wrapper in kensand-fcli-ucks/fj/index.js (raw <METHOD> <path> and
 call <name> key=value paths). Its RED evidence, measured 2026-12-06 on this
 box (the wrapper's defect re-produced before the fix existed):

   $ f fj POST /repos/kensand.net/maw-ops/issues/38/comments \
       body='{"body":"probe ..."}'
   f: API error [Body]: Required            <- body dropped; endpoint answered its
                                               empty-body error
   # the SAME bytes via curl:
   $ curl -X POST .../issues/38/comments -d '{"body":"probe ..."}'
   {"id":50338,...}                          <- 201, so the payload was never sent

 After the class rule is adopted, the module leg sends the bytes verbatim:
   WIRE >>> body: {"body":"live-verify ..."}
   WIRE <<< 201   (id 50349; probe comments deleted afterwards, 204)
/
export {};
