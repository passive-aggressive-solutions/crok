"""User-Agent and Cloudflare Access for programs that call CROK.

Cloudflare in front of https://crok.us.com answers 403 error 1010 when the
client is Python's default urllib agent (Python-urllib/x.y). Every sender
sets an explicit agent: CROK-<sender>/<version>.

When CF_ACCESS_CLIENT_ID and CF_ACCESS_CLIENT_SECRET are both set, every
request also sends CF-Access-Client-Id and CF-Access-Client-Secret. When
either is unset, no Access headers are added.

A redirect (any 3xx), a final URL on *.cloudflareaccess.com, or a Cloudflare
Access 403 (HTML or any non-JSON body, or a Cloudflare Access header) is an
auth failure. The redirect is not followed and the HTML is not returned.

The two values are never printed, logged, or placed on a command line.
safe_error and preview replace them in text that is shown.

Install this file in the same directory as the sender
(/usr/local/bin/crok_http.py next to /usr/local/bin/crok-gpu-bid.py, and the
same if the sender lives in /usr/local/sbin).
"""
from __future__ import annotations

import errno
import json
import os
import sys
import urllib.error
import urllib.parse
import urllib.request

UA_VERSION = "1"
ACCESS_FAIL = "Cloudflare Access refused this request."
_ACCESS_ID = "CF_ACCESS_CLIENT_ID"
_ACCESS_SECRET = "CF_ACCESS_CLIENT_SECRET"


class AccessAuthError(Exception):
    """Cloudflare Access did not accept the request. The message is fixed."""


def user_agent(sender: str, version: str = UA_VERSION) -> str:
    name = "".join(ch if ch.isalnum() or ch in "-_" else "-" for ch in (sender or "").strip()) or "sender"
    ver = (version or UA_VERSION).strip() or UA_VERSION
    return "CROK-%s/%s" % (name, ver)


def _env(env):
    return os.environ if env is None else env


def access_headers(env=None) -> dict:
    """Service-token headers when both halves are set. Otherwise {}."""
    if env is None:
        cid = (os.environ.get("CF_ACCESS_CLIENT_ID") or "").strip()
        secret = (os.environ.get("CF_ACCESS_CLIENT_SECRET") or "").strip()
    else:
        cid = (env.get("CF_ACCESS_CLIENT_ID") or "").strip()
        secret = (env.get("CF_ACCESS_CLIENT_SECRET") or "").strip()
    if not cid or not secret:
        return {}
    return {"CF-Access-Client-Id": cid, "CF-Access-Client-Secret": secret}


def redact(text, env=None) -> str:
    """Replace the Access values in text that may be printed."""
    src = _env(env)
    out = text if isinstance(text, str) else str(text)
    vals = []
    for key in (_ACCESS_SECRET, _ACCESS_ID):
        val = (src.get(key) or "").strip()
        if len(val) >= 4:
            vals.append(val)
    for val in sorted(vals, key=len, reverse=True):
        out = out.replace(val, "[redacted]")
    return out


def safe_error(exc: BaseException) -> str:
    text = str(exc) or exc.__class__.__name__
    return redact(text)[:300]


def preview(body, limit: int = 200) -> str:
    if body is None:
        return ""
    if isinstance(body, bytes):
        text = body[:limit].decode("utf-8", "replace")
    else:
        text = str(body)[:limit]
    return redact(text)


def apply_user_agent(headers: dict | None, sender: str, version: str = UA_VERSION) -> dict:
    out = dict(headers or {})
    if not any(str(k).lower() == "user-agent" for k in out):
        out["User-Agent"] = user_agent(sender, version)
    return out


def _has_header_name(headers: dict, name: str) -> bool:
    want = name.lower()
    return any(str(key).lower() == want for key in headers)


def request(url, data=None, method=None, headers=None, sender="sender", version=UA_VERSION):
    """urllib request with a CROK User-Agent and, when set, Access headers."""
    base = apply_user_agent(headers, sender, version)
    merged = dict(base)
    for key, value in access_headers().items():
        if not _has_header_name(merged, key):
            merged[key] = value
    return urllib.request.Request(
        url,
        data=data,
        method=method,
        headers=merged,
    )


def access_host(url: str) -> bool:
    if not url:
        return False
    try:
        host = (urllib.parse.urlparse(url).hostname or "").lower().rstrip(".")
    except Exception:
        return False
    return host == "cloudflareaccess.com" or host.endswith(".cloudflareaccess.com")


def _header_get(headers, name: str) -> str:
    if headers is None:
        return ""
    try:
        if hasattr(headers, "get"):
            found = headers.get(name)
            if found:
                return str(found)
        for key, value in headers.items():
            if str(key).lower() == name.lower():
                return str(value)
    except Exception:
        return ""
    return ""


def _location(headers) -> str:
    return _header_get(headers, "Location") or _header_get(headers, "URI")


def _has_access_headers(headers) -> bool:
    if headers is None:
        return False
    try:
        pairs = list(headers.items())
    except Exception:
        return False
    for key, value in pairs:
        name = str(key).lower()
        val = str(value).lower()
        if name.startswith("cf-access-"):
            return True
        if name == "www-authenticate" and "cloudflare" in val:
            return True
    return False


def _html_type(headers) -> bool:
    ctype = _header_get(headers, "Content-Type").lower()
    return "text/html" in ctype or "application/xhtml" in ctype


def _json_body(body) -> bool:
    if not isinstance(body, (bytes, bytearray)):
        body = str(body or "").encode("utf-8")
    raw = bytes(body).strip()
    if not raw:
        return False
    try:
        json.loads(raw.decode("utf-8"))
    except Exception:
        return False
    return True


def access_denied(code, headers=None, body=b"", url: str = "") -> bool:
    """True for an Access login redirect or an Access 403. JSON app errors stay false."""
    if access_host(url) or access_host(_location(headers)):
        return True
    try:
        status = int(code)
    except (TypeError, ValueError):
        return False
    if 300 <= status < 400:
        return True
    if status == 403 and (_has_access_headers(headers) or _html_type(headers) or not _json_body(body)):
        return True
    return False


class _NoRedirect(urllib.request.HTTPRedirectHandler):
    """Any redirect is an Access failure. Do not follow it or read it as data."""

    def http_error_302(self, req, fp, code, msg, headers):
        try:
            fp.close()
        except Exception:
            pass
        raise AccessAuthError(ACCESS_FAIL)

    http_error_301 = http_error_303 = http_error_307 = http_error_308 = http_error_302


def exchange(req, timeout=60):
    """Perform one request.

    Returns (status, body) for an app response, including a JSON 4xx/5xx.
    Raises AccessAuthError for a redirect, an Access login URL, or an Access 403.
    Network errors propagate as URLError. The Access values are not included
    in AccessAuthError.
    """
    opener = urllib.request.build_opener(_NoRedirect())
    try:
        with opener.open(req, timeout=timeout) as resp:
            body = resp.read()
            final = resp.geturl()
            code = resp.status
            headers = resp.headers
    except AccessAuthError:
        raise
    except urllib.error.HTTPError as e:
        body = b""
        try:
            body = e.read()
        except Exception:
            body = b""
        final = getattr(e, "url", "") or getattr(req, "full_url", "")
        if access_denied(e.code, e.headers, body, final):
            raise AccessAuthError(ACCESS_FAIL) from None
        return e.code, body
    if access_denied(code, headers, body, final):
        raise AccessAuthError(ACCESS_FAIL)
    return code, body


def _chain(exc: BaseException):
    seen: set[int] = set()
    pending: list[BaseException] = [exc]
    while pending:
        cur = pending.pop()
        if cur is None or id(cur) in seen or not isinstance(cur, BaseException):
            continue
        seen.add(id(cur))
        yield cur
        reason = getattr(cur, "reason", None)
        if isinstance(reason, BaseException):
            pending.append(reason)
        if cur.__cause__ is not None:
            pending.append(cur.__cause__)
        if cur.__context__ is not None and cur.__context__ is not cur.__cause__:
            pending.append(cur.__context__)


def restart_status(code) -> bool:
    """502, 503, and 504 are a desk restart. 4xx, 500, and auth failures are not."""
    try:
        return int(code) in (502, 503, 504)
    except (TypeError, ValueError):
        return False


def restart_kind(exc: BaseException) -> str:
    """'connection refused' or 'connection reset' when the TCP session died.

    Timeouts and other network errors stay failures.
    """
    refused = False
    reset = False
    for cur in _chain(exc):
        err = getattr(cur, "errno", None)
        if isinstance(cur, ConnectionRefusedError) or err == errno.ECONNREFUSED:
            refused = True
        elif isinstance(cur, ConnectionResetError) or err == errno.ECONNRESET:
            reset = True
    if refused:
        return "connection refused"
    if reset:
        return "connection reset"
    return ""


def note_desk_restart(kind: str) -> int:
    """One short line and a successful timer exit. The body is not printed."""
    label = " ".join(str(kind).replace("\n", " ").split())[:48] or "unreachable"
    print("desk restarting, skipped: %s" % label, file=sys.stderr)
    return 0


def prod_restart_skip(extra: bool, code=None, exc: BaseException | None = None):
    """0 when the prod desk is restarting. None means the caller keeps its own error.

    Extra desks are unchanged: this returns None so their existing skip still runs.
    """
    if extra:
        return None
    if exc is not None:
        kind = restart_kind(exc)
        if not kind:
            return None
        return note_desk_restart(kind)
    if restart_status(code):
        return note_desk_restart(str(int(code)))
    return None


def run_desks(desks, claim) -> int:
    """Run the prod desk, then optional extra desks.

    claim(desk, token) returns 0 when the queue is empty or the prod desk is
    restarting, 2 when a job finished, and anything else on failure. The prod
    result is the timer result. An extra desk that fails (auth, network, or a
    non-zero claim) is logged once and skipped, including when the prod queue
    is empty.
    """
    if not desks:
        return 0
    code = claim(desks[0][0], desks[0][1])
    if code != 0:
        return 0 if code == 2 else code
    for desk, token in desks[1:]:
        try:
            extra = claim(desk, token)
        except Exception as e:
            print("extra desk skipped: %s" % safe_error(e), file=sys.stderr)
            continue
        if extra == 2:
            return 0
    return 0
