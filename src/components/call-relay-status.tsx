import { useEffect, useState } from "react";
import { Label, Select } from "@/components/ui/input";
import { forceRelay, loadIce, setForceRelay } from "@/lib/ice-client";

/** Chat Settings: shows whether calls have the TURN relay, plus a per-browser "relay only" test switch. */
export function CallRelayStatus() {
  const [turn, setTurn] = useState<boolean | null>(null);
  const [relay, setRelay] = useState(false);
  useEffect(() => {
    setRelay(forceRelay());
    void loadIce().then((i) => setTurn(i.turn));
  }, []);
  return (
    <div data-help="chatset-relay" className="space-y-1">
      <Label htmlFor="callRelay">Call relay (this browser)</Label>
      {turn === null ? (
        <p className="text-sm text-muted">Checking call relay…</p>
      ) : turn ? (
        <p className="text-sm text-ok">Relay server is set up. Calls work across any network.</p>
      ) : (
        <p className="text-sm text-danger">
          No relay server configured (STUN only). Calls may ring but show no video on strict networks.
        </p>
      )}
      <Select
        id="callRelay"
        value={relay ? "relay" : "all"}
        disabled={!turn}
        onChange={(e) => {
          const on = e.currentTarget.value === "relay";
          setForceRelay(on);
          setRelay(on);
        }}
      >
        <option value="all">Direct when possible (normal)</option>
        <option value="relay">Relay only (testing)</option>
      </Select>
    </div>
  );
}
