import { useEffect, useRef } from "react";
import { Input, Select, Textarea } from "@/components/ui/input";
import { formatReviewHours, type ReviewSignerChoice } from "@/lib/contract-review-core";

/** Every date field uses this class. The shared width lives on `.review-date`. */
export const DATE_INPUT_CLASS = "review-date-input";

export function ReviewHours({ hours }: { hours: number }) {
  return (
    <span className="contract-review-hours" data-testid="review-hours">
      Hours {formatReviewHours(hours)}
    </span>
  );
}

export function ReviewDate({
  label,
  value,
  disabled,
  onChange,
}: {
  label: string;
  value: string;
  disabled: boolean;
  onChange: (value: string) => void;
}) {
  return (
    <label className="review-date">
      <span className="review-date-label">{label}</span>
      <Input
        type="date"
        aria-label={label}
        className={DATE_INPUT_CLASS}
        value={value}
        disabled={disabled}
        onChange={(e) => onChange(e.target.value)}
      />
    </label>
  );
}

export function ReviewNote({
  label,
  value,
  disabled,
  open,
  onOpen,
  onChange,
}: {
  label: string;
  value: string;
  disabled: boolean;
  open: boolean;
  onOpen: () => void;
  onChange: (value: string) => void;
}) {
  const ref = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${el.scrollHeight}px`;
  }, [value, open]);
  if (!open) {
    if (disabled) return null;
    return (
      <button
        type="button"
        className="contract-review-note inline-flex shrink-0 items-center text-sm text-muted underline-offset-2 hover:text-fg hover:underline max-xl:min-h-11 max-xl:px-1"
        onClick={onOpen}
      >
        + Add note
      </button>
    );
  }
  return (
    <Textarea
      ref={ref}
      aria-label={`${label} note`}
      rows={1}
      value={value}
      disabled={disabled}
      className="min-h-11 resize-none overflow-hidden"
      onChange={(e) => onChange(e.target.value)}
    />
  );
}

export function SignerSelect({
  label,
  value,
  options,
  disabled,
  onChange,
}: {
  label: string;
  value: string;
  options: readonly ReviewSignerChoice[];
  disabled: boolean;
  onChange: (userId: string) => void;
}) {
  const known = options.some((person) => person.userId === value);
  return (
    <label className="grid min-w-0 gap-1 text-sm">
      <Select aria-label={label} value={value} disabled={disabled} onChange={(e) => onChange(e.target.value)}>
        <option value="">Choose who signs</option>
        {!known && value ? <option value={value}>{value}</option> : null}
        {options.map((person) => (
          <option key={person.userId} value={person.userId}>
            {person.name} · {person.roleLabel}
          </option>
        ))}
      </Select>
    </label>
  );
}
