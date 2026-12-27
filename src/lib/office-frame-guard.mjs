// @ts-nocheck
/**
 * DocsAPI.DocEditor swaps the placeholder for an iframe and does not give
 * that iframe the placeholder's id. The browser reads `allow` when the frame
 * is inserted, so setting it afterwards, or looking the frame up by id, does
 * nothing. This patches the insertion methods and stamps the frame first.
 */

/**
 * @param {Node | null | undefined} node
 * @param {WeakSet<Element>} seen
 * @param {(frame: HTMLIFrameElement) => void} apply
 */
function armNode(node, seen, apply) {
  if (!node || node.nodeType !== 1) return;
  const el = /** @type {Element} */ (node);
  if (String(el.tagName).toUpperCase() !== "IFRAME") return;
  if (seen.has(el)) return;
  seen.add(el);
  apply(/** @type {HTMLIFrameElement} */ (el));
}

/**
 * @param {Node | null | undefined} target
 * @param {WeakSet<Element>} seen
 * @param {(frame: HTMLIFrameElement) => void} apply
 * @param {Array<() => void>} restores
 */
function patch(target, seen, apply, restores) {
  if (!target) return;
  const host = /** @type {Record<string, unknown>} */ (/** @type {unknown} */ (target));
  const wrap = (
    /** @type {string} */ name,
    /** @type {(previous: Function) => Function} */ make,
  ) => {
    const own = Object.prototype.hasOwnProperty.call(host, name);
    const current = host[name];
    if (typeof current !== "function") return;
    const previous = /** @type {Function} */ (current);
    host[name] = make(previous);
    restores.push(() => {
      if (own) host[name] = previous;
      else delete host[name];
    });
  };
  wrap(
    "appendChild",
    (previous) =>
      function (/** @type {Node} */ node) {
        armNode(node, seen, apply);
        return previous.call(this, node);
      },
  );
  wrap(
    "insertBefore",
    (previous) =>
      function (/** @type {Node} */ node, /** @type {Node | null} */ child) {
        armNode(node, seen, apply);
        return previous.call(this, node, child);
      },
  );
  wrap(
    "replaceChild",
    (previous) =>
      function (/** @type {Node} */ node, /** @type {Node} */ child) {
        armNode(node, seen, apply);
        return previous.call(this, node, child);
      },
  );
  wrap(
    "replaceChildren",
    (previous) =>
      function (/** @type {Array<Node | string>} */ ...nodes) {
        for (const node of nodes) if (typeof node !== "string") armNode(node, seen, apply);
        return previous.apply(this, nodes);
      },
  );
  wrap(
    "insertAdjacentElement",
    (previous) =>
      function (/** @type {string} */ where, /** @type {Element} */ element) {
        armNode(element, seen, apply);
        return previous.call(this, where, element);
      },
  );
  wrap(
    "replaceWith",
    (previous) =>
      function (/** @type {Array<Node | string>} */ ...nodes) {
        for (const node of nodes) if (typeof node !== "string") armNode(node, seen, apply);
        return previous.apply(this, nodes);
      },
  );
}

/**
 * @param {Node | null | undefined} parent
 * @param {Node | null | undefined} placeholder
 * @param {(frame: HTMLIFrameElement) => void} apply
 */
export function installOfficeFrameGuard(parent, placeholder, apply) {
  const seen = new WeakSet();
  /** @type {Array<() => void>} */
  const restores = [];
  patch(parent, seen, apply, restores);
  if (placeholder && placeholder !== parent) patch(placeholder, seen, apply, restores);
  return () => {
    for (const restore of restores) restore();
  };
}
