#!/usr/bin/env python3
"""Root-owned ComfyUI job runner for CROK Studio.

The GPU gateway is a systemd DynamicUser and must not run comfy-job (that
binary is root: it flock()s the card, starts comfyui.service, and stops it).
This process is the only one that calls /usr/local/bin/comfy-job.

The gateway writes a job spec (model key and checked fields, never a user
workflow) into the spool queue. This runner:

  * loads an allowlisted template from /etc/crok-comfy/workflows
  * fills the node ids from COMFY-JOB-API.md
  * calls comfy-job with a unique --label and filename_prefix
  * takes the last path in outputs
  * writes a result JSON the gateway can read

There is no progress stream. Status words are waiting, rendering, done, or
failed. A deadline covers the lock wait and the run. Non-JSON stdout is
"Failed: workflow rejected"; stderr stays in the journal.

No time-based delete. The gateway asks for cleanup after My Files has the
copy and the size and hash match. This process then removes that one file
from the ComfyUI output directory.
"""
from __future__ import annotations

import argparse
import hashlib
import json
import os
import signal
import subprocess
import sys
import tempfile
import threading
import time
import uuid

FAILED_REJECTED = "Failed: workflow rejected"
FAILED_BUSY = "Failed: GPU stayed busy"
OUTPUT_ROOT = os.environ.get("COMFY_OUTPUT_ROOT", "/srv/llm/comfyui/output")
INPUT_ROOT = os.environ.get("COMFY_INPUT_ROOT", "/srv/llm/comfyui/input")
LOCK_BUDGET = 600
STARTUP_BUDGET = 180

# Allowlisted templates and the inputs this runner is allowed to write.
# Node ids are the ones in COMFY-JOB-API.md. Links are not rewritten except
# the optional TI2V start_image, which the doc says to add.
MODELS = {
    "z-image": {
        "template": "zimage.json",
        "kind": "image",
        "eta": 10,
        "prefix_node": "10",
        "edits": [("4", "text", "prompt"), ("8", "seed", "seed"), ("7", "width", "width"), ("7", "height", "height")],
    },
    "ming": {
        "template": "ming_t2i.json",
        "kind": "image",
        "eta": 20,
        "prefix_node": "14",
        "edits": [
            ("6", "text", "prompt"),
            ("11", "noise_seed", "seed"),
            ("8", "width", "width"),
            ("8", "height", "height"),
            ("5", "width", "width"),
            ("5", "height", "height"),
        ],
    },
    "wan-5b": {
        "template": "ti2v5b.json",
        "kind": "video",
        "eta": 94,
        "frames_at": 73,
        "prefix_node": "11",
        "edits": [
            ("4", "text", "prompt"),
            ("5", "text", "negative"),
            ("8", "seed", "seed"),
            ("7", "width", "width"),
            ("7", "height", "height"),
            ("7", "length", "frames"),
            ("10", "fps", "fps"),
        ],
    },
    "wan-14b": {
        "template": "a14b_t2v.json",
        "i2v_template": "a14b_i2v.json",
        "kind": "video",
        "eta": 206,
        "frames_at": 49,
        "prefix_node": "13",
        "edits": [
            ("5", "text", "prompt"),
            ("6", "text", "negative"),
            ("9", "noise_seed", "seed"),
            ("10", "noise_seed", "seed"),
            ("20", "width", "width"),
            ("20", "height", "height"),
            ("20", "length", "frames"),
            ("12", "fps", "fps"),
        ],
        "i2v_edits": [("22", "width", "width"), ("22", "height", "height"), ("21", "image", "image_name")],
    },
    "rife": {
        "template": "rife.json",
        "kind": "video",
        "eta": 13,
        "prefix_node": "5",
        "edits": [("1", "file", "image_name"), ("3", "multiplier", "multiplier"), ("4", "fps", "fps")],
    },
    "seedvr2": {
        "template": "seedvr2_upscale.json",
        "kind": "image",
        "eta": 26,
        "prefix_node": "5",
        "edits": [("1", "image", "image_name"), ("4", "seed", "seed"), ("4", "resolution", "resolution")],
    },
}


class RunnerError(Exception):
    def __init__(self, message: str):
        super().__init__(message)
        self.message = message


def _log(line: str) -> None:
    sys.stderr.write(line.rstrip() + "\n")
    sys.stderr.flush()


def frames_for(model: str, seconds: int) -> tuple[int, int]:
    fps = 24 if model == "wan-5b" else 16
    raw = max(1, fps * int(seconds))
    n = max(1, round((raw - 1) / 4))
    return 4 * n + 1, fps


def estimate_eta(spec: dict) -> int:
    model = str(spec.get("model") or "")
    row = MODELS.get(model) or {}
    base = float(row.get("eta") or 60)
    frames_at = row.get("frames_at")
    if frames_at:
        frames, _fps = frames_for(model, int(spec.get("seconds") or 3))
        native_w = 1280 if model == "wan-5b" else 832
        native_h = 704 if model == "wan-5b" else 480
        pixels = (int(spec.get("width") or native_w) * int(spec.get("height") or native_h)) / float(native_w * native_h)
        base = base * (frames / float(frames_at)) * pixels
    if spec.get("smooth"):
        base += float(MODELS["rife"]["eta"])
    if spec.get("upscale"):
        base += float(MODELS["seedvr2"]["eta"])
    return max(5, min(600, int(round(base))))


def overall_deadline(eta: int, timeout: int) -> int:
    """Lock wait plus ComfyUI start plus the job. comfy-job's own --timeout ignores the lock wait."""
    return int(LOCK_BUDGET + STARTUP_BUDGET + max(timeout, eta))


def _prompt(doc: dict) -> dict:
    if isinstance(doc.get("prompt"), dict):
        return doc["prompt"]
    return doc


def apply_edits(doc: dict, edits: list, values: dict, prefix_node: str, prefix: str) -> dict:
    body = json.loads(json.dumps(doc))
    prompt = _prompt(body)
    for node, field, key in edits:
        if str(node) not in prompt or not isinstance(prompt[str(node)], dict):
            raise RunnerError("Workflow template is missing node %s." % node)
        inputs = prompt[str(node)].setdefault("inputs", {})
        if not isinstance(inputs, dict):
            raise RunnerError("Workflow template node %s has no inputs." % node)
        inputs[field] = values[key]
    if prefix_node:
        node = prompt.get(str(prefix_node))
        if isinstance(node, dict) and isinstance(node.get("inputs"), dict):
            node["inputs"]["filename_prefix"] = prefix
    return body


def add_start_image(doc: dict, filename: str) -> dict:
    """TI2V: the doc says to add start_image on node 7. The LoadImage id is ours."""
    prompt = _prompt(doc)
    prompt["9001"] = {"class_type": "LoadImage", "inputs": {"image": filename}}
    node = prompt.get("7")
    if not isinstance(node, dict):
        raise RunnerError("Workflow template is missing node 7.")
    node.setdefault("inputs", {})["start_image"] = ["9001", 0]
    return doc


def safe_output_path(root: str, rel: str) -> str:
    text = str(rel or "").replace("\\", "/").strip()
    if not text or text.startswith("/") or ".." in text.split("/"):
        raise RunnerError("The output path is not inside the ComfyUI output directory.")
    base = os.path.realpath(root)
    path = os.path.realpath(os.path.join(base, text))
    if path != base and not path.startswith(base + os.sep):
        raise RunnerError("The output path is not inside the ComfyUI output directory.")
    return path


def last_output(outputs) -> str:
    if not isinstance(outputs, list) or not outputs:
        raise RunnerError("comfy-job did not list an output.")
    return str(outputs[-1])


def parse_comfy_stdout(stdout: str, stderr: str) -> dict:
    """One JSON line means the job was accepted. Anything else is a rejected workflow."""
    line = ""
    for row in (stdout or "").splitlines():
        if row.strip().startswith("{"):
            line = row.strip()
    if not line:
        _log("comfy-job rejected the workflow: %s" % (stderr or "").strip()[:500])
        return {"ok": False, "error": FAILED_REJECTED}
    try:
        data = json.loads(line)
    except ValueError:
        _log("comfy-job rejected the workflow: %s" % (stderr or "").strip()[:500])
        return {"ok": False, "error": FAILED_REJECTED}
    if not isinstance(data, dict):
        _log("comfy-job rejected the workflow")
        return {"ok": False, "error": FAILED_REJECTED}
    # stderr from a successful run is not shown to the shop.
    if stderr and not data.get("ok", True):
        _log("comfy-job stderr: %s" % stderr.strip()[:500])
    return data


def file_sha256(path: str) -> str:
    digest = hashlib.sha256()
    with open(path, "rb") as handle:
        for chunk in iter(lambda: handle.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def _atomic_write(path: str, text: str) -> None:
    parent = os.path.dirname(path)
    os.makedirs(parent, exist_ok=True)
    tmp = path + ".tmp"
    with open(tmp, "w", encoding="utf-8") as handle:
        handle.write(text)
        handle.flush()
        os.fsync(handle.fileno())
    os.chmod(tmp, 0o660)
    os.replace(tmp, path)


def _read_json(path: str) -> dict:
    with open(path, "r", encoding="utf-8") as handle:
        data = json.load(handle)
    if not isinstance(data, dict):
        raise RunnerError("The job spec is not a JSON object.")
    return data


def build_workflow(spec: dict, workflows: str, prefix: str, image_name: str) -> dict:
    model = str(spec.get("model") or "")
    row = MODELS.get(model)
    if not row:
        raise RunnerError("That studio model is not allowlisted.")
    template = row["template"]
    edits = list(row["edits"])
    if model == "wan-14b" and image_name:
        template = row["i2v_template"]
        edits = edits + list(row["i2v_edits"])
    path = os.path.join(workflows, template)
    if not os.path.isfile(path):
        raise RunnerError("Workflow template %s is not installed." % template)
    frames, fps = frames_for(model, int(spec.get("seconds") or 3)) if row["kind"] == "video" else (0, 0)
    values = {
        "prompt": str(spec.get("prompt") or ""),
        "negative": str(spec.get("negative") or ""),
        "seed": int(spec.get("seed") or 1),
        "width": int(spec.get("width") or 1024),
        "height": int(spec.get("height") or 1024),
        "frames": frames,
        "fps": fps,
        "image_name": image_name,
        "multiplier": 2,
        "resolution": 2048,
    }
    doc = apply_edits(_read_json(path), edits, values, row.get("prefix_node") or "", prefix)
    if model == "wan-5b" and image_name:
        add_start_image(doc, image_name)
    return doc


def run_comfy(binary: str, workflow_path: str, eta: int, timeout: int, label: str, deadline: float, cancel: threading.Event) -> dict:
    """Run comfy-job. Kill it if the overall deadline passes or the job is canceled."""
    cmd = [binary, workflow_path, "--eta", str(max(1, min(600, int(eta)))), "--timeout", str(max(1, int(timeout))), "--label", label]
    proc = subprocess.Popen(cmd, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True, start_new_session=True)
    out: list[str] = []
    err: list[str] = []

    def drain(pipe, sink: list[str]) -> None:
        try:
            sink.append(pipe.read() or "")
        except Exception:
            sink.append("")

    threads = [
        threading.Thread(target=drain, args=(proc.stdout, out), daemon=True),
        threading.Thread(target=drain, args=(proc.stderr, err), daemon=True),
    ]
    for thread in threads:
        thread.start()
    killed = False
    while proc.poll() is None:
        if cancel.is_set() or time.time() >= deadline:
            killed = True
            try:
                os.killpg(proc.pid, signal.SIGTERM)
            except OSError:
                proc.terminate()
            break
        time.sleep(0.05)
    if killed:
        try:
            proc.wait(timeout=5)
        except subprocess.TimeoutExpired:
            try:
                os.killpg(proc.pid, signal.SIGKILL)
            except OSError:
                proc.kill()
            proc.wait(timeout=5)
    for thread in threads:
        thread.join(timeout=2)
    if killed and cancel.is_set():
        return {"ok": False, "error": "Canceled", "canceled": True}
    if killed:
        _log("comfy-job exceeded the GPU deadline for %s" % label)
        return {"ok": False, "error": FAILED_BUSY}
    return parse_comfy_stdout(out[0] if out else "", err[0] if err else "")


def _status(spool: str, job_id: str, status: str, extra: dict | None = None) -> None:
    body = {"id": job_id, "status": status, "updated": time.time()}
    if extra:
        body.update(extra)
    _atomic_write(os.path.join(spool, "running", job_id + ".status.json"), json.dumps(body))


def _copy_input(src: str, dest_dir: str, name: str) -> str:
    os.makedirs(dest_dir, exist_ok=True)
    dest = os.path.join(dest_dir, name)
    with open(src, "rb") as handle:
        data = handle.read()
    with open(dest, "wb") as handle:
        handle.write(data)
    os.chmod(dest, 0o644)
    return name


def _result_file(output_root: str, rel: str, spool_done: str, job_id: str) -> dict:
    path = safe_output_path(output_root, rel)
    if not os.path.isfile(path):
        raise RunnerError("The studio output is missing.")
    sha = file_sha256(path)
    size = os.path.getsize(path)
    ext = os.path.splitext(path)[1].lower() or ".bin"
    copy_path = os.path.join(spool_done, job_id + ext)
    with open(path, "rb") as src, open(copy_path, "wb") as dst:
        while True:
            chunk = src.read(1024 * 1024)
            if not chunk:
                break
            dst.write(chunk)
    os.chmod(copy_path, 0o640)
    return {"output": rel, "sha256": sha, "size": size, "file": os.path.basename(copy_path)}


def execute_spec(spec: dict, workflows: str, binary: str, spool: str, output_root: str, input_root: str, cancel: threading.Event) -> dict:
    job_id = str(spec.get("id") or "")
    if not job_id or "/" in job_id or job_id.startswith("."):
        raise RunnerError("The job id is not valid.")
    eta = estimate_eta(spec)
    timeout = max(120, eta * 2)
    deadline = time.time() + overall_deadline(eta, timeout)
    _status(spool, job_id, "waiting", {"eta_seconds": eta, "elapsed_seconds": 0})
    image_name = ""
    image_file = str(spec.get("image_file") or "")
    if image_file:
        image_name = _copy_input(image_file, input_root, "%s-start%s" % (job_id, os.path.splitext(image_file)[1].lower() or ".png"))
    prefix = "crok/%s" % job_id
    work = build_workflow(spec, workflows, prefix, image_name)
    fd, workflow_path = tempfile.mkstemp(prefix="crok-%s-" % job_id, suffix=".json")
    os.close(fd)
    try:
        with open(workflow_path, "w", encoding="utf-8") as handle:
            json.dump(work, handle)
        os.chmod(workflow_path, 0o600)
        started = time.time()
        _status(spool, job_id, "rendering", {"eta_seconds": eta, "elapsed_seconds": 0})
        parsed = run_comfy(binary, workflow_path, eta, timeout, job_id, deadline, cancel)
    finally:
        try:
            os.remove(workflow_path)
        except OSError:
            pass
    if not parsed.get("ok"):
        error = str(parsed.get("error") or FAILED_REJECTED)
        if error not in (FAILED_REJECTED, FAILED_BUSY, "Canceled"):
            error = "Failed: %s" % error
        return {"id": job_id, "ok": False, "status": "canceled" if parsed.get("canceled") else "failed", "error": error}
    rel = last_output(parsed.get("outputs"))
    # Add-ons use the same comfy-job binary. Each one gets the previous file as its input.
    current = rel
    if spec.get("smooth"):
        current = _chain(spec, "rife", current, workflows, binary, spool, output_root, input_root, job_id, deadline, cancel, eta)
    if spec.get("upscale"):
        if spec.get("kind") != "image" and not str(current).lower().endswith((".png", ".jpg", ".jpeg", ".webp")):
            raise RunnerError("Upscale is for a still image.")
        current = _chain(spec, "seedvr2", current, workflows, binary, spool, output_root, input_root, job_id, deadline, cancel, eta)
    info = _result_file(output_root, current, os.path.join(spool, "done"), job_id)
    elapsed = int(time.time() - started)
    return {
        "id": job_id,
        "ok": True,
        "status": "done",
        "error": "",
        "eta_seconds": eta,
        "elapsed_seconds": elapsed,
        **info,
    }


def _chain(spec, model, rel, workflows, binary, spool, output_root, input_root, job_id, deadline, cancel, eta) -> str:
    src = safe_output_path(output_root, rel)
    name = _copy_input(src, input_root, "%s-%s%s" % (job_id, model, os.path.splitext(src)[1].lower()))
    child = {
        "id": job_id + "-" + model,
        "model": model,
        "prompt": "",
        "negative": "",
        "seed": int(spec.get("seed") or 1),
        "width": int(spec.get("width") or 1024),
        "height": int(spec.get("height") or 1024),
        "seconds": 0,
        "kind": MODELS[model]["kind"],
    }
    frames, fps = frames_for(str(spec.get("model") or "wan-5b"), int(spec.get("seconds") or 3))
    # RIFE wants the output fps, which is the source fps times the multiplier.
    child_fps = fps * 2 if model == "rife" else fps
    prefix = "crok/%s-%s" % (job_id, model)
    doc = build_workflow({**child, "seconds": int(spec.get("seconds") or 3)}, workflows, prefix, name)
    # build_workflow for rife uses frames_for on model rife (fps 16). Override fps to the source rate times 2.
    prompt = _prompt(doc)
    if model == "rife" and isinstance(prompt.get("4"), dict):
        prompt["4"].setdefault("inputs", {})["fps"] = child_fps
    fd, workflow_path = tempfile.mkstemp(prefix="crok-%s-" % child["id"], suffix=".json")
    os.close(fd)
    try:
        with open(workflow_path, "w", encoding="utf-8") as handle:
            json.dump(doc, handle)
        parsed = run_comfy(binary, workflow_path, MODELS[model]["eta"], max(120, eta), child["id"], deadline, cancel)
    finally:
        try:
            os.remove(workflow_path)
        except OSError:
            pass
    if not parsed.get("ok"):
        error = str(parsed.get("error") or FAILED_REJECTED)
        raise RunnerError(error if error.startswith("Failed") else "Failed: %s" % error)
    return last_output(parsed.get("outputs"))


def claim_queue(spool: str) -> str | None:
    queue = os.path.join(spool, "queue")
    running = os.path.join(spool, "running")
    os.makedirs(queue, exist_ok=True)
    os.makedirs(running, exist_ok=True)
    os.makedirs(os.path.join(spool, "done"), exist_ok=True)
    names = sorted(name for name in os.listdir(queue) if name.endswith(".json"))
    for name in names:
        src = os.path.join(queue, name)
        dest = os.path.join(running, name)
        try:
            os.replace(src, dest)
        except OSError:
            continue
        return dest
    return None


def canceled_marker(spool: str, job_id: str) -> bool:
    return os.path.isfile(os.path.join(spool, "running", job_id + ".cancel")) or os.path.isfile(
        os.path.join(spool, "queue", job_id + ".cancel")
    )


def finish_job(spool: str, spec_path: str, result: dict) -> None:
    job_id = result.get("id") or os.path.splitext(os.path.basename(spec_path))[0]
    _atomic_write(os.path.join(spool, "done", job_id + ".json"), json.dumps(result))
    try:
        os.remove(spec_path)
    except OSError:
        pass
    for suffix in (".status.json", ".cancel"):
        try:
            os.remove(os.path.join(spool, "running", job_id + suffix))
        except OSError:
            pass


def apply_cleanup(spool: str, output_root: str) -> None:
    done = os.path.join(spool, "done")
    if not os.path.isdir(done):
        return
    for name in os.listdir(done):
        if not name.endswith(".cleanup"):
            continue
        path = os.path.join(done, name)
        try:
            data = _read_json(path)
            rel = last_output([data.get("output")])
            target = safe_output_path(output_root, rel)
            if os.path.isfile(target):
                os.remove(target)
            copy_name = str(data.get("file") or "")
            if copy_name and "/" not in copy_name and not copy_name.startswith("."):
                try:
                    os.remove(os.path.join(done, copy_name))
                except OSError:
                    pass
        except Exception as exc:
            _log("cleanup skipped: %s" % exc)
        try:
            os.remove(path)
        except OSError:
            pass


def serve_once(spool: str, workflows: str, binary: str, output_root: str, input_root: str) -> bool:
    apply_cleanup(spool, output_root)
    spec_path = claim_queue(spool)
    if not spec_path:
        return False
    job_id = os.path.splitext(os.path.basename(spec_path))[0]
    cancel = threading.Event()
    if canceled_marker(spool, job_id):
        finish_job(spool, spec_path, {"id": job_id, "ok": False, "status": "canceled", "error": "Canceled"})
        return True
    try:
        spec = _read_json(spec_path)
        spec["id"] = job_id
        image = os.path.join(os.path.dirname(spec_path), job_id + ".img")
        queue_image = os.path.join(spool, "queue", job_id + ".img")
        if os.path.isfile(image):
            spec["image_file"] = image
        elif os.path.isfile(queue_image):
            spec["image_file"] = queue_image
        result = execute_spec(spec, workflows, binary, spool, output_root, input_root, cancel)
    except RunnerError as exc:
        message = exc.message if exc.message.startswith("Failed") or exc.message == "Canceled" else "Failed: %s" % exc.message
        result = {"id": job_id, "ok": False, "status": "failed", "error": message}
    except Exception as exc:
        _log("studio job failed: %s" % exc)
        result = {"id": job_id, "ok": False, "status": "failed", "error": FAILED_REJECTED}
    finish_job(spool, spec_path, result)
    return True


def main() -> int:
    parser = argparse.ArgumentParser(description="CROK ComfyUI job runner")
    parser.add_argument("--spool", default=os.environ.get("CROK_COMFY_SPOOL", "/var/spool/crok-comfy"))
    parser.add_argument("--workflows", default=os.environ.get("CROK_COMFY_WORKFLOWS", "/etc/crok-comfy/workflows"))
    parser.add_argument("--comfy-job", default=os.environ.get("CROK_COMFY_JOB", "/usr/local/bin/comfy-job"))
    parser.add_argument("--output-root", default=OUTPUT_ROOT)
    parser.add_argument("--input-root", default=INPUT_ROOT)
    parser.add_argument("--once", action="store_true")
    parser.add_argument("--self-test", action="store_true")
    args = parser.parse_args()
    if args.self_test:
        return _self_test()
    if args.once:
        serve_once(args.spool, args.workflows, args.comfy_job, args.output_root, args.input_root)
        return 0
    while True:
        did = serve_once(args.spool, args.workflows, args.comfy_job, args.output_root, args.input_root)
        if not did:
            time.sleep(0.5)


def _self_test() -> int:
    assert frames_for("wan-5b", 3) == (73, 24), frames_for("wan-5b", 3)
    assert frames_for("wan-5b", 5) == (121, 24)
    assert frames_for("wan-14b", 3) == (49, 16)
    assert frames_for("wan-14b", 5) == (81, 16)
    assert estimate_eta({"model": "ming", "width": 1024, "height": 1024}) == 20
    assert estimate_eta({"model": "z-image", "width": 1024, "height": 1024, "upscale": True}) == 36
    assert estimate_eta({"model": "wan-14b", "seconds": 3, "width": 832, "height": 480}) == 206
    assert last_output(["input.mp4", "crok/job/result.mp4"]) == "crok/job/result.mp4"
    try:
        safe_output_path("/out", "../etc/passwd")
        raise SystemExit("path traversal was accepted")
    except RunnerError:
        pass
    rejected = parse_comfy_stdout("", "Traceback (most recent call last):\nHTTPError 400\njournal-only-detail")
    assert rejected["error"] == FAILED_REJECTED
    assert "journal-only-detail" not in rejected["error"]
    assert "Traceback" not in json.dumps(rejected)
    ok = parse_comfy_stdout('{"ok":true,"outputs":["a.png","b.png"]}\n', "")
    assert last_output(ok["outputs"]) == "b.png"

    with tempfile.TemporaryDirectory() as root:
        workflows = os.path.join(root, "workflows")
        spool = os.path.join(root, "spool")
        output = os.path.join(root, "output")
        incoming = os.path.join(root, "input")
        os.makedirs(workflows)
        os.makedirs(os.path.join(output, "crok", "job1"))
        template = {
            "4": {"class_type": "CLIPTextEncode", "inputs": {"text": ""}},
            "8": {"class_type": "KSampler", "inputs": {"seed": 0}},
            "7": {"class_type": "EmptyLatent", "inputs": {"width": 0, "height": 0}},
            "10": {"class_type": "SaveImage", "inputs": {"filename_prefix": "old"}},
        }
        with open(os.path.join(workflows, "zimage.json"), "w", encoding="utf-8") as handle:
            json.dump(template, handle)
        built = build_workflow(
            {"model": "z-image", "prompt": "a pump", "negative": "", "seed": 7, "width": 1024, "height": 1024, "seconds": 0},
            workflows,
            "crok/job1",
            "",
        )
        prompt = _prompt(built)
        assert prompt["4"]["inputs"]["text"] == "a pump"
        assert prompt["8"]["inputs"]["seed"] == 7
        assert prompt["7"]["inputs"]["width"] == 1024
        assert prompt["10"]["inputs"]["filename_prefix"] == "crok/job1"

        fake = os.path.join(root, "fake-comfy.py")
        with open(fake, "w", encoding="utf-8") as handle:
            handle.write(
                "import json,sys,pathlib\n"
                "label='job1'\n"
                "for i,a in enumerate(sys.argv):\n"
                "    if a=='--label': label=sys.argv[i+1]\n"
                "out=pathlib.Path(sys.argv[1]).read_text()\n"
                "if 'REJECT' in out:\n"
                "    sys.stderr.write('Traceback HTTPError 400 journal-only-detail\\n')\n"
                "    raise SystemExit(1)\n"
                "if 'SLEEP' in out:\n"
                "    import time; time.sleep(30)\n"
                "dest=pathlib.Path(%r)/('crok/'+label)\n"
                "dest.mkdir(parents=True, exist_ok=True)\n"
                "name='crok/'+label+'/out.png'\n"
                "(pathlib.Path(%r)/name).write_bytes(b'\\x89PNG\\r\\n')\n"
                "print(json.dumps({'ok':True,'outputs':['notes.txt', name]}))\n" % (output, output)
            )
        os.chmod(fake, 0o755)
        binary = sys.executable
        # The fake script is the comfy-job stand-in. Pass it as argv0 via a wrapper shell? run_comfy uses [binary, workflow, ...].
        wrapper = os.path.join(root, "comfy-job")
        with open(wrapper, "w", encoding="utf-8") as handle:
            handle.write("#!/bin/sh\nexec %s %s \"$@\"\n" % (binary, fake))
        os.chmod(wrapper, 0o755)

        os.makedirs(os.path.join(spool, "queue"))
        spec = {"model": "z-image", "kind": "image", "prompt": "a pump", "seed": 3, "width": 1024, "height": 1024, "seconds": 0}
        with open(os.path.join(spool, "queue", "job1.json"), "w", encoding="utf-8") as handle:
            json.dump(spec, handle)
        assert serve_once(spool, workflows, wrapper, output, incoming)
        result = _read_json(os.path.join(spool, "done", "job1.json"))
        assert result["status"] == "done", result
        assert result["output"].endswith("out.png"), result
        assert result["sha256"] and result["size"] > 0
        # The first outputs entry is not the file we kept.
        assert "notes.txt" not in result["output"]

        # Rejected workflow: stderr is logged, not returned.
        with open(os.path.join(workflows, "zimage.json"), "w", encoding="utf-8") as handle:
            json.dump({"4": {"inputs": {"text": "REJECT"}}, "8": {"inputs": {}}, "7": {"inputs": {}}, "10": {"inputs": {}}}, handle)
        with open(os.path.join(spool, "queue", "job2.json"), "w", encoding="utf-8") as handle:
            json.dump({"model": "z-image", "kind": "image", "prompt": "REJECT", "seed": 1, "width": 1024, "height": 1024}, handle)
        err_buf = []
        real_log = _log

        def capture(line: str) -> None:
            err_buf.append(line)
            real_log(line)

        globals()["_log"] = capture
        try:
            assert serve_once(spool, workflows, wrapper, output, incoming)
        finally:
            globals()["_log"] = real_log
        rejected_job = _read_json(os.path.join(spool, "done", "job2.json"))
        assert rejected_job["error"] == FAILED_REJECTED, rejected_job
        assert "journal-only-detail" not in rejected_job["error"]
        assert any("journal-only-detail" in line for line in err_buf)

        # Deadline kills a sleeping comfy-job. The job's own timeout does not cover this.
        real_deadline = overall_deadline
        globals()["overall_deadline"] = lambda eta, timeout: 1
        try:
            with open(os.path.join(workflows, "zimage.json"), "w", encoding="utf-8") as handle:
                json.dump({"4": {"inputs": {"text": "SLEEP"}}, "8": {"inputs": {}}, "7": {"inputs": {}}, "10": {"inputs": {}}}, handle)
            with open(os.path.join(spool, "queue", "job3.json"), "w", encoding="utf-8") as handle:
                json.dump({"model": "z-image", "kind": "image", "prompt": "SLEEP", "seed": 1, "width": 64, "height": 64}, handle)
            assert serve_once(spool, workflows, wrapper, output, incoming)
        finally:
            globals()["overall_deadline"] = real_deadline
        busy = _read_json(os.path.join(spool, "done", "job3.json"))
        assert busy["error"] == FAILED_BUSY, busy

        # Cleanup removes the recorded output and refuses a path outside the root.
        kept = os.path.join(output, "crok", "job1", "out.png")
        assert os.path.isfile(kept)
        _atomic_write(
            os.path.join(spool, "done", "job1.cleanup"),
            json.dumps({"output": "crok/job1/out.png", "file": result["file"]}),
        )
        apply_cleanup(spool, output)
        assert not os.path.isfile(kept)
        _atomic_write(os.path.join(spool, "done", "evil.cleanup"), json.dumps({"output": "../outside"}))
        outside = os.path.join(root, "outside")
        with open(outside, "w", encoding="utf-8") as handle:
            handle.write("keep")
        apply_cleanup(spool, output)
        assert os.path.isfile(outside)

    print("comfy-runner self-test ok")
    return 0


if __name__ == "__main__":
    try:
        raise SystemExit(main())
    except RunnerError as exc:
        _log(exc.message)
        raise SystemExit(1)
