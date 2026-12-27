import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useRef, useState } from "react";
import { isProposalLockedError, PROPOSAL_LOCKED_HINT } from "@/lib/accepted-estimate-lock";
import { cleanNoteImageName } from "@/lib/note-image-core";
import { listSectionImages, removeSectionImage, reorderSectionImages, uploadSectionImage } from "@/lib/section-images";
import { movedImageOrder } from "@/lib/section-images-core";
import type { Job } from "@/lib/types";

/**
 * Thumbnails for one section. Attach, reorder, and remove save on the action.
 * A locked proposal keeps the row and names the lock.
 */
export function SectionImages({
  job,
  sectionId,
  locked,
  lockHint,
}: {
  job: Job;
  sectionId: number;
  locked: boolean;
  lockHint?: string;
}) {
  const queryClient = useQueryClient();
  const fileRef = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const imagesQ = useQuery({
    queryKey: ["section-images", job.number],
    queryFn: () => listSectionImages({ data: { ref: job.number } }),
  });
  const images = (imagesQ.data?.images ?? []).filter((image) => image.sectionId === sectionId);
  const hint = lockHint || (locked ? PROPOSAL_LOCKED_HINT : "");

  async function refresh() {
    await queryClient.invalidateQueries({ queryKey: ["section-images", job.number] });
  }

  function showError(err: unknown) {
    if (isProposalLockedError(err)) {
      setError(PROPOSAL_LOCKED_HINT);
      return;
    }
    setError(err instanceof Error ? err.message : "Could not change the section images.");
  }

  async function onFiles(list: FileList | File[] | null) {
    const files = [...(list ?? [])];
    if (!files.length || locked) return;
    setBusy(true);
    setError(null);
    try {
      for (const file of files) {
        const body = new FormData();
        body.set("file", file);
        body.set("ref", job.number);
        body.set("sectionId", String(sectionId));
        body.set("name", cleanNoteImageName(file.name));
        await uploadSectionImage({ data: body });
      }
      await refresh();
    } catch (err) {
      showError(err);
    } finally {
      setBusy(false);
      if (fileRef.current) fileRef.current.value = "";
    }
  }

  async function remove(id: number) {
    if (locked) return;
    setBusy(true);
    setError(null);
    try {
      await removeSectionImage({ data: { ref: job.number, sectionId, id } });
      await refresh();
    } catch (err) {
      showError(err);
    } finally {
      setBusy(false);
    }
  }

  async function move(id: number, direction: -1 | 1) {
    if (locked) return;
    const next = movedImageOrder(images.map((image) => image.id), id, direction);
    if (!next) return;
    setBusy(true);
    setError(null);
    try {
      await reorderSectionImages({ data: { ref: job.number, sectionId, ids: next } });
      await refresh();
    } catch (err) {
      showError(err);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="mt-2" data-testid="section-images">
      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          className="h-8 rounded-sm border border-border px-2 text-sm text-fg disabled:opacity-50"
          data-testid="section-image-attach"
          disabled={locked || busy}
          title={locked ? hint : "Attach an image"}
          onClick={() => fileRef.current?.click()}
        >
          Attach image
        </button>
        <input
          ref={fileRef}
          type="file"
          className="note-file-input"
          accept="image/png,image/jpeg,image/webp,image/gif,image/bmp,image/tiff,image/svg+xml,.tif,.tiff,.svg"
          multiple
          disabled={locked || busy}
          aria-label="Section images"
          data-testid="section-image-file"
          onChange={(event) => void onFiles(event.target.files)}
        />
        {busy ? <span className="text-xs text-muted">Saving…</span> : null}
      </div>
      {images.length ? (
        <ul className="mt-2 flex gap-2 overflow-x-auto pb-1">
          {images.map((image, index) => (
            <li key={image.id} className="w-28 shrink-0 rounded-sm border border-border bg-bg p-1">
              <img
                src={image.thumb}
                alt=""
                className="h-16 w-full rounded-sm object-contain bg-surface"
                data-testid="section-image-thumb"
              />
              <p className="truncate text-xs text-muted" title={image.name}>{image.name}</p>
              <div className="mt-1 flex flex-wrap gap-1">
                <button
                  type="button"
                  className="h-7 rounded-sm border border-border px-1 text-xs text-muted disabled:opacity-40"
                  data-testid="section-image-earlier"
                  aria-label={`Move ${image.name} earlier`}
                  disabled={locked || busy || index === 0}
                  title={locked ? hint : "Move earlier"}
                  onClick={() => void move(image.id, -1)}
                >
                  Earlier
                </button>
                <button
                  type="button"
                  className="h-7 rounded-sm border border-border px-1 text-xs text-muted disabled:opacity-40"
                  data-testid="section-image-later"
                  aria-label={`Move ${image.name} later`}
                  disabled={locked || busy || index === images.length - 1}
                  title={locked ? hint : "Move later"}
                  onClick={() => void move(image.id, 1)}
                >
                  Later
                </button>
                <button
                  type="button"
                  className="h-7 rounded-sm border border-border px-1 text-xs text-muted disabled:opacity-40"
                  data-testid="section-image-remove"
                  aria-label={`Remove ${image.name}`}
                  disabled={locked || busy}
                  title={locked ? hint : "Remove"}
                  onClick={() => void remove(image.id)}
                >
                  Remove
                </button>
              </div>
            </li>
          ))}
        </ul>
      ) : null}
      {error ? (
        <p className="mt-1 text-xs text-danger" role="status" data-testid="section-images-error">{error}</p>
      ) : null}
    </div>
  );
}
