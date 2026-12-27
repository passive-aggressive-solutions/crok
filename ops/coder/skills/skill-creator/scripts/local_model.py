"""One completion against the local model gateway.

The base URL and bearer come from the environment OpenCode already uses.
Nothing is printed from those values. There is no hosted model and no package install.
"""

import json
import os
import urllib.error
import urllib.request

DEFAULT_MODEL = "qwen3-coder:30b"


def complete(prompt: str, model: str | None = None, timeout: int = 180) -> str:
    base = os.environ.get("OLLAMA_BASE_URL", "").rstrip("/")
    key = os.environ.get("OLLAMA_GATEWAY_TOKEN", "")
    if not base or not key:
        raise RuntimeError("The local model gateway is not configured.")
    chosen = model or os.environ.get("CROK_CODER_MODEL") or DEFAULT_MODEL
    body = json.dumps(
        {
            "model": chosen,
            "messages": [{"role": "user", "content": prompt}],
            "temperature": 0,
        }
    ).encode()
    request = urllib.request.Request(
        f"{base}/chat/completions",
        data=body,
        headers={
            "Authorization": f"Bearer {key}",
            "Content-Type": "application/json",
        },
        method="POST",
    )
    try:
        with urllib.request.urlopen(request, timeout=timeout) as response:
            payload = json.loads(response.read().decode())
    except urllib.error.HTTPError as err:
        raise RuntimeError(f"The local model gateway returned {err.code}.") from None
    except urllib.error.URLError as err:
        raise RuntimeError("The local model gateway did not answer.") from err
    try:
        return payload["choices"][0]["message"]["content"]
    except (KeyError, IndexError, TypeError) as err:
        raise RuntimeError("The local model gateway returned an unexpected body.") from err
