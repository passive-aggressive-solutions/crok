#!/usr/bin/env python3
"""One image, then exit, so the weights leave the GPU.

The gateway starts this after it has unloaded Ollama. The prompt is read from
a file, not from the command line. FLUX.1-dev is refused. SDXL is the model
that fits on the 24 GiB card once chat is unloaded.

from_single_file would fetch the SDXL config from Hugging Face on first load.
This process stays offline. The config directory is copied in during install.
"""
from __future__ import annotations

import argparse
import os
import sys

# Set before diffusers or huggingface_hub is imported. A value in the environment
# cannot turn the network back on.
os.environ["HF_HUB_OFFLINE"] = "1"
os.environ["TRANSFORMERS_OFFLINE"] = "1"
os.environ["HF_HUB_DISABLE_TELEMETRY"] = "1"

ALLOWED = {"sdxl": "SDXL_WEIGHTS", "flux-schnell": "FLUX_SCHNELL_WEIGHTS"}
SDXL_CONFIG_DEFAULT = "/var/lib/crok-image/models/sdxl-config"
# Diffusers-format config for stabilityai/stable-diffusion-xl-base-1.0.
# Text and JSON only. The weight file is separate and is not in this list.
SDXL_CONFIG_FILES = (
    "model_index.json",
    "scheduler/scheduler_config.json",
    "text_encoder/config.json",
    "text_encoder_2/config.json",
    "tokenizer/merges.txt",
    "tokenizer/special_tokens_map.json",
    "tokenizer/tokenizer_config.json",
    "tokenizer/vocab.json",
    "tokenizer_2/merges.txt",
    "tokenizer_2/special_tokens_map.json",
    "tokenizer_2/tokenizer_config.json",
    "tokenizer_2/vocab.json",
    "unet/config.json",
    "vae/config.json",
)


def force_offline() -> None:
    os.environ["HF_HUB_OFFLINE"] = "1"
    os.environ["TRANSFORMERS_OFFLINE"] = "1"
    os.environ["HF_HUB_DISABLE_TELEMETRY"] = "1"
    os.environ.setdefault("HF_HOME", "/var/lib/crok-image/cache")
    os.environ.setdefault("HUGGINGFACE_HUB_CACHE", "/var/lib/crok-image/cache")


def refuse_dev(path: str) -> None:
    name = os.path.basename(path).lower()
    if "flux" in name and "dev" in name:
        sys.exit("FLUX.1-dev is not allowed")


def sdxl_config_root() -> str:
    return os.environ.get("SDXL_CONFIG", SDXL_CONFIG_DEFAULT).strip() or SDXL_CONFIG_DEFAULT


def sdxl_config_problem(root: str | None = None) -> str | None:
    """None when the local SDXL config is complete. Otherwise a message that does not fetch it."""
    directory = root if root is not None else sdxl_config_root()
    if not os.path.isdir(directory):
        return (
            "SDXL_CONFIG is missing at %s. from_single_file will not fetch it. "
            "Run fetch-sdxl-config.sh on a machine that can reach the internet, copy that directory in, "
            "and install it with install-sdxl-config.sh. This worker stays offline."
            % directory
        )
    missing = [rel for rel in SDXL_CONFIG_FILES if not os.path.isfile(os.path.join(directory, rel))]
    if missing:
        shown = ", ".join(missing[:6])
        extra = "" if len(missing) <= 6 else " and %d more" % (len(missing) - 6)
        return (
            "SDXL_CONFIG at %s is incomplete (missing %s%s). from_single_file will not fetch it. "
            "Re-run fetch-sdxl-config.sh and install-sdxl-config.sh. This worker stays offline."
            % (directory, shown, extra)
        )
    return None


def _load_sdxl(weights: str, prompt: str, args, torch, pipeline_cls):
    problem = sdxl_config_problem()
    if problem:
        sys.exit(problem)
    config = sdxl_config_root()
    try:
        pipe = pipeline_cls.from_single_file(
            weights,
            config=config,
            local_files_only=True,
            torch_dtype=torch.float16,
        )
    except Exception as exc:
        sys.exit(
            "SDXL did not load from the local config at %s. This worker does not use the network. %s"
            % (config, exc)
        )
    pipe.to("cuda")
    return pipe(
        prompt,
        width=args.width,
        height=args.height,
        num_inference_steps=args.steps,
        generator=torch.Generator(device="cuda").manual_seed(args.seed),
    ).images[0]


def _load_flux(weights: str, prompt: str, args, torch, pipeline_cls):
    config = os.environ.get("FLUX_SCHNELL_CONFIG", "").strip()
    if not config or not os.path.isfile(os.path.join(config, "model_index.json")):
        sys.exit(
            "flux-schnell config is not installed (set FLUX_SCHNELL_CONFIG to a local diffusers directory). "
            "This worker does not download it."
        )
    try:
        pipe = pipeline_cls.from_single_file(
            weights,
            config=config,
            local_files_only=True,
            torch_dtype=torch.bfloat16,
        )
    except Exception as exc:
        sys.exit(
            "flux-schnell did not load from the local config at %s. This worker does not use the network. %s"
            % (config, exc)
        )
    pipe.to("cuda")
    return pipe(
        prompt,
        width=args.width,
        height=args.height,
        num_inference_steps=args.steps,
        guidance_scale=0.0,
        max_sequence_length=256,
        generator=torch.Generator(device="cuda").manual_seed(args.seed),
    ).images[0]


def self_test() -> int:
    force_offline()
    os.environ["HF_HUB_OFFLINE"] = "0"
    os.environ["TRANSFORMERS_OFFLINE"] = "0"
    force_offline()
    assert os.environ["HF_HUB_OFFLINE"] == "1", os.environ["HF_HUB_OFFLINE"]
    assert os.environ["TRANSFORMERS_OFFLINE"] == "1"
    missing = sdxl_config_problem("/tmp/crok-sdxl-config-missing")
    assert missing and "SDXL_CONFIG is missing" in missing and "will not fetch" in missing and "stays offline" in missing, missing
    import tempfile

    with tempfile.TemporaryDirectory() as directory:
        partial = sdxl_config_problem(directory)
        assert partial and "model_index.json" in partial and "will not fetch" in partial, partial
        for rel in SDXL_CONFIG_FILES:
            path = os.path.join(directory, rel)
            os.makedirs(os.path.dirname(path), exist_ok=True)
            with open(path, "w", encoding="utf-8") as handle:
                handle.write("{}\n")
        assert sdxl_config_problem(directory) is None
    source = open(__file__, encoding="utf-8").read()
    assert source.count("local_files_only=True") >= 2, "both pipelines must stay offline"
    assert "from_single_file" in source
    print("self-test ok")
    return 0


def main() -> int:
    force_offline()
    if "--list-config" in sys.argv[1:]:
        for rel in SDXL_CONFIG_FILES:
            print(rel)
        return 0
    if "--self-test" in sys.argv[1:]:
        return self_test()
    parser = argparse.ArgumentParser()
    parser.add_argument("--model", required=True)
    parser.add_argument("--prompt-file", required=True)
    parser.add_argument("--width", type=int, required=True)
    parser.add_argument("--height", type=int, required=True)
    parser.add_argument("--steps", type=int, required=True)
    parser.add_argument("--seed", type=int, required=True)
    parser.add_argument("--out", required=True)
    args = parser.parse_args()
    model = args.model.strip().lower()
    if model not in ALLOWED:
        sys.exit("That image model is not allowed")
    weights = os.environ.get(ALLOWED[model], "")
    if not weights or not os.path.isfile(weights):
        sys.exit("weights are not installed")
    refuse_dev(weights)
    if model == "sdxl":
        problem = sdxl_config_problem()
        if problem:
            sys.exit(problem)
    with open(args.prompt_file, "r", encoding="utf-8") as handle:
        prompt = handle.read()
    if not prompt.strip():
        sys.exit("empty prompt")

    import torch
    from diffusers import FluxPipeline, StableDiffusionXLPipeline

    if model == "sdxl":
        image = _load_sdxl(weights, prompt, args, torch, StableDiffusionXLPipeline)
    else:
        image = _load_flux(weights, prompt, args, torch, FluxPipeline)
    image.save(args.out)
    del image
    if torch.cuda.is_available():
        torch.cuda.empty_cache()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
