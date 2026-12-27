import { createFileRoute } from "@tanstack/react-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { AppShell } from "@/components/app-shell";
import { CallPhoneSettings } from "@/components/call-phone-settings";
import { CallRelayStatus } from "@/components/call-relay-status";
import { useAssistantPage } from "@/components/assistant-panel";
import { SaveStatus } from "@/components/save/save-status";
import { useAutoSave } from "@/components/save/use-auto-save";
import { Label, Select } from "@/components/ui/input";
import { getChatPrefs, setChatPrefs } from "@/lib/chat";

export const Route = createFileRoute("/chat-settings")({ component: ChatSettingsPage });

type Prefs = {
  showActive: boolean;
  ring: boolean;
  defaultMedia: "audio" | "video";
  notifyMessages: boolean;
  notifyMentions: boolean;
  notifyCalls: boolean;
  notifyPrivateBody: boolean;
};

function NotifyCheck({ label, on, onChange }: { label: string; on: boolean; onChange: (on: boolean) => void }) {
  return (
    <label className="flex items-center gap-2 text-sm">
      <input type="checkbox" checked={on} onChange={(event) => onChange(event.target.checked)} />
      {label}
    </label>
  );
}

function ChatSettingsPage() {
  useAssistantPage({});
  const prefsQ = useQuery({
    queryKey: ["chat-prefs"],
    queryFn: () => getChatPrefs(),
  });
  const prefs = prefsQ.data;

  return (
    <AppShell>
      <h1 className="font-display text-3xl font-semibold tracking-tight">Chat settings</h1>
      <p className="mt-1 max-w-2xl text-sm text-muted">
        These knobs are yours. Threads stay on this desk. One-to-one calls stay between two people. Group meetings use the video server when it is on. A change saves on its own.
      </p>
      {!prefs ? (
        <p className="mt-6 text-sm text-muted">Loading…</p>
      ) : (
        <ChatPrefsForm prefs={prefs} />
      )}
    </AppShell>
  );
}

function ChatPrefsForm({ prefs }: { prefs: Prefs }) {
  const qc = useQueryClient();
  const [draft, setDraft] = useState<Prefs>(prefs);
  useEffect(() => setDraft(prefs), [prefs]);
  const auto = useAutoSave({
    value: draft,
    saved: prefs,
    mode: "instant",
    onSave: async (next) => {
      const saved = await setChatPrefs({ data: next });
      qc.setQueryData(["chat-prefs"], saved);
    },
  });

  return (
    <form
      className="mt-6 max-w-lg space-y-4 rounded-xl border border-border bg-surface p-4"
      onSubmit={(e) => e.preventDefault()}
    >
      <div className="flex items-center justify-between gap-3" data-help="chatset-save">
        <p className="text-sm font-medium">Your chat</p>
        <SaveStatus status={auto.status} onRetry={auto.retry} />
      </div>
      <div data-help="chatset-roster">
        <Label htmlFor="showActive">Roster</Label>
        <Select
          id="showActive"
          value={draft.showActive ? "on" : "off"}
          onChange={(e) => setDraft((d) => ({ ...d, showActive: e.target.value === "on" }))}
        >
          <option value="on">Appear active</option>
          <option value="off">Appear away</option>
        </Select>
      </div>
      <div data-help="chatset-ring">
        <Label htmlFor="ring">Incoming call</Label>
        <Select
          id="ring"
          value={draft.ring ? "on" : "off"}
          onChange={(e) => setDraft((d) => ({ ...d, ring: e.target.value === "on" }))}
        >
          <option value="on">Ring this browser</option>
          <option value="off">Banner only</option>
        </Select>
      </div>
      <div data-help="chatset-prefer">
        <Label htmlFor="defaultMedia">Prefer</Label>
        <Select
          id="defaultMedia"
          value={draft.defaultMedia}
          onChange={(e) => setDraft((d) => ({ ...d, defaultMedia: e.target.value === "audio" ? "audio" : "video" }))}
        >
          <option value="video">Video</option>
          <option value="audio">Voice</option>
        </Select>
      </div>
      <div data-help="chatset-notify" className="space-y-2 border-t border-border pt-3">
        <p className="text-sm font-medium">Browser notifications</p>
        <p className="text-xs text-muted">Off until you turn them on. The browser must allow notifications. A private channel never includes the message text unless you opt in.</p>
        <NotifyCheck label="New messages in threads you are in" on={draft.notifyMessages} onChange={(notifyMessages) => setDraft((d) => ({ ...d, notifyMessages }))} />
        <NotifyCheck label="When someone mentions you" on={draft.notifyMentions} onChange={(notifyMentions) => setDraft((d) => ({ ...d, notifyMentions }))} />
        <NotifyCheck label="Incoming calls" on={draft.notifyCalls} onChange={(notifyCalls) => setDraft((d) => ({ ...d, notifyCalls }))} />
        <NotifyCheck label="Include the text of private channels" on={draft.notifyPrivateBody} onChange={(notifyPrivateBody) => setDraft((d) => ({ ...d, notifyPrivateBody }))} />
        <button
          type="button"
          className="text-sm text-fg underline-offset-2 hover:underline"
          onClick={() => {
            if (typeof Notification !== "undefined") void Notification.requestPermission();
          }}
        >
          Allow notifications in this browser
        </button>
      </div>
      <CallPhoneSettings />
      <CallRelayStatus />
      {auto.error ? <p className="text-sm text-danger">{auto.error}</p> : null}
    </form>
  );
}
