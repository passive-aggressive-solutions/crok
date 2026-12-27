/**
 * Redirect `@electric-sql/pglite` to the close-on-teardown shim. The shim's own
 * import of the real package is left alone, so this does not recurse.
 */
const shimHref = new URL("./pglite-close-shim.mjs", import.meta.url).href;

/**
 * @param {string} specifier
 * @param {{ parentURL?: string }} context
 * @param {(specifier: string, context: { parentURL?: string }) => Promise<{ url: string, shortCircuit?: boolean }>} nextResolve
 */
export async function resolve(specifier, context, nextResolve) {
  const parent = context.parentURL ?? "";
  if (specifier === "@electric-sql/pglite" && !parent.endsWith("/pglite-close-shim.mjs")) {
    return { url: shimHref, shortCircuit: true };
  }
  return nextResolve(specifier, context);
}
