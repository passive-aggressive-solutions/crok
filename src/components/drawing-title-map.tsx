import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { MajorStepUp } from "@/components/major-step-up";
import { StickySaveBar } from "@/components/save/sticky-save-bar";
import { Button } from "@/components/ui/button";
import { Input, Select } from "@/components/ui/input";
import { readTitleMapFile, saveTitleMapFile } from "@/lib/engineering/api";
import { isEngineeringNotFound } from "@/lib/engineering/gate";
import { TITLE_FIELDS, TITLE_FIELD_LABEL, type TitleField } from "@/lib/engineering/title-block-core";

type TagRow = { tag: string; field: TitleField };

type MapView = { enabled: boolean; tags: TagRow[]; usingDefaults: boolean };

function sameMap(a: { enabled: boolean; tags: TagRow[] }, b: { enabled: boolean; tags: TagRow[] }): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

export function TitleMapPanel() {
  const map = useQuery({ queryKey: ["drawing-title-map"], queryFn: () => readTitleMapFile() });
  if (map.isError) return <p className="text-sm text-danger">Could not load the title block map.</p>;
  const data = map.data && !isEngineeringNotFound(map.data) ? (map.data as MapView) : null;
  if (!data) return null;
  return <TitleMapForm initial={data} />;
}

function TitleMapForm({ initial }: { initial: MapView }) {
  const qc = useQueryClient();
  const [enabled, setEnabled] = useState(initial.enabled);
  const [tags, setTags] = useState<TagRow[]>(initial.tags);
  const [grantId, setGrantId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const saved = { enabled: initial.enabled, tags: initial.tags };
  const dirty = !sameMap(saved, { enabled, tags });
  const save = useMutation({
    mutationFn: () =>
      saveTitleMapFile({
        data: {
          grantId: grantId ?? "",
          enabled,
          tags: tags.filter((row) => row.tag.trim() !== ""),
        },
      }),
    onSuccess: async (result) => {
      if (isEngineeringNotFound(result)) {
        setError("Not found");
        return;
      }
      setError(null);
      await qc.invalidateQueries({ queryKey: ["drawing-title-map"] });
    },
    onError: (err) => setError(err instanceof Error ? err.message : "Could not save."),
  });
  return (
    <form
      data-help="drawing-title-map"
      className="flex w-fit max-w-full flex-col gap-3"
      onSubmit={(event) => {
        event.preventDefault();
        save.mutate();
      }}
    >
      <label className="flex w-fit items-center gap-2 text-sm">
        <input type="checkbox" checked={enabled} onChange={(event) => setEnabled(event.target.checked)} />
        Read title blocks during import
      </label>
      <div className="flex w-fit flex-col gap-1">
        {tags.map((row, index) => (
          <div key={`${row.tag}-${index}`} className="flex w-fit items-end gap-2">
            <label className="flex w-fit flex-col gap-1 text-xs text-muted">
              Tag
              <Input
                className="w-36"
                value={row.tag}
                onChange={(event) => setTags(tags.map((item, at) => (at === index ? { ...item, tag: event.target.value } : item)))}
              />
            </label>
            <label className="flex w-fit flex-col gap-1 text-xs text-muted">
              Field
              <Select
                className="w-auto max-w-44"
                value={row.field}
                onChange={(event) =>
                  setTags(tags.map((item, at) => (at === index ? { ...item, field: event.target.value as TitleField } : item)))
                }
              >
                {TITLE_FIELDS.map((field) => (
                  <option key={field} value={field}>
                    {TITLE_FIELD_LABEL[field]}
                  </option>
                ))}
              </Select>
            </label>
            <Button
              type="button"
              size="sm"
              variant="ghost"
              onClick={() => setTags(tags.filter((_, at) => at !== index))}
            >
              Remove
            </Button>
          </div>
        ))}
      </div>
      <Button type="button" size="sm" variant="secondary" className="w-fit" onClick={() => setTags([...tags, { tag: "", field: "title" }])}>
        Add tag
      </Button>
      <MajorStepUp action="drawing.settings" scope="title-block" idPrefix="title-map" onGrant={setGrantId} />
      <StickySaveBar
        home="local"
        dirty={dirty}
        pending={save.isPending}
        valid={grantId != null}
        error={error}
        onSave={() => save.mutate()}
        onDiscard={() => {
          setEnabled(initial.enabled);
          setTags(initial.tags);
          setError(null);
        }}
      />
    </form>
  );
}
