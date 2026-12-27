import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useMemo, useState } from "react";
import { AppShell } from "@/components/app-shell";
import { MfgNotifySettings } from "@/components/mfg-notices";
import { ChangePassword } from "@/components/change-password";
import { MfaMethodsPanel } from "@/components/mfa-methods-panel";
import { PasskeyOnlySetting } from "@/components/passkey-only-setting";
import { BannerMutes } from "@/components/banners-desk";
import { MeTabs } from "@/components/me-tabs";
import { SignedInDevices } from "@/components/signed-in-devices";
import { TimeRules } from "@/components/time-rules";
import { MultiSelect } from "@/components/multi-select";
import { Button } from "@/components/ui/button";
import { LanOnlySetting } from "@/components/lan-only-setting";
import { useAutoSave } from "@/components/save/use-auto-save";
import { MutationStatus, SaveStatus } from "@/components/save/save-status";
import { StickySaveBar } from "@/components/save/sticky-save-bar";
import { Label, Select } from "@/components/ui/input";
import { listAssistantModes, setAssistantMode, setAssistantModeEverywhere } from "@/lib/assistant";
import { ASSIST_MODES_KEY, useAssistant } from "@/components/assistant-panel";
import {
  DEFAULT_HELP_MODE,
  GLOBAL_HELP_MODULE,
  HELP_MODE_HINT,
  HELP_MODE_LABEL,
  HELP_MODES,
  HELP_MODULES,
  resolveHelpMode,
  type HelpMode,
} from "@/lib/help/help-mode";
import { CallPhoneSettings } from "@/components/call-phone-settings";
import { ALL_CATALOG, isAllCatalogs, useCatalogPrefs } from "@/lib/catalog-prefs";
import { getChatPrefs, setChatPrefs } from "@/lib/chat";
import { listShopCatalogs } from "@/lib/shop-catalogs";
import {
  PALETTE_LABELS,
  PALETTES,
  THEME_SLOTS,
  THEME_VARS,
  applyPalette,
  blocksSave,
  contrastReport,
  paletteFor,
  parsePalette,
  type Palette,
  type ThemeSlot,
} from "@/lib/theme";
import { presentTheme, inkFor } from "@/lib/theme-cvd";
import { getDesktopPrefs, setDesktopPrefs } from "@/lib/desktop-prefs";
import type { DesktopStyle } from "@/lib/desktop-style";
import { getGamepadPrefs, setGamepadPrefs } from "@/lib/gamepad-prefs";
import { getTempUnit, setTempUnit, type TempUnit } from "@/lib/user-prefs";
import { LinkCubbySettings } from "@/features/link-cubby/LinkCubbySettings";
import { getUserTheme, setUserTheme } from "@/lib/user-theme";
import { useCurrentUserState } from "@/lib/auth/use-current-user";
import { cn } from "@/lib/cn";

const SETTINGS_TABS = [
  ["profile", "Profile"],
  ["shift", "My Shift"],
  ["security", "Security"],
  ["workspace", "Workspace"],
  ["notifications", "Notifications"],
  ["integrations", "Integrations"],
] as const;

export const Route = createFileRoute("/me/settings")({
  validateSearch: (search: Record<string, unknown>) => {
    const raw = typeof search.tab === "string" ? search.tab : "profile";
    const tab = SETTINGS_TABS.some((row) => row[0] === raw) ? raw : "profile";
    return { tab };
  },
  component: MeSettingsPage,
});

/** S-13: the user's own settings (was /me before ME became the homepage). */
function MeSettingsPage() {
  const { tab } = Route.useSearch();
  const navigate = useNavigate();
  const { user } = useCurrentUserState();
  const first = (user?.displayName || "").trim().split(/\s+/)[0];
  const title = first ? `${first}'s Settings` : "Your settings";
  const qc = useQueryClient();
  const themeQ = useQuery({ queryKey: ["user-theme"], queryFn: () => getUserTheme() });
  const shopCatalogsQ = useQuery({
    queryKey: ["shop-catalogs"],
    queryFn: () => listShopCatalogs(),
  });
  const tempQ = useQuery({ queryKey: ["temp-unit"], queryFn: () => getTempUnit() });
  const padQ = useQuery({ queryKey: ["gamepad-prefs"], queryFn: () => getGamepadPrefs() });
  const chatQ = useQuery({ queryKey: ["chat-prefs"], queryFn: () => getChatPrefs() });
  const material = useCatalogPrefs("material");
  const manufacture = useCatalogPrefs("manufacture");
  const [custom, setCustom] = useState<Palette | null>(null);
  const [note, setNote] = useState<string | null>(null);

  const saved = themeQ.data;
  const slot = saved?.slot ?? "1";
  const draftCustom = custom ?? saved?.custom ?? paletteFor("1");
  const live = paletteFor(slot === "custom" ? "custom" : slot, draftCustom);
  const hits = useMemo(() => contrastReport(live), [live]);
  const blocked = slot === "custom" && blocksSave(hits);
  const typeOpts = (shopCatalogsQ.data ?? []).filter((row) => !row.retiredAt).map((row) => row.name);

  const colorBlind = saved?.colorBlind === true;
  const saveTheme = useMutation({
    mutationFn: (data: { slot: ThemeSlot; custom?: Palette; colorBlind?: boolean }) =>
      setUserTheme({
        data: {
          slot: data.slot,
          custom: data.custom ?? draftCustom,
          colorBlind: data.colorBlind ?? colorBlind,
        },
      }),
    onSuccess: (next) => {
      qc.setQueryData(["user-theme"], next);
      applyPalette(paletteFor(next.slot, next.custom), true, next.colorBlind);
      const label = next.slot === "1" ? "Graphite. Safe default." : `Using ${PALETTE_LABELS[next.slot]}.`;
      setNote(next.colorBlind ? `${label} Color-blind safe is on.` : label);
    },
  });

  const saveChat = useMutation({
    mutationFn: (data: {
      showActive: boolean;
      ring: boolean;
      defaultMedia: "audio" | "video";
      notifyMessages?: boolean;
      notifyMentions?: boolean;
      notifyCalls?: boolean;
      notifyPrivateBody?: boolean;
    }) => setChatPrefs({ data }),
    onSuccess: (next) => qc.setQueryData(["chat-prefs"], next),
  });

  const saveTemp = useMutation({
    mutationFn: (unit: TempUnit) => setTempUnit({ data: { unit } }),
    onSuccess: (unit) => qc.setQueryData(["temp-unit"], unit),
  });

  const deskQ = useQuery({
    queryKey: ["desktop-prefs"],
    queryFn: () => getDesktopPrefs(),
    staleTime: 30_000,
  });
  const deskSaved = deskQ.data?.style ?? "classic";
  const [deskDraft, setDeskDraft] = useState<DesktopStyle | null>(null);
  const deskValue = deskDraft ?? deskSaved;
  const deskSave = useAutoSave({
    value: deskValue,
    saved: deskSaved,
    mode: "instant",
    enabled: deskQ.isSuccess,
    onSave: async (style) => {
      const next = await setDesktopPrefs({ data: { style } });
      qc.setQueryData(["desktop-prefs"], next);
      setDeskDraft(null);
    },
  });

  const savePad = useMutation({
    mutationFn: (enabled: boolean) => setGamepadPrefs({ data: { enabled, map: padQ.data?.map } }),
    onSuccess: (next) => qc.setQueryData(["gamepad-prefs"], next),
  });

  function pickSlot(next: ThemeSlot) {
    const on = next === "safe" ? true : colorBlind;
    const pal = paletteFor(next, draftCustom);
    qc.setQueryData(["user-theme"], (cur: { slot: ThemeSlot; custom: Palette; colorBlind: boolean } | undefined) => ({
      slot: next,
      custom: cur?.custom ?? draftCustom,
      colorBlind: on,
    }));
    applyPalette(pal, true, on);
    if (next === "custom") {
      const hitsNow = contrastReport(on ? presentTheme(pal, true).palette : pal);
      if (blocksSave(hitsNow)) {
        setNote("Text and background are the same. Change one so the desk stays readable.");
        return;
      }
    }
    saveTheme.mutate({ slot: next, custom: draftCustom, colorBlind: on });
  }

  function setColorBlind(next: boolean) {
    qc.setQueryData(["user-theme"], (cur: { slot: ThemeSlot; custom: Palette; colorBlind: boolean } | undefined) => ({
      slot,
      custom: cur?.custom ?? draftCustom,
      colorBlind: next,
    }));
    applyPalette(paletteFor(slot, draftCustom), true, next);
    saveTheme.mutate({ slot, custom: draftCustom, colorBlind: next });
    setNote(next ? "Color-blind safe is on." : "Color-blind safe is off.");
  }

  function patchCustom(key: keyof Palette, value: string) {
    const next = parsePalette({ ...draftCustom, [key]: value });
    setCustom(next);
    applyPalette(next, true, colorBlind);
  }

  function setCatalog(next: string[]) {
    const wantsAll = next.includes("All");
    const types = next.filter((n) => n !== "All");
    const allOn = isAllCatalogs(material.catalogs);
    const value = (wantsAll && !allOn) || types.length === 0 ? [ALL_CATALOG] : types;
    material.setCatalogs(value);
    manufacture.setCatalogs(value);
  }

  return (
    <AppShell>
      <div className="touch-form" data-testid="me-settings">
      <MeTabs />
      <h1 className="font-display text-3xl font-semibold tracking-tight">{title}</h1>
      <div className="mt-4" data-testid="settings-tabs">
        <label className="mb-2 block text-sm text-muted md:hidden">
          Section
          <select
            className="mt-1 h-10 w-full rounded-md border border-border bg-bg px-2"
            aria-label="Settings section"
            value={tab}
            onChange={(event) => void navigate({ to: "/me/settings", search: { tab: event.target.value as typeof tab } })}
          >
            {SETTINGS_TABS.map(([id, label]) => <option key={id} value={id}>{label}</option>)}
          </select>
        </label>
        <div className="hidden gap-1 md:flex" role="tablist">
          {SETTINGS_TABS.map(([id, label]) => (
            <button
              key={id}
              type="button"
              role="tab"
              aria-selected={tab === id}
              className={cn("h-9 rounded-md px-3 text-sm font-semibold", tab === id ? "bg-primary text-primary-fg" : "bg-raised text-fg")}
              onClick={() => void navigate({ to: "/me/settings", search: { tab: id } })}
            >
              {label}
            </button>
          ))}
        </div>
      </div>
      {tab === "profile" ? (
        <p className="mt-4 text-sm text-muted" data-testid="settings-profile">Signed in as {user?.displayName || user?.primaryEmail || "this account"}.</p>
      ) : null}
      {tab === "shift" ? (
      <div data-help="opt-time">
        <TimeRules />
      </div>
      ) : null}

      {tab === "security" ? (
      <section className="mt-8 max-w-3xl rounded-xl border border-border bg-surface p-4" data-testid="account-security">
        <h2 className="font-display text-xl font-semibold tracking-tight">Security</h2>
        <p className="mt-1 text-sm text-muted">
          Devices that have passed the authenticator for this account. Resetting the authenticator still clears every device.
        </p>
        <div className="mt-4">
          <SignedInDevices />
        </div>
        <div className="mt-6 border-t border-border pt-4">
          <MfaMethodsPanel mode="settings" />
        </div>
        <div className="mt-6 border-t border-border pt-4 empty:hidden">
          <PasskeyOnlySetting />
        </div>
        <div className="mt-6 border-t border-border pt-4">
          <h3 className="font-display text-lg font-semibold tracking-tight">Password</h3>
          <p className="mt-1 text-sm text-muted">
            Type the new password twice. It has to match. Saving signs other devices out, then this browser asks for the authenticator again.
          </p>
          <ChangePassword />
        </div>
        <LanOnlySetting />
      </section>
      ) : null}

      {tab === "notifications" ? <MfgNotifySettings /> : null}
      {tab === "workspace" ? (
      <>
      <section className="mt-8 max-w-3xl rounded-xl border border-border bg-surface p-4" data-help="opt-appearance">
        <div className="flex items-center justify-between gap-3">
          <h2 className="font-display text-xl font-semibold tracking-tight">Appearance</h2>
          <MutationStatus pending={saveTheme.isPending} error={saveTheme.isError} success={saveTheme.isSuccess} onRetry={() => pickSlot(slot)} />
        </div>
        <p className="mt-1 text-sm text-muted">
          Colors, catalogs, and the knobs this desk remembers for you. Palette 1 is always the way
          back if a custom set goes sideways.
        </p>
        <p className="mt-1 text-sm text-muted">Five shop palettes, one color-blind safe palette, and one custom. Graphite is #1.</p>
        <div className="mt-4 grid grid-cols-2 gap-2 sm:grid-cols-3">
          {THEME_SLOTS.map((id) => {
            const pal = id === "custom" ? draftCustom : PALETTES[id];
            const on = slot === id;
            return (
              <button
                key={id}
                type="button"
                data-testid={`palette-${id}`}
                onClick={() => pickSlot(id)}
                className={cn(
                  "rounded-lg border px-3 py-2 text-left",
                  on ? "border-primary bg-raised" : "border-border hover:border-border-strong",
                )}
              >
                <span className="flex items-center gap-2">
                  <span
                    className="inline-flex size-8 overflow-hidden rounded-sm border border-border"
                    aria-hidden
                  >
                    <span className="h-full w-1/2" style={{ background: pal.bg }} />
                    <span className="h-full w-1/2" style={{ background: pal.primary }} />
                  </span>
                  <span>
                    <span className="block text-[10px] uppercase tracking-wide text-muted">
                      {id === "custom" || id === "safe" ? (id === "safe" ? "Safe" : "Custom") : `#${id}`}
                    </span>
                    <span className="text-sm font-medium">{PALETTE_LABELS[id]}</span>
                  </span>
                </span>
              </button>
            );
          })}
        </div>
        <label className="mt-4 flex min-h-10 items-center gap-2 text-sm">
          <input
            type="checkbox"
            className="size-4"
            checked={colorBlind}
            data-testid="color-blind-toggle"
            onChange={(event) => setColorBlind(event.target.checked)}
          />
          Color-blind safe
        </label>
        <p className="mt-1 text-xs text-muted">
          Status colors stay apart when red, green, and brown blend, and lines get stronger. It sits on any palette, including a split page or a pop-out.
        </p>
        <CvdSwatches palette={live} />
        <div className="mt-3 flex flex-wrap gap-2">
          <Button type="button" size="sm" variant="secondary" onClick={() => pickSlot("1")}>
            Restore Graphite (#1)
          </Button>
        </div>
        <div className="mt-4 w-fit" data-testid="desktop-style">
          <div className="flex items-center gap-3">
            <h3 className="text-sm font-medium">Desktop style</h3>
            <SaveStatus status={deskSave.status} onRetry={deskSave.retry} />
          </div>
          <p className="mt-1 max-w-md text-sm text-muted">
            Classic is this desk. Mint uses a bottom panel and a menu. Illustrated keeps this desk with a bright, illustrated look. Modules stay the same.
          </p>
          <div role="radiogroup" aria-label="Desktop style" className="mt-2 flex w-fit gap-1">
            {(["classic", "mint", "illustrated"] as const).map((id) => (
              <button
                key={id}
                type="button"
                role="radio"
                aria-checked={deskValue === id}
                data-testid={`desktop-style-${id}`}
                className={cn(
                  "h-9 rounded-sm border-b-2 px-3 text-sm",
                  deskValue === id ? "border-fg bg-raised font-medium" : "border-transparent text-muted",
                )}
                onClick={() => setDeskDraft(id)}
              >
                {id === "classic" ? "Classic" : id === "mint" ? "Mint" : "Illustrated"}
              </button>
            ))}
          </div>
        </div>
        {slot === "custom" ? (
          <div className="mt-4 grid grid-cols-2 gap-3 sm:grid-cols-3">
            {THEME_VARS.map((v) => (
              <label key={v.key} className="block text-[10px] uppercase tracking-wide text-muted">
                {v.label}
                <span className="mt-1 flex items-center gap-2">
                  <input
                    type="color"
                    className="h-8 w-10 cursor-pointer rounded-sm border border-border bg-bg"
                    value={draftCustom[v.key]}
                    onChange={(e) => patchCustom(v.key, e.target.value)}
                  />
                  <span className="font-mono text-xs text-fg">{draftCustom[v.key]}</span>
                </span>
              </label>
            ))}
          </div>
        ) : null}
        {hits.some((h) => h.warn) ? (
          <ul className="mt-3 space-y-1 text-xs">
            {hits
              .filter((h) => h.warn)
              .map((h) => (
                <li key={h.pair} className={h.exact ? "text-danger" : "text-warn"}>
                  {h.exact
                    ? `${h.pair}: same color — text would vanish. Change one.`
                    : `${h.pair}: contrast ${h.ratio.toFixed(1)}:1 — may be hard to read.`}
                </li>
              ))}
          </ul>
        ) : null}
        {slot === "custom" ? (
          <StickySaveBar
            edge="inline"
            className="mt-3"
            dirty={JSON.stringify(draftCustom) !== JSON.stringify(saved?.custom ?? paletteFor("1"))}
            pending={saveTheme.isPending}
            valid={!blocked}
            saveLabel="Save custom"
            error={blocked ? "Text and background are the same. Change one so the desk stays readable." : saveTheme.isError ? (saveTheme.error instanceof Error ? saveTheme.error.message : "Could not save") : null}
            onSave={() => pickSlot("custom")}
            onDiscard={() => {
              const back = saved?.custom ?? paletteFor("1");
              setCustom(back);
              applyPalette(paletteFor("custom", back), true, colorBlind);
            }}
          />
        ) : null}
        {note ? <p className="mt-2 text-xs text-muted">{note}</p> : null}
      </section>

      <LinkCubbySettings />

      <section className="mt-6 max-w-3xl rounded-xl border border-border bg-surface p-4" data-testid="game-controller">
        <div className="flex items-center justify-between gap-3">
          <h2 className="font-display text-xl font-semibold tracking-tight">Game controller</h2>
          <MutationStatus pending={savePad.isPending} error={savePad.isError} success={savePad.isSuccess} onRetry={() => savePad.mutate(padQ.data?.enabled !== true)} />
        </div>
        <p className="mt-1 text-sm text-muted">
          Off until you turn it on. A standard pad can move through lists and estimates. Delete, import, restore, purge, and clone still use the usual confirmation.
        </p>
        <label className="mt-3 flex min-h-10 items-center gap-2 text-sm">
          <input
            type="checkbox"
            className="size-4"
            checked={padQ.data?.enabled === true}
            disabled={padQ.isPending || savePad.isPending}
            data-testid="game-controller-toggle"
            onChange={(event) => savePad.mutate(event.target.checked)}
          />
          Use a game controller
        </label>
      </section>

      <section className="mt-6 max-w-3xl rounded-xl border border-border bg-surface p-4" data-help="opt-catalogs">
        <h2 className="font-display text-xl font-semibold tracking-tight">My Default Catalogs</h2>
        <p className="mt-1 text-sm text-muted">
          One list for the material and assembly editors. All is a search-first view.
        </p>
        <div className="mt-4 max-w-sm">
          <MultiSelect
            label="Catalog"
            options={["All", ...typeOpts]}
            value={isAllCatalogs(material.catalogs) ? ["All"] : material.catalogs}
            onChange={setCatalog}
            placeholder="Catalog or All"
          />
        </div>
      </section>

      <section className="mt-6 max-w-3xl rounded-xl border border-border bg-surface p-4">
        <div className="flex items-center justify-between gap-3">
          <h2 className="font-display text-xl font-semibold tracking-tight">Temperature</h2>
          <MutationStatus pending={saveTemp.isPending} error={saveTemp.isError} success={saveTemp.isSuccess} onRetry={() => saveTemp.mutate(tempQ.data === "C" ? "F" : "C")} />
        </div>
        <p className="mt-1 text-sm text-muted">GPU and DevKit. New accounts start in Fahrenheit.</p>
        <Select
          className="mt-3 h-9 w-40 text-sm"
          value={tempQ.data ?? "F"}
          onChange={(e) => saveTemp.mutate(e.target.value === "C" ? "C" : "F")}
        >
          <option value="F">Fahrenheit</option>
          <option value="C">Celsius</option>
        </Select>
      </section>

      <AssistantSettings />
      <BannerMutes />
      </>
      ) : null}

      {tab === "integrations" ? (
      <section className="mt-6 max-w-3xl rounded-xl border border-border bg-surface p-4" data-help="opt-chat">
        <div className="flex items-center justify-between gap-3">
          <h2 className="font-display text-xl font-semibold tracking-tight">Chat</h2>
          <MutationStatus pending={saveChat.isPending} error={saveChat.isError} success={saveChat.isSuccess} />
        </div>
        <p className="mt-1 text-sm text-muted">
          Same knobs as Chat → Settings.{" "}
          <Link to="/chat-settings" className="inline-flex min-h-6 items-center text-fg underline-offset-2 hover:underline">
            Open that page
          </Link>
          .
        </p>
        {chatQ.data ? (
          <div className="mt-3 grid gap-3 sm:grid-cols-3">
            <div>
              <Label className="text-[10px]">Roster</Label>
              <Select
                className="mt-0.5 h-8 text-xs"
                value={chatQ.data.showActive ? "on" : "off"}
                onChange={(e) =>
                  saveChat.mutate({
                    ...chatQ.data!,
                    showActive: e.target.value === "on",
                  })
                }
              >
                <option value="on">Appear active</option>
                <option value="off">Appear away</option>
              </Select>
            </div>
            <div>
              <Label className="text-[10px]">Incoming</Label>
              <Select
                className="mt-0.5 h-8 text-xs"
                value={chatQ.data.ring ? "on" : "off"}
                onChange={(e) =>
                  saveChat.mutate({
                    ...chatQ.data!,
                    ring: e.target.value === "on",
                  })
                }
              >
                <option value="on">Ring this browser</option>
                <option value="off">Banner only</option>
              </Select>
            </div>
            <div>
              <Label className="text-[10px]">Prefer</Label>
              <Select
                className="mt-0.5 h-8 text-xs"
                value={chatQ.data.defaultMedia}
                onChange={(e) =>
                  saveChat.mutate({
                    ...chatQ.data!,
                    defaultMedia: e.target.value === "audio" ? "audio" : "video",
                  })
                }
              >
                <option value="video">Video</option>
                <option value="audio">Voice</option>
              </Select>
            </div>
          </div>
        ) : null}
        {chatQ.data ? (
          <div className="mt-4 space-y-2" data-help="me-chat-notify">
            <p className="text-sm font-medium">Browser notifications</p>
            <p className="text-xs text-muted">Off until you turn them on, and only after this browser allows them. Private channels stay title-only unless you include the text.</p>
            {(
              [
                ["notifyMessages", "New messages in threads you are in"],
                ["notifyMentions", "When someone mentions you"],
                ["notifyCalls", "Incoming calls"],
                ["notifyPrivateBody", "Include the text of private channels"],
              ] as const
            ).map(([key, label]) => (
              <label key={key} className="flex items-center gap-2 text-sm">
                <input
                  type="checkbox"
                  checked={chatQ.data?.[key] === true}
                  onChange={(event) => saveChat.mutate({ ...chatQ.data!, [key]: event.target.checked })}
                />
                {label}
              </label>
            ))}
            <button
              type="button"
              className="text-sm underline-offset-2 hover:underline"
              onClick={() => {
                if (typeof Notification !== "undefined") void Notification.requestPermission();
              }}
            >
              Allow notifications in this browser
            </button>
            <CallPhoneSettings />
          </div>
        ) : (
          <p className="mt-3 text-sm text-muted">Loading…</p>
        )}
      </section>
      ) : null}
          </div>
    </AppShell>
  );
}

/** Helper level: one choice for every screen, then optional per-module overrides. */
const SWATCHES = [
  ["ok", "OK", "✓"],
  ["warn", "Warning", "!"],
  ["danger", "Danger", "×"],
  ["assist", "Info", "i"],
] as const;

/** The status set Color-blind safe would paint on the palette that is open now. */
function CvdSwatches({ palette }: { palette: Palette }) {
  const preview = presentTheme(palette, true);
  const rows = [
    ...SWATCHES.map(([key, label, mark]) => ({ key, label, mark, fill: preview.palette[key] })),
    { key: "umber", label: "Accent", mark: "◆", fill: preview.extras.umber },
  ];
  return (
    <div className="mt-3" data-testid="cvd-swatches">
      <p className="text-[10px] uppercase tracking-wide text-muted">Color-blind safe preview</p>
      <div className="mt-1 flex flex-wrap gap-1.5">
        {rows.map((row) => (
          <span
            key={row.key}
            className="inline-flex items-center gap-1 rounded-md border border-border px-1.5 py-1 text-[11px] font-medium"
            style={{ background: row.fill, color: inkFor(row.fill) }}
          >
            <span aria-hidden>{row.mark}</span>
            {row.label}
          </span>
        ))}
      </div>
    </div>
  );
}

function AssistantSettings() {
  const a = useAssistant();
  const qc = useQueryClient();
  const modesQ = useQuery({ queryKey: ASSIST_MODES_KEY, queryFn: () => listAssistantModes() });
  const rows = modesQ.data ?? {};
  const everywhere: HelpMode = rows[GLOBAL_HELP_MODULE] ?? DEFAULT_HELP_MODE;
  const [perModule, setPerModule] = useState(false);
  const overrides = HELP_MODULES.filter((m) => rows[m.id] && rows[m.id] !== everywhere).length;

  const saveAll = useMutation({
    mutationFn: (mode: HelpMode) => setAssistantModeEverywhere({ data: { mode } }),
    onMutate: (mode) => qc.setQueryData<Record<string, HelpMode>>(ASSIST_MODES_KEY, { [GLOBAL_HELP_MODULE]: mode }),
    onSettled: () => void qc.invalidateQueries({ queryKey: ASSIST_MODES_KEY }),
  });
  const saveOne = useMutation({
    mutationFn: (p: { moduleId: string; mode: HelpMode }) => setAssistantMode({ data: p }),
    onMutate: (p) =>
      qc.setQueryData<Record<string, HelpMode>>(ASSIST_MODES_KEY, (cur) => ({ ...(cur ?? {}), [p.moduleId]: p.mode })),
    onSettled: () => void qc.invalidateQueries({ queryKey: ASSIST_MODES_KEY }),
  });

  return (
    <section className="mt-6 max-w-3xl rounded-xl border border-border bg-surface p-4" data-help="opt-assistant">
      <div className="flex items-center justify-between gap-3">
        <h2 className="font-display text-xl font-semibold tracking-tight">Helper</h2>
        <MutationStatus
          pending={saveAll.isPending || saveOne.isPending || a.animatePending}
          error={saveAll.isError || saveOne.isError || a.animateError}
          success={saveAll.isSuccess || saveOne.isSuccess || a.animateSuccess}
        />
      </div>
      <p className="mt-1 text-sm text-muted">
        How much crok, the kettle in the corner, helps you. Click the kettle on any screen to change it there.
      </p>
      <fieldset className="mt-3">
        <legend className="text-sm font-medium">Every screen</legend>
        <ModePicker name="help-everywhere" value={everywhere} onChange={(m) => saveAll.mutate(m)} />
        <p className="mt-1 text-xs text-muted">{HELP_MODE_HINT[everywhere]}. Picking here clears the per-module choices.</p>
      </fieldset>
      <AnimateHelper />
      <button
        type="button"
        className="mt-3 text-sm text-muted underline underline-offset-2 hover:text-fg max-sm:min-h-10"
        aria-expanded={perModule}
        onClick={() => setPerModule((on) => !on)}
      >
        {perModule ? "Hide per module" : `Set per module${overrides ? ` (${overrides} changed)` : ""}`}
      </button>
      {perModule ? (
        <div className="mt-3 grid gap-3">
          {HELP_MODULES.map((m) => (
            <fieldset key={m.id} className="grid items-center gap-1 sm:grid-cols-[8rem_minmax(0,1fr)]">
              <legend className="sr-only">{m.label}</legend>
              <span className="text-sm" aria-hidden>
                {m.label}
              </span>
              <ModePicker
                name={`help-${m.id}`}
                value={resolveHelpMode(rows, m.id)}
                onChange={(mode) => saveOne.mutate({ moduleId: m.id, mode })}
              />
            </fieldset>
          ))}
        </div>
      ) : null}
    </section>
  );
}

function AnimateHelper() {
  const a = useAssistant();
  return (
    <div className="mt-3">
      <label className="flex min-h-10 items-center gap-2 text-sm">
        <input
          type="checkbox"
          className="size-4"
          checked={a.animate}
          onChange={(e) => a.setAnimate(e.target.checked)}
          data-testid="settings-animate-helper"
        />
        Animate helper
      </label>
      <p className="mt-1 text-xs text-muted">Eyes, blinks, and a small idle motion. Off leaves a still kettle.</p>
    </div>
  );
}

function ModePicker({ name, value, onChange }: { name: string; value: HelpMode; onChange: (m: HelpMode) => void }) {
  return (
    <div className="mt-1 grid max-w-md grid-cols-4 gap-0.5 rounded-lg border border-border p-0.5" role="radiogroup">
      {HELP_MODES.map((m) => (
        <label
          key={m}
          className={cn(
            "flex min-h-9 cursor-pointer items-center justify-center rounded-md text-sm",
            value === m ? "bg-raised font-semibold text-fg" : "text-muted hover:text-fg",
          )}
          title={HELP_MODE_HINT[m]}
        >
          <input
            type="radio"
            className="sr-only"
            name={name}
            value={m}
            checked={value === m}
            onChange={() => onChange(m)}
            data-testid={`${name}-${m}`}
          />
          {HELP_MODE_LABEL[m]}
        </label>
      ))}
    </div>
  );
}
