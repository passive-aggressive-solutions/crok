import { useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { PaneModal } from "@/components/ui/pane-frame";
import { Input } from "@/components/ui/input";
import { attachNoteImage, listNoteLibrary, uploadNoteImage } from "@/lib/note-images";
import { NOTE_IMAGE_MAX_LABEL, cleanNoteImageName } from "@/lib/note-image-core";
import { imageToken, type NoteImageSize } from "@/lib/proposal-notes-core";

export type PickedImage = {
  id: number;
  size: NoteImageSize;
  caption: string;
  placement: "inline" | "attachment";
};

export function NoteImagePicker({
  refId,
  sectionId,
  open,
  onClose,
  onInline,
}: {
  refId: string;
  sectionId: number;
  open: boolean;
  onClose: () => void;
  onInline: (token: string) => void;
}) {
  const [q, setQ] = useState("");
  const [size, setSize] = useState<NoteImageSize>("medium");
  const [caption, setCaption] = useState("");
  const [placement, setPlacement] = useState<"inline" | "attachment">("inline");
  const [saveLibrary, setSaveLibrary] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [chosen, setChosen] = useState<number | null>(null);
  const [over, setOver] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);
  const library = useQuery({
    queryKey: ["note-library"],
    queryFn: () => listNoteLibrary({ data: {} }),
    enabled: open,
  });
  if (!open) return null;
  const images = (library.data?.images ?? []).filter((image) => {
    const needle = q.trim().toLowerCase();
    if (!needle) return true;
    return `${image.name} ${image.tags}`.toLowerCase().includes(needle);
  });
  const canManage = library.data?.canManage === true;

  async function useImage(id: number, pickedSize: NoteImageSize, pickedCaption: string) {
    if (placement === "attachment") {
      await attachNoteImage({
        data: { ref: refId, sectionId, imageId: id, caption: pickedCaption },
      });
      onClose();
      return;
    }
    onInline(imageToken(id, pickedSize, pickedCaption));
    onClose();
  }

  async function onFile(file: File | null) {
    if (!file) return;
    setBusy(true);
    setError(null);
    try {
      const body = new FormData();
      body.set("file", file);
      body.set("ref", refId);
      body.set("name", cleanNoteImageName(file.name));
      body.set("tags", "");
      body.set("defaultSize", size);
      body.set("defaultCaption", caption);
      body.set("saveToLibrary", saveLibrary && canManage ? "1" : "0");
      const saved = await uploadNoteImage({ data: body });
      await useImage(saved.id, size, caption || saved.defaultCaption);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not add that image.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <PaneModal
      className="fixed inset-0 z-50 flex items-end justify-center bg-black/60 p-3 sm:items-center"
      role="dialog"
      aria-modal="true"
      aria-label="Insert image"
      data-testid="note-image-picker"
      onClick={onClose}
    >
      <div
        className="flex max-h-[min(40rem,calc(100dvh-1.5rem))] w-full max-w-3xl flex-col overflow-hidden rounded-md border border-border bg-surface text-fg shadow-lg"
        onClick={(event) => event.stopPropagation()}
        onPaste={(event) => {
          const file = [...event.clipboardData.files].find((item) => item.type.startsWith("image/"));
          if (!file) return;
          event.preventDefault();
          void onFile(file);
        }}
      >
        <div className="flex items-center justify-between gap-3 border-b border-border px-4 py-3">
          <h2 className="text-base font-semibold">Insert image</h2>
          <button type="button" className="text-sm text-muted" onClick={onClose}>Close</button>
        </div>
        <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-auto px-4 py-3">
          <Input
            value={q}
            onChange={(event) => setQ(event.target.value)}
            placeholder="Search by name or tag"
            aria-label="Search images"
            className="h-11 w-full"
            data-testid="note-image-search"
          />
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-4" data-testid="note-image-grid">
            {images.map((image) => (
              <button
                key={image.id}
                type="button"
                className={`flex flex-col gap-1 rounded-sm border p-2 text-left ${chosen === image.id ? "border-primary" : "border-border"}`}
                onClick={() => {
                  setChosen(image.id);
                  setSize(image.defaultSize);
                  if (!caption) setCaption(image.defaultCaption);
                }}
              >
                <img src={image.thumb} alt="" className="h-28 w-full rounded-sm object-contain bg-raised" />
                <span className="truncate text-sm">{image.name}</span>
              </button>
            ))}
            {images.length === 0 ? <p className="col-span-full text-sm text-muted">No images match.</p> : null}
          </div>
          <div className="grid gap-3 sm:grid-cols-2">
            <label className="block text-sm">
              Size
              <select
                className="mt-1 h-11 w-full rounded-md border border-border bg-bg px-3"
                aria-label="Image size"
                value={size}
                onChange={(event) => setSize(event.target.value as NoteImageSize)}
              >
                <option value="small">Small</option>
                <option value="medium">Medium</option>
                <option value="full">Full width</option>
              </select>
            </label>
            <label className="block text-sm">
              Caption
              <Input
                value={caption}
                onChange={(event) => setCaption(event.target.value)}
                aria-label="Image caption"
                className="mt-1 h-11 w-full"
              />
            </label>
          </div>
          <fieldset className="flex flex-wrap gap-4 text-sm">
            <legend className="mb-1 text-sm font-medium">Placement</legend>
            <label className="inline-flex items-center gap-2">
              <input type="radio" name="note-image-place" checked={placement === "inline"} onChange={() => setPlacement("inline")} />
              Inline
            </label>
            <label className="inline-flex items-center gap-2">
              <input type="radio" name="note-image-place" checked={placement === "attachment"} onChange={() => setPlacement("attachment")} />
              Attachment
            </label>
          </fieldset>
          <div
            className={`note-drop${over ? " is-over" : ""}`}
            tabIndex={0}
            onDragOver={(event) => {
              event.preventDefault();
              setOver(true);
            }}
            onDragLeave={() => setOver(false)}
            onDrop={(event) => {
              event.preventDefault();
              setOver(false);
              const file = [...event.dataTransfer.files].find((item) => item.type.startsWith("image/")) ?? null;
              void onFile(file);
            }}
            onPaste={(event) => {
              const file = [...event.clipboardData.files].find((item) => item.type.startsWith("image/"));
              if (!file) return;
              event.preventDefault();
              void onFile(file);
            }}
          >
            <p className="text-sm text-muted">Drop an image here, paste, or</p>
            <Button type="button" size="sm" variant="secondary" onClick={() => fileRef.current?.click()}>
              Choose file
            </Button>
            <input
              ref={fileRef}
              type="file"
              accept="image/png,image/jpeg,image/webp"
              className="note-file-input"
              aria-label="Upload image"
              data-testid="note-image-file"
              tabIndex={-1}
              onChange={(event) => {
                const file = event.target.files?.[0] ?? null;
                event.target.value = "";
                void onFile(file);
              }}
            />
          </div>
          <p className="text-xs text-muted">PNG, JPG, or WebP, up to {NOTE_IMAGE_MAX_LABEL}.</p>
          <label className="inline-flex w-fit items-center gap-2 whitespace-nowrap text-sm">
            <input
              type="checkbox"
              className="note-lib-check"
              checked={saveLibrary && canManage}
              disabled={!canManage}
              onChange={(event) => setSaveLibrary(event.target.checked)}
            />
            Save to library
          </label>
          {error ? <p className="text-sm text-danger">{error}</p> : null}
        </div>
        <div className="flex justify-end gap-2 border-t border-border px-4 py-3">
          <Button type="button" variant="secondary" onClick={onClose}>Cancel</Button>
          <Button
            type="button"
            disabled={busy || chosen == null}
            data-testid="note-image-insert"
            onClick={() => {
              if (chosen == null) return;
              setBusy(true);
              void useImage(chosen, size, caption).catch((err: unknown) => {
                setError(err instanceof Error ? err.message : "Could not insert that image.");
                setBusy(false);
              });
            }}
          >
            {busy ? "Working…" : "Insert"}
          </Button>
        </div>
      </div>
    </PaneModal>
  );
}
