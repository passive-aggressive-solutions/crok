import { useState, type InputHTMLAttributes } from "react";
import { Eye, EyeOff } from "lucide-react";
import { Input, Label } from "@/components/ui/input";
import { passwordFieldState, passwordMismatch } from "@/lib/auth/password-match";

type Tone = "app" | "marketing";

export type PasswordInputProps = {
  id: string;
  label: string;
  value: string;
  onChange: (value: string) => void;
  autoComplete?: string;
  minLength?: number;
  maxLength?: number;
  required?: boolean;
  placeholder?: string;
  disabled?: boolean;
  tone?: Tone;
  invalid?: boolean;
  describedBy?: string;
};

/**
 * One password box with a show/hide control. Hidden until the button is pressed.
 * The button is a real button so it is keyboard reachable and does not submit the form.
 */
export function PasswordInput({
  id,
  label,
  value,
  onChange,
  autoComplete,
  minLength,
  maxLength,
  required,
  placeholder,
  disabled,
  tone = "app",
  invalid,
  describedBy,
}: PasswordInputProps) {
  const [visible, setVisible] = useState(false);
  const state = passwordFieldState(visible);
  const shared: InputHTMLAttributes<HTMLInputElement> = {
    id,
    type: state.type,
    value,
    autoComplete,
    minLength,
    maxLength,
    required,
    placeholder,
    disabled,
    "aria-invalid": invalid || undefined,
    "aria-describedby": describedBy,
    onChange: (event) => onChange(event.target.value),
  };
  const toggle = (
    <button
      type="button"
      className={tone === "marketing" ? "pw-toggle" : "absolute right-1 top-1/2 inline-flex size-8 -translate-y-1/2 items-center justify-center rounded-sm text-muted hover:text-fg focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-border-strong"}
      aria-label={state.label}
      aria-pressed={state.pressed}
      aria-controls={id}
      disabled={disabled}
      onMouseDown={(event) => event.preventDefault()}
      onClick={() => setVisible((on) => !on)}
    >
      {visible ? <EyeOff className="size-4" aria-hidden /> : <Eye className="size-4" aria-hidden />}
    </button>
  );
  if (tone === "marketing") {
    return (
      <div className="mkt-field">
        <label htmlFor={id}>
          <span>{label}</span>
        </label>
        <div className="pw-wrap">
          <input {...shared} data-password-input="" className="pw-input" />
          {toggle}
        </div>
      </div>
    );
  }
  return (
    <div>
      <Label htmlFor={id}>{label}</Label>
      <div className="relative">
        <Input {...shared} data-password-input="" className="pr-11" />
        {toggle}
      </div>
    </div>
  );
}

export type PasswordConfirmProps = {
  id: string;
  password: string;
  confirm: string;
  onPassword: (value: string) => void;
  onConfirm: (value: string) => void;
  passwordLabel?: string;
  confirmLabel?: string;
  autoComplete?: string;
  minLength?: number;
  maxLength?: number;
  required?: boolean;
  placeholder?: string;
  disabled?: boolean;
  tone?: Tone;
  /** After a submit attempt, an empty confirmation still shows the mismatch. */
  attempted?: boolean;
};

/** Password plus Confirm password. The mismatch line is the submit block. */
export function PasswordConfirm({
  id,
  password,
  confirm,
  onPassword,
  onConfirm,
  passwordLabel = "Password",
  confirmLabel = "Confirm password",
  autoComplete = "new-password",
  minLength,
  maxLength,
  required,
  placeholder,
  disabled,
  tone = "app",
  attempted = false,
}: PasswordConfirmProps) {
  const message = passwordMismatch(password, confirm);
  const show = Boolean(message && (attempted || confirm.length > 0));
  const describedBy = show ? `${id}-mismatch` : undefined;
  return (
    <>
      <PasswordInput
        id={id}
        label={passwordLabel}
        value={password}
        onChange={onPassword}
        autoComplete={autoComplete}
        minLength={minLength}
        maxLength={maxLength}
        required={required}
        placeholder={placeholder}
        disabled={disabled}
        tone={tone}
      />
      <PasswordInput
        id={`${id}-confirm`}
        label={confirmLabel}
        value={confirm}
        onChange={onConfirm}
        autoComplete={autoComplete}
        maxLength={maxLength}
        required={required}
        disabled={disabled}
        tone={tone}
        invalid={show}
        describedBy={describedBy}
      />
      {show ? (
        <p id={`${id}-mismatch`} className={tone === "marketing" ? "text-sm leading-6 text-danger" : "text-sm text-danger"} role="alert">
          {message}
        </p>
      ) : null}
    </>
  );
}
