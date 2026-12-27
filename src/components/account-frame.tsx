import { useEffect, type ButtonHTMLAttributes, type ReactNode } from "react";
import { applyLook, readStoredLook } from "@/lib/look";

/**
 * The signed-out account shell: brand line, card, and the same field rhythm
 * as the public demo signup. Long steps scroll inside the card.
 */
export function AccountFrame({
  title,
  lede,
  wide,
  children,
}: {
  title?: string;
  lede?: ReactNode;
  wide?: boolean;
  children: ReactNode;
}) {
  // Signed out there are no saved prefs yet, so the look comes from this browser.
  useEffect(() => {
    const look = readStoredLook();
    if (look) applyLook(look, false);
  }, []);
  return (
    <main className="gate">
      <div className="gate-mesh" aria-hidden="true">
        <span className="gate-blob" />
        <span className="gate-blob" />
        <span className="gate-blob" />
      </div>
      <div className={wide ? "gate-card gate-card-wide" : "gate-card"}>
        <p className="gate-kicker">Company Repository of Knowledge</p>
        {title ? (
          <>
            <p className="gate-word font-display">CROK</p>
            <h1 className="gate-title font-display">{title}</h1>
          </>
        ) : (
          <h1 className="gate-word font-display">CROK</h1>
        )}
        {lede ? <div className="gate-lede">{lede}</div> : null}
        <div className="gate-body">{children}</div>
      </div>
    </main>
  );
}

export function AccountButton({
  variant = "solid",
  className,
  ...props
}: ButtonHTMLAttributes<HTMLButtonElement> & { variant?: "solid" | "ghost" }) {
  const tone = variant === "ghost" ? "gate-btn-ghost" : "gate-btn-solid";
  return <button className={["gate-btn", tone, className].filter(Boolean).join(" ")} {...props} />;
}
