import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { StickySaveBar } from "@/components/save/sticky-save-bar";
import { Button } from "@/components/ui/button";
import { Input, Label, Select, Textarea } from "@/components/ui/input";
import {
  getAiImageDesk,
  getAiImageUsage,
  pollAiImage,
  readAiImage,
  saveAiImageCaps,
  saveAiImageFilter,
  saveAiImageModel,
  saveAiImageToJob,
  startAiImage,
} from "@/lib/ai-image";
import {
  IMAGE_SIZES,
  defaultSteps,
  formatImageWait,
  imageModelLabel,
  parseImageModel,
  type ImageModelId,
} from "@/lib/ai-image-core";

type Desk = Awaited<ReturnType<typeof getAiImageDesk>>;

const MODEL_IDS: ImageModelId[] = ["sdxl", "flux-schnell"];

export function LocalAiImages() {
  const desk = useQuery({ queryKey: ["ai-image-desk"], queryFn: () => getAiImageDesk() });
  if (desk.isPending) return <p className="mt-3 text-sm text-muted">Loading…</p>;
  if (desk.isError) return <p className="mt-3 text-sm text-danger">{(desk.error as Error).message}</p>;
  return <ImagesBody desk={desk.data} />;
}

function ImagesBody({ desk }: { desk: Desk }) {
  return (
    <div data-testid="local-ai-images" className="mt-3 flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto">
      <p className="text-xs text-muted">Pictures stay on the shop server. Only you can open yours.</p>
      {desk.isAdmin ? <ImageSettings desk={desk} /> : null}
      {desk.isOwner ? <ImageFilterForm desk={desk} /> : null}
      <DrawForm desk={desk} />
      <Library desk={desk} />
      {desk.isAdmin ? <UsageTable /> : null}
    </div>
  );
}

function ImageSettings({ desk }: { desk: Desk }) {
  const qc = useQueryClient();
  const [on, setOn] = useState<Record<string, boolean>>(() => {
    const next: Record<string, boolean> = {};
    for (const id of MODEL_IDS) next[id] = desk.models.some((model) => model.modelId === id && model.enabled);
    return next;
  });
  const [cap, setCap] = useState(desk.caps ?? { userDailyImages: 20, shopDailyImages: 100 });
  const savedOn = JSON.stringify(
    Object.fromEntries(MODEL_IDS.map((id) => [id, desk.models.some((model) => model.modelId === id && model.enabled)])),
  );
  const capsDirty = desk.caps != null && (cap.userDailyImages !== desk.caps.userDailyImages || cap.shopDailyImages !== desk.caps.shopDailyImages);
  const modelsDirty = JSON.stringify(on) !== savedOn;
  const dirty = capsDirty || modelsDirty;
  const save = useMutation({
    mutationFn: async () => {
      if (capsDirty && desk.caps) await saveAiImageCaps({ data: cap });
      for (const id of MODEL_IDS) {
        const was = desk.models.some((model) => model.modelId === id && model.enabled);
        if (Boolean(on[id]) !== was) await saveAiImageModel({ data: { modelId: id, enabled: Boolean(on[id]) } });
      }
    },
    onSuccess: () => void qc.invalidateQueries({ queryKey: ["ai-image-desk"] }),
  });
  const installed = (id: string) => desk.configured && desk.allowlist.includes(id);

  return (
    <form
      className="rounded-sm border border-border p-3"
      onSubmit={(e) => {
        e.preventDefault();
        if (dirty) save.mutate();
      }}
    >
      <StickySaveBar
        edge="inline"
        dirty={dirty}
        pending={save.isPending}
        error={save.isError ? (save.error as Error).message : null}
        saveLabel="Save image settings"
        onSave={() => save.mutate()}
        onDiscard={() => {
          const next: Record<string, boolean> = {};
          for (const id of MODEL_IDS) next[id] = desk.models.some((model) => model.modelId === id && model.enabled);
          setOn(next);
          if (desk.caps) setCap(desk.caps);
        }}
      />
      <h2 className="text-sm font-medium">Image models and daily limits</h2>
      <p className="mt-1 text-xs text-muted">SDXL fits on the shop GPU after chat unloads. FLUX.1 schnell is Apache 2.0 and stays off unless the host installed a file that fits. FLUX.1-dev is not available.</p>
      {desk.disk?.warn ? (
        <p className="mt-2 text-xs text-danger">GPU host disk is {desk.disk.usedPct}% full. {desk.disk.block ? "New pictures are blocked at 90%." : "A warning starts at 70%."}</p>
      ) : null}
      <div className="mt-3 grid gap-2">
        {MODEL_IDS.map((id) => (
          <label key={id} className="flex min-h-11 items-center gap-2 text-sm">
            <input
              type="checkbox"
              checked={Boolean(on[id])}
              disabled={!installed(id) && !on[id]}
              onChange={(e) => setOn({ ...on, [id]: e.target.checked })}
            />
            <span>
              {imageModelLabel(id)}
              {installed(id) ? "" : " · not installed on the image server"}
            </span>
          </label>
        ))}
      </div>
      <div className="mt-3 grid gap-2 sm:grid-cols-2">
        <div>
          <Label htmlFor="img-user-cap">Images per person per day</Label>
          <Input
            id="img-user-cap"
            inputMode="numeric"
            value={cap.userDailyImages}
            onChange={(e) => setCap({ ...cap, userDailyImages: Number(e.target.value) })}
          />
        </div>
        <div>
          <Label htmlFor="img-shop-cap">Images per shop per day</Label>
          <Input
            id="img-shop-cap"
            inputMode="numeric"
            value={cap.shopDailyImages}
            onChange={(e) => setCap({ ...cap, shopDailyImages: Number(e.target.value) })}
          />
        </div>
      </div>
    </form>
  );
}

function ImageFilterForm({ desk }: { desk: Desk }) {
  const qc = useQueryClient();
  const saved = desk.filter ?? { blockSexual: true, blockViolence: true, extraTerms: "" };
  const [draft, setDraft] = useState(saved);
  const dirty = draft.blockSexual !== saved.blockSexual || draft.blockViolence !== saved.blockViolence || draft.extraTerms !== saved.extraTerms;
  const save = useMutation({
    mutationFn: () => saveAiImageFilter({ data: draft }),
    onSuccess: (saved) => {
      setDraft(saved);
      void qc.invalidateQueries({ queryKey: ["ai-image-desk"] });
    },
  });
  return (
    <form
      className="rounded-sm border border-border p-3"
      onSubmit={(e) => {
        e.preventDefault();
        if (dirty) save.mutate();
      }}
    >
      <StickySaveBar
        edge="inline"
        dirty={dirty}
        pending={save.isPending}
        error={save.isError ? (save.error as Error).message : null}
        saveLabel="Save filter"
        onSave={() => save.mutate()}
        onDiscard={() => setDraft(saved)}
      />
      <h2 className="text-sm font-medium">Image filter</h2>
      <p className="mt-1 text-xs text-muted">Sexual content and graphic violence start on. A request that sexualises a child is always refused.</p>
      <label className="mt-2 flex min-h-11 items-center gap-2 text-sm">
        <input type="checkbox" checked={draft.blockSexual} onChange={(e) => setDraft({ ...draft, blockSexual: e.target.checked })} />
        Block sexual content
      </label>
      <label className="flex min-h-11 items-center gap-2 text-sm">
        <input type="checkbox" checked={draft.blockViolence} onChange={(e) => setDraft({ ...draft, blockViolence: e.target.checked })} />
        Block graphic violence
      </label>
      <div className="mt-2">
        <Label htmlFor="img-extra">Extra words, one per line</Label>
        <Textarea id="img-extra" value={draft.extraTerms} onChange={(e) => setDraft({ ...draft, extraTerms: e.target.value })} />
      </div>
    </form>
  );
}

function DrawForm({ desk }: { desk: Desk }) {
  const qc = useQueryClient();
  const enabled = desk.models.filter((model) => model.enabled && parseImageModel(model.modelId));
  const [modelId, setModelId] = useState(enabled[0]?.modelId ?? "sdxl");
  const [prompt, setPrompt] = useState("");
  const [size, setSize] = useState(`${IMAGE_SIZES[0].width}x${IMAGE_SIZES[0].height}`);
  const [steps, setSteps] = useState(defaultSteps(parseImageModel(modelId) ?? "sdxl"));
  const [seed, setSeed] = useState("");
  const [jobId, setJobId] = useState<string | null>(desk.openJobId);
  const parsed = parseImageModel(modelId) ?? "sdxl";
  const [width, height] = size.split("x").map((part) => Number(part));

  useEffect(() => {
    setSteps(defaultSteps(parsed));
  }, [parsed]);

  const start = useMutation({
    mutationFn: () =>
      startAiImage({
        data: {
          modelId,
          prompt,
          width,
          height,
          steps,
          seed: seed.trim() === "" ? null : Number(seed),
        },
      }),
    onSuccess: (job) => {
      setJobId(job.id);
      setPrompt("");
    },
  });
  const job = useQuery({
    queryKey: ["ai-image-job", jobId],
    queryFn: () => pollAiImage({ data: { id: jobId! } }),
    enabled: Boolean(jobId),
    refetchInterval: (query) => {
      const status = query.state.data?.status;
      return status === "queued" || status === "running" ? 1500 : false;
    },
  });
  useEffect(() => {
    if (job.data?.status === "done") void qc.invalidateQueries({ queryKey: ["ai-image-desk"] });
  }, [job.data?.status, job.data?.imageId, qc]);

  const waiting = job.data?.status === "queued" || job.data?.status === "running";

  return (
    <form
      className="grid gap-2"
      onSubmit={(e) => {
        e.preventDefault();
        if (!start.isPending && !waiting) start.mutate();
      }}
    >
      <Label htmlFor="img-prompt">Prompt</Label>
      <Textarea id="img-prompt" value={prompt} onChange={(e) => setPrompt(e.target.value)} placeholder="A concept sketch of the pump room" />
      <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-4">
        <div>
          <Label htmlFor="img-model">Model</Label>
          <Select id="img-model" value={modelId} onChange={(e) => setModelId(e.target.value)}>
            {enabled.length ? (
              enabled.map((model) => (
                <option key={model.modelId} value={model.modelId}>
                  {model.displayName}
                </option>
              ))
            ) : (
              <option value="sdxl">No image model is on</option>
            )}
          </Select>
        </div>
        <div>
          <Label htmlFor="img-size">Size</Label>
          <Select id="img-size" value={size} onChange={(e) => setSize(e.target.value)}>
            {IMAGE_SIZES.map((item) => (
              <option key={item.label} value={`${item.width}x${item.height}`}>
                {item.label}
              </option>
            ))}
          </Select>
        </div>
        <div>
          <Label htmlFor="img-steps">Steps</Label>
          <Input id="img-steps" inputMode="numeric" value={steps} onChange={(e) => setSteps(Number(e.target.value))} />
        </div>
        <div>
          <Label htmlFor="img-seed">Seed</Label>
          <Input id="img-seed" inputMode="numeric" value={seed} placeholder="Random" onChange={(e) => setSeed(e.target.value)} />
        </div>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <Button type="submit" disabled={!desk.configured || !enabled.length || start.isPending || Boolean(waiting) || !prompt.trim()}>
          {start.isPending ? "Sending…" : "Create image"}
        </Button>
        {!desk.configured ? <span className="text-xs text-muted">Image generation is not set up on this server yet.</span> : null}
      </div>
      {start.isError ? <p className="text-xs text-danger">{(start.error as Error).message}</p> : null}
      {job.data ? (
        <p className="text-xs text-muted" data-testid="ai-image-wait">
          {job.data.note}
        </p>
      ) : null}
      {job.isError ? <p className="text-xs text-danger">{(job.error as Error).message}</p> : null}
    </form>
  );
}

function Library({ desk }: { desk: Desk }) {
  const [picked, setPicked] = useState<string | null>(desk.images[0]?.id ?? null);
  const [jobId, setJobId] = useState(desk.jobs[0] ? String(desk.jobs[0].id) : "");
  const image = useQuery({
    queryKey: ["ai-image-file", picked],
    queryFn: () => readAiImage({ data: { id: picked! } }),
    enabled: Boolean(picked),
  });
  const save = useMutation({
    mutationFn: () => saveAiImageToJob({ data: { imageId: picked!, jobId: Number(jobId) } }),
  });
  const current = desk.images.find((item) => item.id === picked) ?? desk.images[0];

  function download() {
    const png = image.data?.pngBase64;
    const item = image.data?.item ?? current;
    if (!png || !item) return;
    const link = document.createElement("a");
    link.href = `data:image/png;base64,${png}`;
    link.download = `${item.modelId}-${item.width}x${item.height}-${item.seed}.png`;
    link.click();
  }

  if (!desk.images.length) return <p className="text-sm text-muted">No pictures yet.</p>;
  return (
    <div className="grid gap-3 border-t border-border pt-3 lg:grid-cols-[16rem_minmax(0,1fr)]">
      <ul className="max-h-80 overflow-y-auto text-sm">
        {desk.images.map((item) => (
          <li key={item.id}>
            <button
              type="button"
              className="flex min-h-11 w-full items-center px-2 text-left hover:bg-surface"
              onClick={() => setPicked(item.id)}
            >
              <span className="truncate">{item.prompt || "Picture"}</span>
            </button>
          </li>
        ))}
      </ul>
      <div>
        {image.data?.pngBase64 ? (
          <img
            alt={image.data.item.prompt || "Generated picture"}
            src={`data:image/png;base64,${image.data.pngBase64}`}
            className="max-h-80 max-w-full rounded-sm border border-border"
          />
        ) : (
          <p className="text-xs text-muted">{image.isError ? (image.error as Error).message : "Opening…"}</p>
        )}
        {current ? (
          <p className="mt-2 text-xs text-muted">
            {imageModelLabel(current.modelId)} · {current.width}×{current.height} · {current.steps} steps · seed {current.seed}
          </p>
        ) : null}
        <div className="mt-2 flex flex-wrap items-end gap-2">
          <Button type="button" variant="secondary" disabled={!image.data?.pngBase64} onClick={download}>
            Download
          </Button>
          <div>
            <Label htmlFor="img-job">Job</Label>
            <Select id="img-job" value={jobId} onChange={(e) => setJobId(e.target.value)}>
              {desk.jobs.length ? null : <option value="">No jobs on this shop</option>}
              {desk.jobs.map((job) => (
                <option key={job.id} value={String(job.id)}>
                  {job.number} {job.name}
                </option>
              ))}
            </Select>
          </div>
          <Button type="button" variant="secondary" disabled={!picked || !jobId || save.isPending} onClick={() => save.mutate()}>
            {save.isPending ? "Saving…" : "Save to job"}
          </Button>
        </div>
        {save.isError ? <p className="mt-1 text-xs text-danger">{(save.error as Error).message}</p> : null}
        {save.data ? (
          <p className="mt-1 text-xs text-muted">
            Saved {save.data.filename} to {save.data.folder} on job {save.data.number}.
          </p>
        ) : null}
      </div>
    </div>
  );
}

function UsageTable() {
  const usage = useQuery({ queryKey: ["ai-image-usage"], queryFn: () => getAiImageUsage() });
  if (usage.isPending) return <p className="text-sm text-muted">Loading image usage…</p>;
  if (usage.isError) return <p className="text-sm text-danger">{(usage.error as Error).message}</p>;
  return (
    <div className="overflow-x-auto border-t border-border pt-3">
      <h2 className="text-sm font-medium">Image usage</h2>
      <p className="mt-1 text-xs text-muted">Who, which model, when, how many pictures, and how many seconds. Prompts and pictures are not in this log.</p>
      <table className="mt-2 w-full min-w-[36rem] text-left text-xs">
        <thead className="text-muted">
          <tr>
            <th className="py-1 pr-2 font-medium">When</th>
            <th className="py-1 pr-2 font-medium">Person</th>
            <th className="py-1 pr-2 font-medium">Model</th>
            <th className="py-1 pr-2 font-medium">Images</th>
            <th className="py-1 pr-2 font-medium">Seconds</th>
            <th className="py-1 font-medium">Result</th>
          </tr>
        </thead>
        <tbody>
          {usage.data.rows.map((row) => (
            <tr key={row.id} className="border-t border-border">
              <td className="py-1 pr-2">{row.createdAt.replace("T", " ").slice(0, 16)}</td>
              <td className="py-1 pr-2">{row.userId}</td>
              <td className="py-1 pr-2">{row.modelId}</td>
              <td className="py-1 pr-2">{row.imageCount}</td>
              <td className="py-1 pr-2">{row.seconds}</td>
              <td className="py-1">{row.outcome}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
