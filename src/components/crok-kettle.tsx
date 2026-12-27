import { useEffect, useId, useRef, useState, type RefObject } from "react";
import { cn } from "@/lib/cn";
import {
  EYE_LEFT,
  EYE_RIGHT,
  PUPIL_R,
  aimPupils,
  damp,
  eyeLidTop,
  facePose,
  glanceVector,
  lidTransform,
  lidWithBlink,
  pointerToPupil,
  startBlinkClock,
  stepBlink,
  type BlinkState,
  type KettleFace,
  type Point,
} from "@/lib/kettle-life";

export type { KettleFace } from "@/lib/kettle-life";

/**
 * crok, the CROK kettle. Inline SVG, 96x96 viewBox. The face, arms, and a
 * little steam change per expression. Pupils follow the pointer inside the
 * eye, on a frame loop that writes SVG transforms through refs. Blinks and
 * the idle wobble turn off for prefers-reduced-motion, a hidden tab, and
 * the Animate helper setting. Decorative: the button around it carries the label.
 */
export function CrokKettle({
  face = "idle",
  size = 56,
  className,
  motion = true,
  glance = null,
}: {
  face?: KettleFace;
  size?: number;
  className?: string;
  /** False when the person turned Animate helper off. */
  motion?: boolean;
  /** Client point the eyes glance toward (a tour target or a field anchor). */
  glance?: Point | null;
}) {
  const uid = useId().replace(/[^a-zA-Z0-9]/g, "");
  const steel = `ks${uid}`;
  const lid = `kl${uid}`;
  const shine = `kh${uid}`;
  const clipL = `kel${uid}`;
  const clipR = `ker${uid}`;
  const ink = "#11161c";
  const edge = "#1b2028";
  const knob = "#b7c0c8";
  const reduced = usePrefersReducedMotion();
  const hidden = useTabHidden();
  const allow = motion && !reduced;
  const live = allow && !hidden;

  const svgRef = useRef<SVGSVGElement>(null);
  const leftRef = useRef<SVGGElement>(null);
  const rightRef = useRef<SVGGElement>(null);
  const lidLRef = useRef<SVGEllipseElement>(null);
  const lidRRef = useRef<SVGEllipseElement>(null);
  const faceRef = useRef(face);
  const glanceRef = useRef(glance);
  const liveRef = useRef(live);
  faceRef.current = face;
  glanceRef.current = glance;
  liveRef.current = live;

  useEffect(() => {
    const svg = svgRef.current;
    if (!svg) return;
    let raf = 0;
    let blink: BlinkState = startBlinkClock(performance.now(), Math.random());
    const smooth = { lx: 0, ly: 0, rx: 0, ry: 0 };
    let pointer: Point | null = null;

    const paint = (left: Point, right: Point, lidAmount: number) => {
      leftRef.current?.setAttribute("transform", `translate(${left.x.toFixed(3)} ${left.y.toFixed(3)})`);
      rightRef.current?.setAttribute("transform", `translate(${right.x.toFixed(3)} ${right.y.toFixed(3)})`);
      const show = lidAmount < 0.03 ? "0" : "0.94";
      for (const [el, eye] of [
        [lidLRef.current, EYE_LEFT],
        [lidRRef.current, EYE_RIGHT],
      ] as const) {
        if (!el) continue;
        el.setAttribute("transform", lidTransform(eye.cx, eyeLidTop(eye), lidAmount));
        el.setAttribute("opacity", show);
      }
    };

    const poseNow = (moving: boolean) => {
      const faceNow = faceRef.current;
      const tracking = moving && facePose(faceNow).track;
      const rect = svg.getBoundingClientRect();
      const look = glanceRef.current;
      const glanced = tracking && look ? glanceVector(rect, look) : null;
      const pointed = tracking && !glanced && pointer ? pointerToPupil(rect, pointer) : null;
      return aimPupils({ motion: moving, face: faceNow, pointer: pointed, glance: glanced });
    };

    const reducedNow = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const moving = motion && !reducedNow && !document.hidden && liveRef.current;
    if (!moving) {
      const aim = poseNow(false);
      paint(aim.left, aim.right, lidWithBlink(aim.lid, 0, false));
      return;
    }

    const onPointer = (e: PointerEvent) => {
      pointer = { x: e.clientX, y: e.clientY };
    };
    const frame = (now: number) => {
      if (document.hidden || !liveRef.current) return;
      const aim = poseNow(true);
      smooth.lx = damp(smooth.lx, aim.left.x);
      smooth.ly = damp(smooth.ly, aim.left.y);
      smooth.rx = damp(smooth.rx, aim.right.x);
      smooth.ry = damp(smooth.ry, aim.right.y);
      const stepped = stepBlink(blink, now, Math.random());
      blink = stepped.state;
      paint(
        { x: smooth.lx, y: smooth.ly },
        { x: smooth.rx, y: smooth.ry },
        lidWithBlink(aim.lid, stepped.closed, true),
      );
      raf = requestAnimationFrame(frame);
    };
    window.addEventListener("pointermove", onPointer, { passive: true });
    raf = requestAnimationFrame(frame);
    return () => {
      cancelAnimationFrame(raf);
      window.removeEventListener("pointermove", onPointer);
    };
    // Face and glance are read from refs so a pointer move, and a face
    // change while motion is on, does not rebuild the loop.
  }, [live, motion, live ? "" : face]);

  return (
    <svg
      ref={svgRef}
      viewBox="0 0 96 96"
      width={size}
      height={size}
      aria-hidden="true"
      focusable="false"
      className={cn(className, hidden && "crok-kettle-paused")}
      data-face={face}
      data-motion={live ? "on" : "off"}
    >
      <defs>
        <linearGradient id={steel} x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stopColor="#6b7684" />
          <stop offset="0.45" stopColor="#3d4652" />
          <stop offset="1" stopColor="#232a33" />
        </linearGradient>
        <linearGradient id={lid} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor="#8a95a3" />
          <stop offset="1" stopColor="#4a5360" />
        </linearGradient>
        <radialGradient id={shine} cx="0.32" cy="0.3" r="0.35">
          <stop offset="0" stopColor="#ffffff" stopOpacity="0.45" />
          <stop offset="1" stopColor="#ffffff" stopOpacity="0" />
        </radialGradient>
        <clipPath id={clipL}>
          <ellipse cx={EYE_LEFT.cx} cy={EYE_LEFT.cy} rx={EYE_LEFT.rx} ry={EYE_LEFT.ry} />
        </clipPath>
        <clipPath id={clipR}>
          <ellipse cx={EYE_RIGHT.cx} cy={EYE_RIGHT.cy} rx={EYE_RIGHT.rx} ry={EYE_RIGHT.ry} />
        </clipPath>
      </defs>
      <g className={cn("crok-kettle-body", allow && face === "idle" && "crok-kettle-alive")}>
        <path d="M30 34 C30 12, 66 12, 66 34" fill="none" stroke="#2a313b" strokeWidth="5" strokeLinecap="round" />
        <path d="M30 34 C30 14, 66 14, 66 34" fill="none" stroke="#7f8a98" strokeWidth="1.6" strokeLinecap="round" opacity="0.7" />
        <path
          d="M22 58 C14 56, 10 48, 6 40 L11 38 C15 45, 19 49, 25 50 Z"
          fill={`url(#${steel})`}
          stroke={edge}
          strokeWidth="1.5"
          strokeLinejoin="round"
        />
        <path
          d="M24 40 C18 50, 16 64, 22 74 C27 82, 37 85, 48 85 C59 85, 69 82, 74 74 C80 64, 78 50, 72 40 Z"
          fill={`url(#${steel})`}
          stroke={edge}
          strokeWidth="2"
          strokeLinejoin="round"
        />
        <ellipse cx="48" cy="58" rx="27" ry="24" fill={`url(#${shine})`} />
        <ellipse cx="48" cy="40" rx="25" ry="5.5" fill={`url(#${lid})`} stroke={edge} strokeWidth="1.8" />
        <ellipse cx="48" cy="33.5" rx="4.5" ry="3.2" fill={knob} stroke={edge} strokeWidth="1.4" />
        <path d="M30 82 Q48 89 66 82" fill="none" stroke={edge} strokeWidth="2" strokeLinecap="round" />
        <ellipse cx="33" cy="66" rx="3.6" ry="2.2" fill="#e88b7a" opacity="0.55" />
        <ellipse cx="63" cy="66" rx="3.6" ry="2.2" fill="#e88b7a" opacity="0.55" />

        {face === "celebrate" ? (
          <g>
            <path d="M23 58 C16 52, 13 46, 12 38" fill="none" stroke="#2a313b" strokeWidth="4" strokeLinecap="round" />
            <path d="M73 58 C80 52, 83 46, 84 38" fill="none" stroke="#2a313b" strokeWidth="4" strokeLinecap="round" />
            <circle cx="12" cy="36" r="3.4" fill={knob} stroke={edge} strokeWidth="1.3" />
            <circle cx="84" cy="36" r="3.4" fill={knob} stroke={edge} strokeWidth="1.3" />
            <path d="M36 58 Q40 52 44 58" fill="none" stroke={ink} strokeWidth="2.2" strokeLinecap="round" />
            <path d="M52 58 Q56 52 60 58" fill="none" stroke={ink} strokeWidth="2.2" strokeLinecap="round" />
            <path d="M41 66 Q48 76 55 66 Z" fill={ink} />
            <path d="M44 70 Q48 73 52 70" fill="#e88b7a" />
            <g className={allow ? "crok-kettle-spark" : undefined} fill="#f2c94c" stroke="#8a6d12" strokeWidth="0.6" opacity={allow ? undefined : 0.85}>
              <path d="M8 18 l2 5 5 2 -5 2 -2 5 -2 -5 -5 -2 5 -2z" />
              <path d="M86 14 l1.5 3.5 3.5 1.5 -3.5 1.5 -1.5 3.5 -1.5 -3.5 -3.5 -1.5 3.5 -1.5z" />
              <circle cx="78" cy="26" r="1.6" />
              <circle cx="18" cy="28" r="1.3" />
            </g>
          </g>
        ) : (
          <g>
            {face === "point" ? (
              <g>
                <path d="M73 60 C80 58, 84 54, 88 50" fill="none" stroke="#2a313b" strokeWidth="4" strokeLinecap="round" />
                <path d="M91 46 L95.5 41.5" stroke={edge} strokeWidth="4.2" strokeLinecap="round" />
                <path d="M91 46 L95.5 41.5" stroke={knob} strokeWidth="2.2" strokeLinecap="round" />
                <circle cx="89" cy="49" r="4" fill={knob} stroke={edge} strokeWidth="1.3" />
              </g>
            ) : null}
            {face === "steam" || face === "thinking" ? (
              <g
                className={allow ? "crok-kettle-steam" : undefined}
                fill="none"
                stroke="#c9d2db"
                strokeWidth="2.2"
                strokeLinecap="round"
                opacity={allow ? 1 : 0.75}
              >
                {face === "thinking" ? (
                  <path d="M12 32 C8 26, 16 22, 11 16" />
                ) : (
                  <>
                    <path d="M8 34 C3 28, 13 24, 8 17" />
                    <path d="M15 31 C11 25, 20 21, 15 13" />
                  </>
                )}
              </g>
            ) : null}
            {allow && face === "idle" ? (
              <path
                className="crok-kettle-wisp"
                d="M9 34 C5 28, 14 24, 8 18"
                fill="none"
                stroke="#c9d2db"
                strokeWidth="2"
                strokeLinecap="round"
              />
            ) : null}
            <Brows face={face} ink={ink} />
            <Eye clip={clipL} eye={EYE_LEFT} pupilRef={leftRef} lidRef={lidLRef} ink={ink} />
            <Eye clip={clipR} eye={EYE_RIGHT} pupilRef={rightRef} lidRef={lidRRef} ink={ink} />
            <Mouth face={face} ink={ink} />
          </g>
        )}
      </g>
    </svg>
  );
}

function Eye({
  clip,
  eye,
  pupilRef,
  lidRef,
  ink,
}: {
  clip: string;
  eye: { cx: number; cy: number; rx: number; ry: number };
  pupilRef: RefObject<SVGGElement | null>;
  lidRef: RefObject<SVGEllipseElement | null>;
  ink: string;
}) {
  return (
    <g clipPath={`url(#${clip})`}>
      <ellipse cx={eye.cx} cy={eye.cy} rx={eye.rx} ry={eye.ry} fill="#f4f7fa" />
      <g ref={pupilRef}>
        <circle cx={eye.cx} cy={eye.cy} r={PUPIL_R} fill={ink} />
        <circle cx={eye.cx + 0.75} cy={eye.cy - 0.85} r={0.75} fill="#fff" />
      </g>
      <ellipse ref={lidRef} cx={eye.cx} cy={eye.cy} rx={eye.rx} ry={eye.ry} fill="#232a33" opacity={0} />
    </g>
  );
}

function Brows({ face, ink }: { face: KettleFace; ink: string }) {
  const stroke = { fill: "none", stroke: ink, strokeWidth: 1.8, strokeLinecap: "round" as const };
  if (face === "warning") {
    return (
      <g {...stroke}>
        <path d="M33 49.5 L43 53.2" />
        <path d="M63 49.5 L53 53.2" />
      </g>
    );
  }
  if (face === "confused") {
    return (
      <g {...stroke}>
        <path d="M33 53.2 Q38.2 47.2 44.2 51" />
        <path d="M52 53.4 H63" />
      </g>
    );
  }
  if (face === "thinking") {
    return (
      <g {...stroke} strokeWidth={1.7}>
        <path d="M33.5 52.4 H43.5" />
        <path d="M52.5 52.2 Q58 47.2 63.5 51" />
      </g>
    );
  }
  if (face === "sleepy") {
    return (
      <g {...stroke} strokeWidth={1.6} opacity={0.8}>
        <path d="M34 54.2 Q39 52.8 44 54.2" />
        <path d="M52 54.2 Q57 52.8 62 54.2" />
      </g>
    );
  }
  if (face === "proud") {
    return (
      <g {...stroke} strokeWidth={1.7}>
        <path d="M33 53 Q38.2 49.2 44 52" />
        <path d="M52 52 Q57.8 49.2 63 53" />
      </g>
    );
  }
  return null;
}

function Mouth({ face, ink }: { face: KettleFace; ink: string }) {
  if (face === "warning") return <path d="M42 70.5 H54" stroke={ink} strokeWidth="2.1" strokeLinecap="round" />;
  if (face === "confused") {
    return <path d="M41 69 Q44.6 65.2 48 69 T55 69" fill="none" stroke={ink} strokeWidth="2" strokeLinecap="round" />;
  }
  if (face === "proud") return <path d="M39 66.5 Q48 77 57 66.5" fill="none" stroke={ink} strokeWidth="2.2" strokeLinecap="round" />;
  if (face === "sleepy") return <ellipse cx="48" cy="71.4" rx="2.1" ry="1.5" fill={ink} />;
  if (face === "thinking") {
    return <path d="M43 69.2 Q47.2 66.6 51 70" fill="none" stroke={ink} strokeWidth="2" strokeLinecap="round" />;
  }
  if (face === "steam") return <ellipse cx="48" cy="69" rx="2.6" ry="2.4" fill={ink} />;
  return <path d="M42 68 Q48 73.5 54 68" fill="none" stroke={ink} strokeWidth="2" strokeLinecap="round" />;
}

function usePrefersReducedMotion() {
  const [on, setOn] = useState(false);
  useEffect(() => {
    const mq = window.matchMedia("(prefers-reduced-motion: reduce)");
    const apply = () => setOn(mq.matches);
    apply();
    mq.addEventListener("change", apply);
    return () => mq.removeEventListener("change", apply);
  }, []);
  return on;
}

function useTabHidden() {
  const [hidden, setHidden] = useState(false);
  useEffect(() => {
    const apply = () => setHidden(document.hidden);
    apply();
    document.addEventListener("visibilitychange", apply);
    return () => document.removeEventListener("visibilitychange", apply);
  }, []);
  return hidden;
}
