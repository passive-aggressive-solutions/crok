import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { Link, useNavigate } from "@tanstack/react-router";
import { Button } from "@/components/ui/button";
import { ContextMenu, menuPointFromButton, menuRowHandlers, type ContextMenuItem, type MenuPoint } from "@/components/ui/context-menu";
import { Input, Label, Select, Textarea } from "@/components/ui/input";
import { cancelAiStudio, listAiStudio, startAiStudio, studioFileLinks } from "@/lib/ai-studio";
import {
  STUDIO_IMAGE_MAX_BYTES,
  STUDIO_IMAGE_SIZES,
  STUDIO_VIDEO_LENGTHS,
  STUDIO_VIDEO_SIZES,
  defaultStudioRequest,
  modelSteps,
  modelsForKind,
  studioActionIds,
  studioEstimateSeconds,
  studioLine,
  studioModel,
  studioWhen,
  type StudioKind,
  type StudioRequest,
} from "@/lib/ai-studio-core";

type Job = Awaited<ReturnType<typeof listAiStudio>>["jobs"][number];

function sizeLabel(width: number, height: number): string {
  return `${width} × ${height}`;
}

export function LocalAiStudio() {
  const qc = useQueryClient();
  const desk = useQuery({
    queryKey: ["ai-studio"],
    queryFn: () => listAiStudio(),
    refetchInterval: (query) => {
      const jobs = query.state.data?.jobs ?? [];
      return jobs.some((job) => job.status === "queued" || job.status === "waiting" || job.status === "rendering" || job.status === "saving") ? 2000 : false;
    },
  });
  const [form, setForm] = useState<StudioRequest>(() => defaultStudioRequest("image"));
  const [fileNote, setFileNote] = useState("");
  const [selected, setSelected] = useState<string | null>(null);
  const [menu, setMenu] = useState<{ x: number; y: number; job: Job } | null>(null);
  const navigate = useNavigate();

  const jobs = desk.data?.jobs ?? [];
  const selectedJob = jobs.find((job) => job.id === selected) ?? null;
  const preview = useQuery({
    queryKey: ["ai-studio-link", selectedJob?.id, selectedJob?.fileId],
    queryFn: () => studioFileLinks({ data: { id: selectedJob!.id } }),
    enabled: Boolean(selectedJob?.own && selectedJob.fileId && selectedJob.status === "done"),
  });

  const generate = useMutation({
    mutationFn: () =>
      startAiStudio({
        data: {
          kind: form.kind,
          modelId: form.modelId,
          prompt: form.prompt,
          negative: form.negative,
          seconds: form.seconds,
          width: form.width,
          height: form.height,
          steps: form.steps,
          smooth: form.smooth,
          upscale: form.upscale,
          imageBase64: form.imageBase64,
        },
      }),
    onSuccess: (job) => {
      setSelected(job.id);
      void qc.invalidateQueries({ queryKey: ["ai-studio"] });
    },
  });

  const cancel = useMutation({
    mutationFn: (id: string) => cancelAiStudio({ data: { id } }),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ["ai-studio"] }),
  });

  function setKind(kind: StudioKind) {
    const next = defaultStudioRequest(kind);
    setForm({ ...next, prompt: form.prompt, negative: form.negative });
    setFileNote("");
  }

  function setModel(modelId: string) {
    const model = studioModel(modelId);
    if (!model) return;
    setForm({ ...form, modelId: model.id, kind: model.kind, width: model.width, height: model.height, steps: modelSteps(model.id), smooth: model.kind === "video" ? form.smooth : false, upscale: model.kind === "image" ? form.upscale : false });
  }

  async function onStartImage(file: File | undefined) {
    setFileNote("");
    if (!file) {
      setForm({ ...form, imageBase64: "" });
      return;
    }
    if (file.size > STUDIO_IMAGE_MAX_BYTES) {
      setFileNote("The starting image is over 8 MB.");
      return;
    }
    const dataUrl = await new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result || ""));
      reader.onerror = () => reject(reader.error ?? new Error("That image could not be read."));
      reader.readAsDataURL(file);
    });
    const comma = dataUrl.indexOf(",");
    setForm({ ...form, imageBase64: comma >= 0 ? dataUrl.slice(comma + 1) : "" });
    setFileNote(file.name);
  }

  function openMenu(job: Job, point: MenuPoint) {
    if (studioActionIds(job).length === 0) return;
    setMenu({ x: point.clientX, y: point.clientY, job });
  }

  function menuItems(job: Job): ContextMenuItem[] {
    const ids = studioActionIds(job);
    const items: ContextMenuItem[] = [];
    if (ids.includes("cancel")) {
      items.push({
        id: "cancel",
        label: "Cancel",
        testId: "studio-cancel",
        onSelect: () => cancel.mutate(job.id),
      });
    }
    if (ids.includes("open")) {
      items.push({
        id: "open",
        label: "Open in My Files",
        testId: "studio-open-files",
        onSelect: () => {
          void navigate({ to: "/me/files" });
        },
      });
    }
    if (ids.includes("download")) {
      items.push({
        id: "download",
        label: "Download",
        testId: "studio-download",
        onSelect: () => {
          void studioFileLinks({ data: { id: job.id } }).then((links) => {
            window.location.assign(links.download);
          });
        },
      });
    }
    return items;
  }

  const sizes = form.kind === "video" ? STUDIO_VIDEO_SIZES : STUDIO_IMAGE_SIZES;
  const models = modelsForKind(form.kind);

  return (
    <div data-help="ai-studio" data-testid="local-ai-studio" className="mt-3 flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto">
      <p className="text-xs text-muted">Pictures and short videos stay in My Files, in the AI Studio folder. Nothing here expires.</p>
      <form
        data-testid="studio-form"
        className="flex max-w-xl flex-col gap-3"
        onSubmit={(event) => {
          event.preventDefault();
          if (form.prompt.trim()) generate.mutate();
        }}
      >
        <div className="flex flex-wrap items-end gap-3">
          <div>
            <Label htmlFor="studio-kind">Kind</Label>
            <Select
              id="studio-kind"
              data-testid="studio-kind"
              className="w-fit"
              value={form.kind}
              onChange={(event) => setKind(event.target.value === "video" ? "video" : "image")}
            >
              <option value="image">Image</option>
              <option value="video">Video</option>
            </Select>
          </div>
          <div>
            <Label htmlFor="studio-model">Model</Label>
            <Select
              id="studio-model"
              data-testid="studio-model"
              className="w-fit"
              value={form.modelId}
              onChange={(event) => setModel(event.target.value)}
            >
              {models.map((model) => (
                <option key={model.id} value={model.id}>
                  {model.label}
                </option>
              ))}
            </Select>
          </div>
        </div>
        <div>
          <Label htmlFor="studio-prompt">Prompt</Label>
          <Textarea
            id="studio-prompt"
            data-testid="studio-prompt"
            value={form.prompt}
            maxLength={2000}
            rows={3}
            onChange={(event) => setForm({ ...form, prompt: event.target.value })}
          />
        </div>
        <div>
          <Label htmlFor="studio-negative">Negative (optional)</Label>
          <Input
            id="studio-negative"
            value={form.negative}
            maxLength={1000}
            onChange={(event) => setForm({ ...form, negative: event.target.value })}
          />
        </div>
        {form.kind === "video" ? (
          <div>
            <Label htmlFor="studio-image">Starting image (optional)</Label>
            <input
              id="studio-image"
              data-testid="studio-image"
              type="file"
              accept="image/png,image/jpeg,image/webp"
              className="block text-sm"
              onChange={(event) => void onStartImage(event.target.files?.[0])}
            />
            {fileNote ? <p className="mt-1 text-xs text-muted">{fileNote}</p> : null}
          </div>
        ) : null}
        <div className="flex flex-wrap items-end gap-3">
          {form.kind === "video" ? (
            <div>
              <Label htmlFor="studio-length">Length</Label>
              <Select
                id="studio-length"
                className="w-fit"
                value={String(form.seconds)}
                onChange={(event) => setForm({ ...form, seconds: Number(event.target.value) })}
              >
                {STUDIO_VIDEO_LENGTHS.map((seconds) => (
                  <option key={seconds} value={seconds}>
                    {seconds} s
                  </option>
                ))}
              </Select>
            </div>
          ) : null}
          <div>
            <Label htmlFor="studio-size">Size</Label>
            <Select
              id="studio-size"
              className="w-fit"
              value={`${form.width}x${form.height}`}
              onChange={(event) => {
                const [width, height] = event.target.value.split("x").map(Number);
                setForm({ ...form, width, height });
              }}
            >
              {sizes.map((size) => (
                <option key={size.label} value={`${size.width}x${size.height}`}>
                  {sizeLabel(size.width, size.height)}
                </option>
              ))}
            </Select>
          </div>
        </div>
        <p className="text-xs text-muted">
          {modelSteps(form.modelId)} steps · about {studioEstimateSeconds(form.modelId, form.seconds || 3, form.width, form.height, form.smooth, form.upscale)} s
        </p>
        <div className="flex flex-wrap gap-4">
          <label className="flex min-h-11 items-center gap-2 text-sm">
            <input
              type="checkbox"
              checked={form.smooth}
              disabled={form.kind !== "video"}
              onChange={(event) => setForm({ ...form, smooth: event.target.checked })}
            />
            Smooth motion
          </label>
          <label className="flex min-h-11 items-center gap-2 text-sm">
            <input
              type="checkbox"
              checked={form.upscale}
              disabled={form.kind !== "image"}
              onChange={(event) => setForm({ ...form, upscale: event.target.checked })}
            />
            Upscale
          </label>
        </div>
        <div>
          <Button type="submit" data-testid="studio-generate" disabled={!form.prompt.trim() || generate.isPending}>
            {generate.isPending ? "Starting…" : "Generate"}
          </Button>
        </div>
        {generate.error ? <p className="text-sm text-danger">{(generate.error as Error).message}</p> : null}
      </form>

      <div data-testid="studio-jobs">
        <h2 className="text-sm font-medium">Jobs</h2>
        {desk.isPending ? <p className="mt-2 text-sm text-muted">Loading…</p> : null}
        {desk.isError ? <p className="mt-2 text-sm text-danger">{(desk.error as Error).message}</p> : null}
        {desk.data && jobs.length === 0 ? <p className="mt-2 text-sm text-muted">No studio jobs yet.</p> : null}
        <ul className="mt-2 flex flex-col gap-1">
          {jobs.map((job) => {
            const actions = studioActionIds(job);
            const line = studioLine(job);
            return (
              <li key={job.id}>
                <div
                  className="flex items-center gap-2 rounded-sm border border-border px-2 py-1"
                  {...(actions.length ? menuRowHandlers((point) => openMenu(job, point)) : {})}
                >
                  <button type="button" className="min-w-0 flex-1 text-left" onClick={() => setSelected(job.id)}>
                    <span className="block text-sm">{line}</span>
                    <span className="block text-xs text-muted">
                      {job.modelLabel}
                      {job.own ? "" : " · Another person's job"}
                      {job.promptPreview ? ` · ${job.promptPreview}` : ""}
                      {job.createdAt ? ` · ${studioWhen(job.createdAt)}` : ""}
                    </span>
                    {job.error ? <span className="block text-xs text-danger">{job.error}</span> : null}
                  </button>
                  {actions.length ? (
                    <button
                      type="button"
                      className="h-11 w-11 shrink-0 text-lg"
                      aria-label={`Actions for ${job.modelLabel}`}
                      onClick={(event) => openMenu(job, menuPointFromButton(event))}
                    >
                      …
                    </button>
                  ) : null}
                </div>
              </li>
            );
          })}
        </ul>
      </div>

      {selectedJob ? (
        <div data-testid="studio-preview" className="max-w-xl">
          <h2 className="text-sm font-medium">Preview</h2>
          <p className="mt-1 text-sm">{studioLine(selectedJob)}</p>
          {selectedJob.error ? <p className="mt-1 text-sm text-danger">{selectedJob.error}</p> : null}
          {preview.data && selectedJob.kind === "image" ? (
            <img src={preview.data.inline} alt={selectedJob.fileName || "Studio image"} className="mt-2 max-h-64 max-w-full" />
          ) : null}
          {preview.data && selectedJob.kind === "video" ? (
            <video src={preview.data.inline} controls className="mt-2 max-h-64 max-w-full" />
          ) : null}
          {selectedJob.own && selectedJob.fileId ? (
            <p className="mt-2 flex flex-wrap gap-3 text-sm">
              {preview.data ? (
                <a href={preview.data.download}>Download</a>
              ) : null}
              <Link to="/me/files">Open in My Files</Link>
            </p>
          ) : null}
        </div>
      ) : null}

      {menu ? (
        <ContextMenu
          x={menu.x}
          y={menu.y}
          items={menuItems(menu.job)}
          testId="studio-menu"
          onClose={() => setMenu(null)}
        />
      ) : null}
    </div>
  );
}
