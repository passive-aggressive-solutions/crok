import { useMutation, useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { PasswordConfirm } from "@/components/password-input";
import { Button } from "@/components/ui/button";
import { takeHomePassphrase } from "@/lib/take-home-pass";
import { listVault, todayPack } from "@/lib/vault";

/** Daily backup. Passphrase stays on this computer. Not the sandbox. */
export function TakeHome() {
  const [pass, setPass] = useState("");
  const [confirm, setConfirm] = useState("");
  const [attempted, setAttempted] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const [bad, setBad] = useState(false);
  const filesQ = useQuery({ queryKey: ["vault"], queryFn: () => listVault() });
  const mineToday = (filesQ.data ?? []).filter((f) => f.mineToday);

  const pack = useMutation({
    mutationFn: async () => {
      const phrase = takeHomePassphrase(pass, confirm);
      const data = await todayPack();
      if (!data.files.length) throw new Error("Nothing tagged to you today");
      const blob = await encryptPack(data.day, data.files, phrase);
      const a = document.createElement("a");
      a.href = URL.createObjectURL(blob);
      a.download = `crok-${data.day}.vault`;
      a.click();
      URL.revokeObjectURL(a.href);
      return data.files.length;
    },
    onSuccess: (n) => {
      setBad(false);
      setNote(`${n} file${n === 1 ? "" : "s"} packed. Unlock on the box at home.`);
      setPass("");
      setConfirm("");
      setAttempted(false);
    },
    onError: (err) => {
      setBad(true);
      setNote(err instanceof Error ? err.message : "Pack failed");
    },
  });

  return (
    <section className="mt-4 rounded-xl border border-border bg-surface p-4">
      <h2 className="font-display text-lg font-semibold tracking-tight">Take home</h2>
      <p className="mt-1 max-w-2xl text-sm text-muted">
        Daily backup. {mineToday.length} file{mineToday.length === 1 ? "" : "s"} tagged to you today. The passphrase stays on this computer. Unlock the pack at home.
      </p>
      <form
        className="mt-3 flex flex-col gap-3 sm:flex-row sm:items-end"
        onSubmit={(e) => {
          e.preventDefault();
          setAttempted(true);
          try {
            takeHomePassphrase(pass, confirm);
          } catch (err) {
            setBad(true);
            setNote(err instanceof Error ? err.message : "Pack failed");
            return;
          }
          pack.mutate();
        }}
      >
        <div className="grid min-w-0 flex-1 gap-2">
          <PasswordConfirm
            id="take-home-pass"
            passwordLabel="Passphrase"
            password={pass}
            confirm={confirm}
            onPassword={setPass}
            onConfirm={setConfirm}
            autoComplete="new-password"
            minLength={8}
            maxLength={256}
            placeholder="8+ characters, not your shop password"
            attempted={attempted}
            disabled={pack.isPending}
          />
        </div>
        <Button type="submit" disabled={pack.isPending || mineToday.length === 0}>
          {pack.isPending ? "Packing…" : "Take home"}
        </Button>
      </form>
      {note ? <p className={`mt-2 text-sm ${bad ? "text-danger" : "text-muted"}`}>{note}</p> : null}
    </section>
  );
}

async function encryptPack(
  day: string,
  files: { filename: string; contentType: string; base64: string }[],
  passphrase: string,
): Promise<Blob> {
  const enc = new TextEncoder();
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const material = await crypto.subtle.importKey("raw", enc.encode(passphrase), "PBKDF2", false, ["deriveKey"]);
  const key = await crypto.subtle.deriveKey(
    { name: "PBKDF2", salt, iterations: 210_000, hash: "SHA-256" },
    material,
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt"],
  );
  const payload = enc.encode(JSON.stringify({ v: 1, day, files }));
  const cipher = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, payload));
  const out = new Uint8Array(8 + salt.length + iv.length + cipher.length);
  out.set(enc.encode("CROKVLT1"), 0);
  out.set(salt, 8);
  out.set(iv, 24);
  out.set(cipher, 36);
  return new Blob([out], { type: "application/octet-stream" });
}
