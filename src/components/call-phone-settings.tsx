import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Bell, Phone } from "lucide-react";
import { useState } from "react";
import { MutationStatus } from "@/components/save/save-status";
import { Button } from "@/components/ui/button";
import { getCallPhoneRing, saveCallPushDevice, setCallPhoneRing, testCallRing } from "@/lib/call-phone-ring";

function keyBytes(publicKey: string): Uint8Array<ArrayBuffer> {
  const padded = publicKey.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4 - (publicKey.length % 4)) % 4);
  const raw = atob(padded);
  const out = new Uint8Array(new ArrayBuffer(raw.length));
  for (let i = 0; i < raw.length; i += 1) out[i] = raw.charCodeAt(i);
  return out;
}

async function subscribeThisPhone(publicKey: string): Promise<{ endpoint: string; p256dh: string; authKey: string } | null> {
  if (!("serviceWorker" in navigator) || !("PushManager" in window)) return null;
  await navigator.serviceWorker.register("/crok-sw.js", { scope: "/" });
  const ready = await navigator.serviceWorker.ready;
  const existing = await ready.pushManager.getSubscription();
  const sub =
    existing ??
    (await ready.pushManager.subscribe({
      userVisibleOnly: true,
      applicationServerKey: keyBytes(publicKey),
    }));
  const json = sub.toJSON();
  if (!json.endpoint || !json.keys?.p256dh || !json.keys.auth) return null;
  return { endpoint: json.endpoint, p256dh: json.keys.p256dh, authKey: json.keys.auth };
}

/** One switch for this person's phones. Saves on change. Test ring is its own verb. */
export function CallPhoneSettings() {
  const qc = useQueryClient();
  const statusQ = useQuery({ queryKey: ["call-phone-ring"], queryFn: () => getCallPhoneRing() });
  const [note, setNote] = useState("");
  const save = useMutation({
    mutationFn: async (on: boolean) => {
      const status = await setCallPhoneRing({ data: { on } });
      if (!on) return status;
      if (!status.configured || !status.publicKey) {
        setNote("Phone ring needs the server keys. Calls still ring in an open CROK tab.");
        return status;
      }
      if (typeof Notification !== "undefined" && Notification.permission === "denied") {
        setNote("This browser blocked notifications.");
        return status;
      }
      if (typeof Notification !== "undefined") {
        const permission = await Notification.requestPermission();
        if (permission !== "granted") {
          setNote("Allow notifications, then turn phone ring on again.");
          return status;
        }
      }
      try {
        const sub = await subscribeThisPhone(status.publicKey);
        if (!sub) {
          setNote("Install CROK on this phone (Android Chrome, or iPhone 16.4 or newer on the Home Screen), then turn this on again.");
          return status;
        }
        setNote("");
        return saveCallPushDevice({ data: { ...sub, phoneRing: true } });
      } catch {
        setNote("This phone did not subscribe. Install CROK, then try again.");
        return status;
      }
    },
    onSuccess: (status) => qc.setQueryData(["call-phone-ring"], status),
  });
  const test = useMutation({
    mutationFn: () => testCallRing(),
    onSuccess: (res) => setNote(res.note),
  });
  const on = statusQ.data?.phoneRing === true;
  return (
    <div className="space-y-2 border-t border-border pt-3" data-testid="phone-ring-settings">
      <div className="flex items-center justify-between gap-3">
        <p className="flex items-center gap-1.5 text-sm font-medium">
          <Phone className="size-3.5" aria-hidden />
          Phone ring
        </p>
        <MutationStatus pending={save.isPending} error={save.isError} success={save.isSuccess} onRetry={() => save.mutate(on)} />
      </div>
      <p className="text-xs text-muted">
        Rings this phone when CROK is installed. The alert shows the caller and voice or video. Answer opens the thread.
      </p>
      {statusQ.data ? (
        <label className="flex items-center gap-2 text-sm">
          <input
            type="checkbox"
            data-testid="phone-ring-toggle"
            checked={on}
            onChange={(event) => {
              setNote("");
              save.mutate(event.target.checked);
            }}
          />
          Phone ring for calls
          <span className="text-xs text-muted">{on ? "On" : "Off"}</span>
        </label>
      ) : (
        <p className="text-xs text-muted">Loading…</p>
      )}
      {!statusQ.data?.configured && statusQ.data ? (
        <p className="text-xs text-muted">Phone ring needs the server keys. Calls still ring in an open CROK tab.</p>
      ) : null}
      <Button
        type="button"
        size="sm"
        variant="secondary"
        data-testid="phone-ring-test"
        disabled={test.isPending || !on}
        onClick={() => test.mutate()}
      >
        <Bell className="size-3.5" aria-hidden />
        Test ring
      </Button>
      {note ? <p className="text-xs text-muted">{note}</p> : null}
    </div>
  );
}
