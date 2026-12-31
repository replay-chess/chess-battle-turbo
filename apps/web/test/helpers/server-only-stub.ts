// Lets plain Node tests import modules that start with `import "server-only"` (which only Next.js resolves): the
// specifier resolves to an empty module. Import this file before any such module (an ESM import is evaluated in
// order, so put it first, or import it from a helper the test imports first). Idempotent. Never imported by app code.
import * as nodeModule from "node:module";

const STUB = "data:text/javascript,export%20%7B%7D";
const FLAG = Symbol.for("rc.test.serverOnlyStub");
const g = globalThis as Record<symbol, unknown>;

if (!g[FLAG]) {
  g[FLAG] = true;
  if (typeof nodeModule.registerHooks === "function") {
    nodeModule.registerHooks({
      resolve: (specifier, context, next) =>
        specifier === "server-only" ? { url: STUB, shortCircuit: true } : next(specifier, context),
    });
  } else {
    nodeModule.register(
      "data:text/javascript," +
        encodeURIComponent(
          `export async function resolve(s, c, n) { return s === "server-only" ? { url: ${JSON.stringify(STUB)}, shortCircuit: true } : n(s, c); }`,
        ),
    );
  }
}
