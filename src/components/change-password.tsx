import { useState, type FormEvent } from "react";
import { AccountButton } from "@/components/account-frame";
import "@/components/gate-chrome.css";
import { PasswordConfirm, PasswordInput } from "@/components/password-input";
import { changeAccountPassword } from "@/lib/auth/change-password";
import { passwordMismatch } from "@/lib/auth/password-match";

/** Security section: replace the password on this account. */
export function ChangePassword() {
  const [currentPassword, setCurrentPassword] = useState("");
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [attempted, setAttempted] = useState(false);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const mismatch = passwordMismatch(password, confirm);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setAttempted(true);
    if (mismatch) {
      setError("");
      return;
    }
    if (!event.currentTarget.reportValidity()) return;
    setBusy(true);
    setError("");
    const result = await changeAccountPassword({ currentPassword, newPassword: password, confirmPassword: confirm });
    setBusy(false);
    if (!result.ok) {
      setError(result.error);
      return;
    }
    window.location.assign("/mfa");
  }

  return (
    <form className="gate-form gate-card gate-card-embed" onSubmit={submit} data-testid="change-password">
      <p className="gate-kicker">Company Repository of Knowledge</p>
      <p className="gate-word font-display">CROK</p>
      <PasswordInput
        id="acct-current-pw"
        tone="marketing"
        label="Current password"
        value={currentPassword}
        onChange={setCurrentPassword}
        autoComplete="current-password"
        maxLength={128}
        required
      />
      <PasswordConfirm
        id="acct-new-pw"
        tone="marketing"
        passwordLabel="New password"
        password={password}
        confirm={confirm}
        onPassword={setPassword}
        onConfirm={setConfirm}
        autoComplete="new-password"
        minLength={12}
        maxLength={128}
        required
        placeholder="12 characters or more"
        attempted={attempted}
        disabled={busy}
      />
      {error ? <p className="gate-error" role="alert">{error}</p> : null}
      <AccountButton type="submit" disabled={busy || (attempted && Boolean(mismatch))}>
        {busy ? "Saving…" : "Change password"}
      </AccountButton>
    </form>
  );
}
