import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { SaveStatus } from "@/components/save/save-status";
import { useAutoSave } from "@/components/save/use-auto-save";
import { Button } from "@/components/ui/button";
import { Select } from "@/components/ui/input";
import {
  addDeveloperTester,
  getDeveloperTestDesk,
  removeDeveloperTester,
  setDeveloperTesting,
  setDeveloperTestMaster,
  type DeveloperTestDesk,
} from "@/lib/developer-test";

/**
 * Owner and admin. One screen: the master switch, who is a developer, and Testing.
 * Checkboxes save on change. Add and Remove stay their own actions.
 */
export function DeveloperTestDesk() {
  const q = useQuery({ queryKey: ["developer-test"], queryFn: () => getDeveloperTestDesk() });
  if (q.isPending) return <p className="mt-3 text-sm text-muted">Loading…</p>;
  if (q.isError) return <p className="mt-3 text-sm text-danger">Developer Test Mode did not load.</p>;
  if (!q.data?.canEdit) {
    return (
      <p className="mt-3 rounded-xl border border-border bg-surface p-4 text-sm text-muted" role="status">
        Only an owner or admin can change Developer Test Mode.
      </p>
    );
  }
  return <Desk data={q.data} />;
}

function Desk({ data }: { data: DeveloperTestDesk }) {
  const qc = useQueryClient();
  const [enabled, setEnabled] = useState(data.enabled);
  const saveMaster = useMutation({
    mutationFn: (next: boolean) => setDeveloperTestMaster({ data: { enabled: next } }),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ["developer-test"] }),
  });
  const master = useAutoSave({
    value: enabled,
    saved: data.enabled,
    mode: "instant",
    onSave: (next) => saveMaster.mutateAsync(next),
  });
  const [pick, setPick] = useState("");
  const [error, setError] = useState("");
  const taken = new Set(data.testers.map((row) => row.userId));
  const available = data.people.filter((person) => !taken.has(person.userId));
  const add = useMutation({
    mutationFn: (input: { userId: string; testing?: boolean }) => addDeveloperTester({ data: input }),
    onSuccess: () => {
      setPick("");
      setError("");
      void qc.invalidateQueries({ queryKey: ["developer-test"] });
    },
    onError: (err) => setError(err instanceof Error ? err.message : "Could not add that person"),
  });
  const remove = useMutation({
    mutationFn: (userId: string) => removeDeveloperTester({ data: { userId } }),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ["developer-test"] }),
    onError: (err) => setError(err instanceof Error ? err.message : "Could not remove that person"),
  });

  return (
    <div className="mt-3 grid gap-4" data-testid="developer-test-mode">
      <section className="rounded-xl border border-border bg-surface p-4">
        <div className="flex flex-wrap items-center gap-2">
          <h2 className="text-sm font-semibold">Master switch</h2>
          <SaveStatus status={master.status} onRetry={master.retry} />
        </div>
        <label className="mt-2 flex min-h-10 items-center gap-2 text-sm">
          <input
            type="checkbox"
            checked={enabled}
            data-testid="developer-test-master"
            onChange={(e) => setEnabled(e.target.checked)}
          />
          Developer Test Mode is on
        </label>
        <p className="mt-1 text-xs text-muted">
          When this is off, nobody gets a test copy. The person who is supposed to approve still gets the original.
        </p>
      </section>

      {data.doug ? (
        <div className="flex flex-wrap items-center gap-2 rounded-xl border border-border bg-surface p-4 text-sm">
          <p className="min-w-0 flex-1">
            {data.doug.name} ({data.dougEmail}) is on this shop and is not a developer yet.
          </p>
          <Button
            type="button"
            size="sm"
            data-testid="developer-test-add-doug"
            disabled={add.isPending}
            onClick={() => add.mutate({ userId: data.doug!.userId, testing: true })}
          >
            Add owner
          </Button>
        </div>
      ) : null}

      <section className="rounded-xl border border-border bg-surface p-4">
        <h2 className="text-sm font-semibold">Developers</h2>
        <p className="mt-1 text-xs text-muted">
          Testing sends a read-only copy of each approval request and its outcome. The copy cannot approve.
          Add, remove, and Testing are written to the change log.
        </p>
        {data.testers.length === 0 ? (
          <p className="mt-3 text-sm text-muted">
            No developers yet.
            {data.doug ? " Use Add owner, which turns Testing on." : ` Add ${data.dougEmail} when that account is on this shop, then turn Testing on.`}
          </p>
        ) : (
          <ul className="mt-3 divide-y divide-border">
            {data.testers.map((row) => (
              <TesterRow key={row.userId} row={row} onRemove={() => remove.mutate(row.userId)} />
            ))}
          </ul>
        )}
        <form
          className="mt-3 flex flex-wrap items-end gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            if (pick) add.mutate({ userId: pick, testing: false });
          }}
        >
          <div className="min-w-0 flex-1">
            <label className="text-xs text-muted" htmlFor="developer-add">
              Add a person on this shop
            </label>
            <Select id="developer-add" value={pick} onChange={(e) => setPick(e.target.value)}>
              <option value="">{available.length ? "Choose someone" : "Everyone here is already a developer"}</option>
              {available.map((person) => (
                <option key={person.userId} value={person.userId}>
                  {person.name}{person.email ? ` · ${person.email}` : ""}
                </option>
              ))}
            </Select>
          </div>
          <Button type="submit" size="sm" disabled={!pick || add.isPending}>
            Add
          </Button>
        </form>
        {error ? <p className="mt-2 text-sm text-danger" role="alert">{error}</p> : null}
      </section>
    </div>
  );
}

function TesterRow({
  row,
  onRemove,
}: {
  row: DeveloperTestDesk["testers"][number];
  onRemove: () => void;
}) {
  const qc = useQueryClient();
  const [testing, setTesting] = useState(row.testing);
  const save = useMutation({
    mutationFn: (next: boolean) => setDeveloperTesting({ data: { userId: row.userId, testing: next } }),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ["developer-test"] }),
  });
  const auto = useAutoSave({
    value: testing,
    saved: row.testing,
    mode: "instant",
    onSave: (next) => save.mutateAsync(next),
  });
  return (
    <li className="flex flex-wrap items-center gap-2 py-2 text-sm" data-testid="developer-tester">
      <div className="min-w-0 flex-1">
        <p className="font-medium">{row.name}</p>
        <p className="text-xs text-muted">{row.email || "No email on file"}</p>
      </div>
      <label className="flex min-h-10 items-center gap-2">
        <input
          type="checkbox"
          checked={testing}
          aria-label={`Testing for ${row.name}`}
          onChange={(e) => setTesting(e.target.checked)}
        />
        Testing
      </label>
      <SaveStatus status={auto.status} onRetry={auto.retry} />
      <Button type="button" size="sm" variant="secondary" onClick={onRemove}>
        Remove
      </Button>
    </li>
  );
}
