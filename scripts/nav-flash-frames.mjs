/**
 * Judge a frame-by-frame log of one left-nav click. Pure, so a unit test can
 * run it and scripts/nav-flash-probe.mjs can feed it a real browser's frames.
 *
 * A frame is what the page showed on one animation frame:
 *   { t, path, shell, rail, main, chars, head, shellId }
 * where `head` is the start of the main area's text and `shellId` marks one
 * mounted app shell (a new id means the shell was torn down and rebuilt).
 *
 * A click must look like: old screen, then (at once) new screen. So:
 *  - no frame without a shell, main area or text;
 *  - no "Checking this module…" or "Loading" placeholder in main;
 *  - the old screen never comes back after the new one, or after a placeholder;
 *  - at most one shell swap (two shell ids: old and new).
 */

/** @typedef {{ t: number, path: string, shell: boolean, rail: boolean, main: boolean, chars: number, head: string, shellId: string | null }} Frame */

const PLACEHOLDER = /^(checking( this module)?…?|loading…?)\s*$/i;

/**
 * @param {Frame[]} frames frames from the click to a settle time
 * @param {{ from: string, to: string }} text start-of-text markers of the outgoing and incoming screens
 */
export function analyzeFrames(frames, text) {
  /** @type {string[]} */
  const problems = [];
  let sawNew = false;
  let sawPlaceholder = false;
  for (const f of frames) {
    if (!f.shell || !f.main)
      problems.push(`t=${f.t}ms: no app shell or main area on screen (blank frame)`);
    else if (f.chars < 1) problems.push(`t=${f.t}ms: main area is empty`);
    if (PLACEHOLDER.test((f.head || "").trim())) {
      sawPlaceholder = true;
      problems.push(`t=${f.t}ms: placeholder "${f.head}" shown instead of the old or new screen`);
    }
    const isNew = (f.head || "").startsWith(text.to);
    const isOld = (f.head || "").startsWith(text.from);
    if (isNew) sawNew = true;
    else if (isOld && (sawNew || sawPlaceholder)) {
      problems.push(`t=${f.t}ms: the old screen came back after the swap began`);
    }
  }
  if (!sawNew) problems.push("the new screen never appeared");
  const ids = new Set(frames.map((f) => f.shellId).filter(Boolean));
  if (ids.size > 2)
    problems.push(`${ids.size} app shells mounted for one click (expected 2: old, then new)`);
  return { ok: problems.length === 0, problems: [...new Set(problems)] };
}
