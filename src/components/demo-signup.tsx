import { useEffect, useRef, useState, type FormEvent } from "react";
import { AccountButton } from "@/components/account-frame";
import { PasswordConfirm } from "@/components/password-input";
import { getIndustryDemoCaptcha, startIndustryDemo } from "@/lib/industry-demo";
import { passwordMismatch } from "@/lib/auth/password-match";

const TURNSTILE_SCRIPT = "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit";
const TURNSTILE_ERROR = "Please complete the check and try again.";

type TurnstileApi = {
  render: (el: HTMLElement, opts: Record<string, unknown>) => string;
  remove: (id: string) => void;
  reset: (id: string) => void;
};

function turnstileOnWindow(): TurnstileApi | null {
  if (typeof window === "undefined") return null;
  return (window as Window & { turnstile?: TurnstileApi }).turnstile ?? null;
}

/** Same limit the server enforces (src/lib/industry-demo/leads.ts). */
const DEMO_NOTE_MAX = 1000;

type Industry = { id: string; label: string; blurb: string };

/**
 * Public home-page form. It creates nothing until the confirmation link is used.
 */
export function DemoSignup({ industries }: { industries: Industry[] }) {
  const [industryId, setIndustryId] = useState(industries[0]?.id ?? "");
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [wantsContact, setWantsContact] = useState(false);
  const [note, setNote] = useState("");
  const [attempted, setAttempted] = useState(false);
  const [pending, setPending] = useState(false);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [siteKey, setSiteKey] = useState<string | null>(null);
  const [turnstileToken, setTurnstileToken] = useState("");
  const box = useRef<HTMLDivElement>(null);
  const widgetId = useRef("");
  const mismatch = passwordMismatch(password, confirm);

  useEffect(() => {
    let cancelled = false;
    void getIndustryDemoCaptcha()
      .then((row) => {
        if (!cancelled) setSiteKey(row.siteKey);
      })
      .catch(() => {
        if (!cancelled) setSiteKey(null);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    if (!siteKey || !box.current) return;
    const el = box.current;
    const key = siteKey;
    let cancelled = false;

    function mount() {
      if (cancelled || widgetId.current) return;
      const api = turnstileOnWindow();
      if (!api) return;
      widgetId.current = api.render(el, {
        sitekey: key,
        callback: (value: string) => setTurnstileToken(value),
        "expired-callback": () => setTurnstileToken(""),
        "error-callback": () => setTurnstileToken(""),
      });
    }

    let script = document.querySelector<HTMLScriptElement>("script[data-crok-demo-turnstile]");
    if (!script) {
      script = document.createElement("script");
      script.src = TURNSTILE_SCRIPT;
      script.async = true;
      script.defer = true;
      script.dataset.crokDemoTurnstile = "1";
      document.head.appendChild(script);
    }
    script.addEventListener("load", mount);
    if (turnstileOnWindow()) mount();

    return () => {
      cancelled = true;
      script?.removeEventListener("load", mount);
      const api = turnstileOnWindow();
      if (widgetId.current && api) api.remove(widgetId.current);
      widgetId.current = "";
    };
  }, [siteKey]);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setAttempted(true);
    if (mismatch) {
      setError("");
      setMessage("");
      return;
    }
    if (!event.currentTarget.reportValidity()) return;
    if (siteKey && !turnstileToken) {
      setError(TURNSTILE_ERROR);
      setMessage("");
      return;
    }
    setPending(true);
    setError("");
    setMessage("");
    try {
      const result = await startIndustryDemo({
        data: {
          industryId,
          name,
          email,
          password,
          confirmPassword: confirm,
          turnstileToken,
          wantsContact,
          message: note.trim(),
        },
      });
      if (result.ok) {
        setMessage(result.message);
        setPassword("");
        setConfirm("");
        setNote("");
        setTurnstileToken("");
        setAttempted(false);
        const api = turnstileOnWindow();
        if (widgetId.current && api) api.reset(widgetId.current);
      } else {
        setError(result.error);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "The demo could not be started.");
    } finally {
      setPending(false);
    }
  }

  if (!industries.length) return null;
  return (
    <form onSubmit={submit} className="mkt-signup" data-testid="demo-signup">
      <div className="mkt-industries" role="tablist" aria-label="Demo industry">
        {industries.map((industry) => {
          const on = industry.id === industryId;
          return (
            <button
              key={industry.id}
              type="button"
              role="tab"
              aria-selected={on}
              className={on ? "mkt-industry is-on" : "mkt-industry"}
              onClick={() => setIndustryId(industry.id)}
            >
              <span className="mkt-industry-name">{industry.label}</span>
              <span className="mkt-industry-state">{on ? "Selected" : "Open demo"}</span>
            </button>
          );
        })}
      </div>
      <p className="mkt-lede">{industries.find((row) => row.id === industryId)?.blurb}</p>
      <label className="mkt-field">
        <span>Name</span>
        <input
          value={name}
          autoComplete="name"
          maxLength={80}
          onChange={(event) => setName(event.target.value)}
          required
        />
      </label>
      <label className="mkt-field">
        <span>Email</span>
        <input
          type="email"
          value={email}
          autoComplete="email"
          maxLength={320}
          onChange={(event) => setEmail(event.target.value)}
          required
        />
      </label>
      <PasswordConfirm
        id="demo-password"
        tone="marketing"
        password={password}
        confirm={confirm}
        onPassword={setPassword}
        onConfirm={setConfirm}
        minLength={12}
        maxLength={128}
        required
        attempted={attempted}
        disabled={pending}
      />
      <label className="mkt-field">
        <span>
          Message <em className="mkt-optional">(optional, {DEMO_NOTE_MAX} characters)</em>
        </span>
        <textarea
          value={note}
          rows={2}
          maxLength={DEMO_NOTE_MAX}
          onChange={(event) => setNote(event.target.value)}
          disabled={pending}
          data-testid="demo-message"
        />
      </label>
      <label className="mkt-check">
        <input
          type="checkbox"
          checked={wantsContact}
          onChange={(event) => setWantsContact(event.target.checked)}
          disabled={pending}
          data-testid="demo-contact-me"
        />
        <span>I'd like someone to contact me</span>
      </label>
      {siteKey ? (
        <div className="mkt-field" data-testid="demo-turnstile">
          <span>Check</span>
          <div ref={box} className="mkt-turnstile" />
        </div>
      ) : null}
      <AccountButton type="submit" disabled={pending || (attempted && Boolean(mismatch))}>
        {pending ? "Sending…" : "Email me a confirmation"}
      </AccountButton>
      {message ? <p className="text-sm leading-6 text-fg">{message}</p> : null}
      {error ? <p className="text-sm leading-6 text-danger">{error}</p> : null}
    </form>
  );
}
