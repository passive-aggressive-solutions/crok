# ComfyUI workflow templates

The runner does not accept a workflow from the shop. It loads these files from
`/etc/crok-comfy/workflows` and writes only the fields named in
`comfy-runner.py`. Copy the real API-format graphs from the GPU container
(`/root/mrb-comfy-20261209/workflows/`) to that directory. Mode `0644`, owner
root. Do not commit the weight files or a customer prompt.

| File | Model |
| --- | --- |
| `ti2v5b.json` | Wan 2.2 TI2V-5B |
| `a14b_t2v.json` | Wan 2.2 A14B text to video |
| `a14b_i2v.json` | Wan 2.2 A14B image to video |
| `zimage.json` | Z-Image-Turbo |
| `ming_t2i.json` | Ming-Image-0.2-Design |
| `rife.json` | RIFE x2 |
| `seedvr2_upscale.json` | SeedVR2 still upscale, 1024 to 2048 |

Node ids the runner fills are listed in `comfy-runner.py` (`MODELS`). Leave the
links alone. The runner sets `filename_prefix` to `crok/<job id>` on the save
node.
