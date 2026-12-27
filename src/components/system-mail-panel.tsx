import { useEffect, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { PasswordInput } from "@/components/password-input";
import { myAccess } from "@/lib/access";
import { diagnosticsAccess } from "@/lib/install-ops";
import { StickySaveBar } from "@/components/save/sticky-save-bar";
import { SMTP_PRESETS, type SmtpPreset } from "@/lib/system-mail-core";
import { getSystemMail, saveSystemMail, testSystemMail, type SystemMailView } from "@/lib/system-mail-settings";

const ACTIVE: Record<SystemMailView["active"], string> = {
  db: "Sending with the settings below.",
  env: "Sending with the server's SYSTEM_SMTP settings. Save settings here to override them.",
  console: "Log only: mail is written to the server log, not sent.",
  off: "Not set up. Password resets and notices can't be emailed yet.",
};

const input = "mt-1 w-full rounded-md border border-line bg-bg px-3 py-2 text-sm";

export function SystemMailPanel() {
  const [view, setView] = useState<SystemMailView | null>(null);
  const [err, setErr] = useState("");
  const blank = { preset: "brevo" as SmtpPreset, host: "", port: 587, username: "", password: "", clearPassword: false, fromAddress: "", enabled: false };
  const [form, setForm] = useState(blank);
  const [baseline, setBaseline] = useState(blank);
  const [testTo, setTestTo] = useState("");
  const [msg, setMsg] = useState("");
  const [saveError, setSaveError] = useState("");
  const [busy, setBusy] = useState<"" | "save" | "test">("");
  const access = useQuery({ queryKey: ["my-access"], queryFn: () => myAccess(), staleTime: 30_000 });
  const showTest = access.data ? diagnosticsAccess(access.data) !== "read" : false;

  const load = () =>
    getSystemMail()
      .then((v) => {
        setView(v);
        const next = { preset: v.preset, host: v.host, port: v.port, username: v.username, password: "", clearPassword: false, fromAddress: v.fromAddress, enabled: v.enabled };
        setForm(next);
        setBaseline(next);
      })
      .catch((e: Error) => setErr(e.message));
  useEffect(() => {
    void load();
  }, []);

  if (err) return <p className="mt-6 text-sm text-muted">System mail: {err}</p>;
  if (!view) return <p className="mt-6 text-sm text-muted">Loading system mail…</p>;

  const set = <K extends keyof typeof form>(k: K, val: (typeof form)[K]) => setForm((f) => ({ ...f, [k]: val }));
  const pickPreset = (p: SmtpPreset) => {
    const pr = SMTP_PRESETS[p];
    setForm((f) => ({ ...f, preset: p, host: pr.host || f.host, port: pr.port }));
  };
  const dirty = JSON.stringify(form) !== JSON.stringify(baseline);
  const save = async () => {
    setBusy("save");
    setSaveError("");
    try {
      await saveSystemMail({ data: form });
      await load();
    } catch (e) {
      setSaveError((e as Error).message);
    } finally {
      setBusy("");
    }
  };
  const test = async () => {
    setBusy("test");
    setMsg("");
    try {
      const r = await testSystemMail({ data: { to: testTo } });
      setMsg(r.ok ? r.message : `Test failed: ${r.message}`);
      await load();
    } catch (e) {
      setMsg((e as Error).message);
    } finally {
      setBusy("");
    }
  };

  return (
    <section className="mt-8 flex max-h-[calc(100dvh-var(--app-header,6rem)-4rem)] max-w-2xl flex-col overflow-hidden rounded-lg border border-line" data-help="system-mail">
      <div className="min-h-0 flex-1 overflow-y-auto p-5">
      <h2 className="font-display text-xl font-semibold">System mail</h2>
      <p className="mt-1 text-sm text-muted">
        The sender CROK uses for password resets, approvals and notices. Any SMTP relay works; the presets just fill in the server.
      </p>
      <p className="mt-2 text-sm">{ACTIVE[view.active]}</p>
      <div className="mt-4 grid gap-3 sm:grid-cols-2">
        <label className="text-sm">Provider
          <select className={input} value={form.preset} onChange={(e) => pickPreset(e.target.value as SmtpPreset)}>
            {Object.entries(SMTP_PRESETS).map(([k, p]) => <option key={k} value={k}>{p.label}</option>)}
          </select>
        </label>
        <label className="text-sm">SMTP server
          <input className={input} value={form.host} onChange={(e) => set("host", e.target.value)} placeholder="smtp-relay.brevo.com" />
        </label>
        <label className="text-sm">Port
          <input className={input} type="number" value={form.port} onChange={(e) => set("port", Number(e.target.value) || 587)} />
        </label>
        <label className="text-sm">Username
          <input className={input} value={form.username} onChange={(e) => set("username", e.target.value)} autoComplete="off" />
        </label>
        <div className="text-sm">
          <PasswordInput
            id="system-mail-password"
            label="Password"
            value={form.password}
            onChange={(value) => set("password", value)}
            autoComplete="new-password"
            maxLength={256}
            placeholder={view.hasPassword ? "Saved. Leave blank to keep it" : ""}
          />
          {view.hasPassword && (
            <span className="mt-1 flex items-center gap-2 text-xs text-muted">
              <input type="checkbox" checked={form.clearPassword} onChange={(e) => set("clearPassword", e.target.checked)} /> Remove the saved password
            </span>
          )}
        </div>
        <label className="text-sm">From address
          <input className={input} value={form.fromAddress} onChange={(e) => set("fromAddress", e.target.value)} placeholder="Your Company <no-reply@example.com>" />
        </label>
      </div>
      <label className="mt-3 flex items-center gap-2 text-sm">
        <input type="checkbox" checked={form.enabled} onChange={(e) => set("enabled", e.target.checked)} /> Use these settings
      </label>
      {showTest ? (
      <div className="mt-4 flex flex-wrap items-center gap-3">
        <input className="w-[18rem] max-w-full rounded-md border border-line bg-bg px-3 py-2 text-sm" type="email" value={testTo} onChange={(e) => setTestTo(e.target.value)} placeholder="Send a test to…" />
        <button type="button" disabled={busy !== "" || !testTo} onClick={test} className="rounded-md border border-line px-4 py-2 text-sm disabled:opacity-50">
          {busy === "test" ? "Sending…" : "Send test"}
        </button>
      </div>
      ) : null}
      {msg && <p className="mt-3 text-sm" role="status">{msg}</p>}
      {view.lastTest && (
        <p className="mt-2 text-xs text-muted">
          Last test {new Date(view.lastTest.at).toLocaleString()}: {view.lastTest.ok ? "OK" : "failed"}. {view.lastTest.message}
        </p>
      )}
      </div>
      <StickySaveBar
        edge="bottom"
        className="px-5"
        dirty={dirty}
        pending={busy === "save"}
        error={saveError || null}
        onSave={() => void save()}
        onDiscard={() => { setForm(baseline); setSaveError(""); }}
      />
    </section>
  );
}
