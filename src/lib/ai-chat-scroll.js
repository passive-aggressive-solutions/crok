// @ts-check
/**
 * Keep the local AI transcript on the newest line until the reader moves away.
 * Opening a thread and each streaming token land instantly, so the speed line
 * and a loading image stay in view. Sending and "Jump to latest" ease down,
 * unless the reader asked for reduced motion.
 */

/** How close to the end still counts as "at the latest". */
export const NEAR_BOTTOM_PX = 48;

/**
 * @param {{ scrollHeight: number, scrollTop: number, clientHeight: number }} el
 */
export function gapFromBottom(el) {
  return el.scrollHeight - el.scrollTop - el.clientHeight;
}

/**
 * @param {{ scrollHeight: number, scrollTop: number, clientHeight: number }} el
 * @param {number} [slack]
 */
export function isNearBottom(el, slack = NEAR_BOTTOM_PX) {
  return gapFromBottom(el) <= slack + 1;
}

const PHONE_LOG_MQ = "(max-width: 767px)";
const PHONE_LOG_MIN_PX = 160;

/**
 * Phone shells are height:auto while the kettle helper is showing, and a
 * flex-1 absolute transcript then collapses to 0. Size the frame to the
 * visual viewport minus the chrome above it and the composer. When the shell
 * itself cannot grow (helper hidden, dvh column), also keep the footer on
 * screen. Desktop clears the inline size and flexes inside the shell.
 * @param {HTMLElement} frame
 * @returns {number}
 */
export function sizePhoneLog(frame) {
  if (!(frame instanceof HTMLElement)) return 0;
  const phone = window.matchMedia(PHONE_LOG_MQ).matches;
  if (!phone) {
    if (frame.style.height || frame.style.flex || frame.style.minHeight) {
      frame.style.removeProperty("height");
      frame.style.removeProperty("min-height");
      frame.style.removeProperty("flex");
    }
    return frame.getBoundingClientRect().height;
  }
  const shell = frame.closest(".crok-shell");
  const column = frame.closest(".crok-column");
  const shellStyle = shell instanceof HTMLElement ? getComputedStyle(shell) : null;
  const locked = Boolean(shellStyle && (shellStyle.overflowY === "hidden" || shellStyle.overflowY === "clip"));
  const vv = window.visualViewport;
  const viewH = Math.round(vv?.height ?? window.innerHeight);
  const shellH = shell instanceof HTMLElement ? Math.round(shell.clientHeight) : 0;
  const basis = locked && shellH > 0 ? shellH : viewH;
  const shellTop = shell instanceof HTMLElement ? shell.getBoundingClientRect().top : 0;
  const top = Math.max(0, frame.getBoundingClientRect().top - shellTop);
  const form = frame.parentElement?.querySelector("[data-help='ai-composer']");
  const formH = form instanceof HTMLElement ? form.getBoundingClientRect().height : 0;
  const formMargin = form instanceof HTMLElement ? parseFloat(getComputedStyle(form).marginTop) || 0 : 0;
  const main = frame.closest("main");
  const mainPad = main instanceof HTMLElement ? parseFloat(getComputedStyle(main).paddingBottom) || 0 : 0;
  let footerH = 0;
  if (locked && column instanceof HTMLElement) {
    const footer = column.querySelector(":scope > footer");
    if (footer instanceof HTMLElement) footerH = footer.getBoundingClientRect().height;
  }
  const offset = !locked && vv ? Math.max(0, Math.round(vv.offsetTop)) : 0;
  const height = Math.max(PHONE_LOG_MIN_PX, Math.floor(basis - top - belowOf(formH, formMargin, mainPad, footerH) - offset) - 1);
  const current = parseFloat(frame.style.height);
  const flex = frame.style.flex;
  const flexNone = flex === "none" || flex === "0 0 auto";
  if (flexNone && frame.style.minHeight === "0px" && Number.isFinite(current) && Math.abs(current - height) <= 1) {
    return current;
  }
  frame.style.flex = "none";
  frame.style.minHeight = "0px";
  frame.style.height = `${height}px`;
  return height;
}

/**
 * @param {number} formH
 * @param {number} formMargin
 * @param {number} mainPad
 * @param {number} footerH
 */
function belowOf(formH, formMargin, mainPad, footerH) {
  return formH + formMargin + mainPad + footerH;
}

/**
 * @param {boolean} reduced
 * @param {"open" | "send" | "stream" | "media"} reason
 * @returns {ScrollBehavior}
 */
export function followBehavior(reduced, reason) {
  if (reduced || reason === "open" || reason === "stream" || reason === "media") return "auto";
  return "smooth";
}

/**
 * @param {HTMLElement} root
 * @returns {Element}
 */
function contentOf(root) {
  return root.querySelector("[data-chat-follow-content]") ?? root;
}

/**
 * @param {{
 *   scroller: HTMLElement,
 *   jump: HTMLButtonElement,
 *   onFollowing?: (following: boolean) => void,
 *   reducedMotion?: () => boolean,
 * }} opts
 */
export function attachChatFollow(opts) {
  const { scroller, jump } = opts;
  const reduced = () =>
    opts.reducedMotion ? opts.reducedMotion() : window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  let following = true;
  let leaving = false;
  let programmatic = 0;
  let lastTop = scroller.scrollTop;
  scroller.style.overflowAnchor = "none";

  /**
   * @param {boolean} next
   */
  function setFollowing(next) {
    if (next === following) return;
    following = next;
    jump.hidden = next;
    opts.onFollowing?.(next);
  }

  /**
   * @param {"open" | "send" | "stream" | "media"} reason
   */
  function scroll(reason) {
    const behavior = followBehavior(reduced(), reason);
    programmatic += 1;
    scroller.scrollTo({ top: scroller.scrollHeight, behavior });
    const release = () => {
      programmatic = Math.max(0, programmatic - 1);
      lastTop = scroller.scrollTop;
    };
    if (behavior === "auto") requestAnimationFrame(release);
    else window.setTimeout(release, 450);
  }

  /**
   * @param {"open" | "send" | "stream" | "media"} reason
   */
  function pin(reason) {
    setFollowing(true);
    jump.hidden = true;
    scroll(reason);
  }

  /**
   * Grow in place. A reader who scrolled up is left where they are.
   * @param {"open" | "send" | "stream" | "media"} reason
   */
  function nudge(reason) {
    if (following) scroll(reason);
  }

  function unpin() {
    if (!following) return;
    leaving = true;
    programmatic = 0;
    following = false;
    jump.hidden = false;
    opts.onFollowing?.(false);
    scroller.scrollTo({ top: scroller.scrollTop, behavior: "auto" });
    leaving = false;
  }

  function onScroll() {
    const top = scroller.scrollTop;
    if (leaving) {
      lastTop = top;
      return;
    }
    if (isNearBottom(scroller)) setFollowing(true);
    else if (programmatic === 0 && top < lastTop - 2) unpin();
    lastTop = scroller.scrollTop;
  }

  /**
   * @param {WheelEvent} event
   */
  function onWheel(event) {
    if (event.deltaY < -1) unpin();
  }

  /** @type {number | null} */
  let touchY = null;
  /**
   * @param {TouchEvent} event
   */
  function onTouchStart(event) {
    touchY = event.touches[0]?.clientY ?? null;
  }
  /**
   * @param {TouchEvent} event
   */
  function onTouchMove(event) {
    const y = event.touches[0]?.clientY;
    if (touchY != null && y != null && y > touchY + 10) unpin();
    if (y != null) touchY = y;
  }

  /**
   * @param {KeyboardEvent} event
   */
  function onKey(event) {
    if (!scroller.contains(/** @type {Node} */ (event.target))) return;
    if (event.key === "ArrowUp" || event.key === "PageUp" || event.key === "Home") unpin();
  }

  function onViewport() {
    const vv = window.visualViewport;
    if (!vv) return;
    const overlap = Math.max(0, Math.round(scroller.getBoundingClientRect().bottom - (vv.offsetTop + vv.height)));
    const next = overlap > 0 ? `${overlap}px` : "";
    if (scroller.style.paddingBottom !== next) scroller.style.paddingBottom = next;
    if (following) scroll("media");
  }

  const content = contentOf(scroller);
  const ro = new ResizeObserver(() => {
    if (following) scroll("stream");
  });
  ro.observe(content);
  ro.observe(scroller);

  scroller.addEventListener("scroll", onScroll, { passive: true });
  scroller.addEventListener("wheel", onWheel, { passive: true });
  scroller.addEventListener("touchstart", onTouchStart, { passive: true });
  scroller.addEventListener("touchmove", onTouchMove, { passive: true });
  scroller.addEventListener("keydown", onKey);
  function onJump() {
    pin("send");
  }
  jump.addEventListener("click", onJump);
  window.visualViewport?.addEventListener("resize", onViewport);
  window.visualViewport?.addEventListener("scroll", onViewport);
  jump.hidden = true;
  requestAnimationFrame(() => pin("open"));

  return {
    pin,
    nudge,
    unpin,
    isFollowing: () => following,
    destroy() {
      ro.disconnect();
      scroller.removeEventListener("scroll", onScroll);
      scroller.removeEventListener("wheel", onWheel);
      scroller.removeEventListener("touchstart", onTouchStart);
      scroller.removeEventListener("touchmove", onTouchMove);
      scroller.removeEventListener("keydown", onKey);
      jump.removeEventListener("click", onJump);
      window.visualViewport?.removeEventListener("resize", onViewport);
      window.visualViewport?.removeEventListener("scroll", onViewport);
    },
  };
}

if (typeof window !== "undefined") {
  // The browser harness calls the same function the chat mounts.
  /** @type {any} */ (window).AiChatScroll = { attachChatFollow, followBehavior, isNearBottom, sizePhoneLog };
}
