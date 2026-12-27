import { Input } from "@/components/ui/input";
import { cn } from "@/lib/cn";
import { MANAGEMENT_METHODS, managementMethodLabel, managementMethodOf, type ManagementMethod } from "@/lib/management-core";
import type { LaborBasis } from "@/lib/parts-labor";

type Mode = "rate" | "fixed";

/**
 * Profit is percentages or price-list hours. Both keep the labor and material
 * margins. Inhouse management and Field management are chosen here, one method
 * each. Section hours are entered on the section when the method is by the hour.
 */
export function ProfitBasisFields({
  name,
  basis,
  labor,
  material,
  mode,
  fixedValue,
  disabled,
  inhouseMethod,
  inhousePct,
  fieldMethod,
  fieldPct,
  onBasis,
  onLabor,
  onMaterial,
  onMode,
  onFixed,
  onInhouseMethod,
  onInhousePct,
  onFieldMethod,
  onFieldPct,
  misc,
  onMisc,
}: {
  name: string;
  basis: LaborBasis;
  labor: string;
  material: string;
  mode?: Mode;
  fixedValue?: string;
  disabled?: boolean;
  inhouseMethod: ManagementMethod;
  inhousePct: string;
  fieldMethod: ManagementMethod;
  fieldPct: string;
  onBasis: (basis: LaborBasis) => void;
  onLabor: (value: string) => void;
  onMaterial: (value: string) => void;
  onMode?: (mode: Mode) => void;
  onFixed?: (value: string) => void;
  onInhouseMethod: (method: ManagementMethod) => void;
  onInhousePct: (value: string) => void;
  onFieldMethod: (method: ManagementMethod) => void;
  onFieldPct: (value: string) => void;
  /** Miscellaneous allowance. 0.045 is 4.5%. Stays editable when profit is a fixed amount. */
  misc: string;
  onMisc: (value: string) => void;
}) {
  const percentages = basis !== "hours";
  const fixed = percentages && mode === "fixed";
  const marginsOff = Boolean(disabled) || fixed;
  return (
    <fieldset className="space-y-3" data-testid="profit-basis" disabled={disabled}>
      <legend className="text-xs font-semibold uppercase tracking-[0.16em] text-muted">Profit</legend>
      <p className="text-xs text-muted">
        Percentages use a labor margin and a material margin. Price-list hours prices labor from the linked hour rates, then those margins still apply. Inhouse management and Field management are separate: a percentage of section cost, or section hours at the Lists rate.
      </p>
      <div className="flex flex-wrap gap-x-6 gap-y-2">
        <label className="flex items-center gap-2 text-sm text-fg">
          <input
            type="radio"
            name={name}
            className="size-6 accent-primary"
            checked={percentages}
            onChange={() => onBasis("percent")}
          />
          Percentages
        </label>
        <label className="flex items-center gap-2 text-sm text-fg">
          <input
            type="radio"
            name={name}
            className="size-6 accent-primary"
            checked={!percentages}
            data-testid="profit-basis-hours"
            onChange={() => onBasis("hours")}
          />
          Price-list hours
        </label>
      </div>
      {onMode ? (
        <label className="block max-w-[10rem] text-sm text-fg">
          Mode
          <select
            className={cn("mt-1 h-10 w-full rounded-md border border-border bg-surface px-2 text-sm")}
            value={mode === "fixed" ? "fixed" : "rate"}
            disabled={disabled || !percentages}
            onChange={(e) => onMode(e.target.value === "fixed" ? "fixed" : "rate")}
          >
            <option value="rate">Rate (%)</option>
            <option value="fixed">Fixed ($)</option>
          </select>
        </label>
      ) : null}
      {fixed && onFixed ? (
        <label className="block max-w-xs text-sm text-fg">
          Profit amount
          <Input className="mt-1" inputMode="decimal" value={fixedValue ?? ""} disabled={disabled} onChange={(e) => onFixed(e.target.value)} />
        </label>
      ) : null}
      <div className="grid gap-3 sm:grid-cols-3">
        <label className="block text-sm text-fg">
          Labor profit margin
          <Input
            className="mt-1"
            inputMode="decimal"
            aria-label="Labor profit margin"
            data-testid="labor-profit-margin"
            value={labor}
            disabled={marginsOff}
            onChange={(e) => onLabor(e.target.value)}
          />
        </label>
        <label className="block text-sm text-fg">
          Material profit margin
          <Input
            className="mt-1"
            inputMode="decimal"
            aria-label="Material profit margin"
            data-testid="material-profit-margin"
            value={material}
            disabled={marginsOff}
            onChange={(e) => onMaterial(e.target.value)}
          />
        </label>
        <label className="block text-sm text-fg">
          MISC
          <Input
            className="mt-1"
            inputMode="decimal"
            aria-label="MISC"
            data-testid="misc-pct"
            value={misc}
            disabled={disabled}
            onChange={(e) => onMisc(e.target.value)}
          />
        </label>
      </div>
      <p className="text-xs text-muted">
        MISC is an allowance on material cost for lines that apply it. Markup is taken on that cost plus the allowance. 0.045 is 4.5%. It is not applied to labor. 0 adds nothing.
      </p>
      {fixed ? (
        <p className="text-xs text-muted">A fixed profit is one dollar amount. The two margins apply when the mode is a rate.</p>
      ) : null}
      {!percentages ? (
        <p className="text-xs text-muted" data-testid="profit-basis-hours-note">
          Labor cost is each stored hour type times the rate linked on Lists / Labor. EN, SH, and SU/DB keep the imported estimating rate until they are linked. A missing rate counts as $0. Labor profit margin applies to that labor cost. Material profit margin applies to material list prices plus MISC when the line applies it. Management is not marked up by those margins. Overhead, tax, and the business multiplier stay as they are.
        </p>
      ) : (
        <p className="text-xs text-muted">
          Labor profit margin applies to labor. Material profit margin applies to material. The same rate on both matches today's single Profit percentage. Management uses the section cost before these margins.
        </p>
      )}
      <ManagementLegFields
        title="Inhouse management"
        method={inhouseMethod}
        pct={inhousePct}
        disabled={disabled}
        methodTestId="inhouse-management-method"
        pctTestId="inhouse-management-pct"
        onMethod={onInhouseMethod}
        onPct={onInhousePct}
      />
      <ManagementLegFields
        title="Field management"
        method={fieldMethod}
        pct={fieldPct}
        disabled={disabled}
        methodTestId="field-management-method"
        pctTestId="field-management-pct"
        onMethod={onFieldMethod}
        onPct={onFieldPct}
      />
    </fieldset>
  );
}

function ManagementLegFields({
  title,
  method,
  pct,
  disabled,
  methodTestId,
  pctTestId,
  onMethod,
  onPct,
}: {
  title: string;
  method: ManagementMethod;
  pct: string;
  disabled?: boolean;
  methodTestId: string;
  pctTestId: string;
  onMethod: (method: ManagementMethod) => void;
  onPct: (value: string) => void;
}) {
  const percent = method !== "hour";
  return (
    <div className="grid gap-2 sm:grid-cols-[minmax(0,1fr)_8rem]" data-testid={`${methodTestId}-row`}>
      <label className="block text-sm text-fg">
        {title}
        <select
          className={cn("mt-1 h-10 w-full rounded-md border border-border bg-surface px-2 text-sm")}
          aria-label={title}
          data-testid={methodTestId}
          value={method}
          disabled={disabled}
          onChange={(e) => onMethod(managementMethodOf(e.target.value))}
        >
          {MANAGEMENT_METHODS.map((option) => (
            <option key={option} value={option}>
              {managementMethodLabel(option)}
            </option>
          ))}
        </select>
      </label>
      {percent ? (
        <label className="block text-sm text-fg">
          Percentage
          <Input
            className="mt-1"
            inputMode="decimal"
            aria-label={`${title} percentage`}
            data-testid={pctTestId}
            value={pct}
            disabled={disabled}
            onChange={(e) => onPct(e.target.value)}
          />
        </label>
      ) : (
        <p className="self-end pb-2 text-xs text-muted">Hours go on each section.</p>
      )}
    </div>
  );
}
