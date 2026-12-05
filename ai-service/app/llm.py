"""Optional LLM layer (any OpenAI-compatible endpoint, e.g. Groq or Gemini's OpenAI endpoint).

Every feature has a deterministic fallback, so the platform works without a key.
When LLM_API_KEY is set, the LLM refines extraction, compiles plain-English policy
and drafts SQL for finance questions. All LLM output is validated before use.
"""
import json
import os
import re
import httpx

BASE = os.getenv("LLM_BASE_URL", "https://api.groq.com/openai/v1")
KEY = os.getenv("LLM_API_KEY") or os.getenv("GROQ_API_KEY")
MODEL = os.getenv("LLM_MODEL", "llama-3.3-70b-versatile")
STATS = {"ok": 0, "fail": 0, "last_error": None}


def enabled() -> bool:
    return bool(KEY)


def chat_json(system: str, user: str, timeout: float = 25.0):
    """Ask for a JSON object. Returns dict or None on any failure."""
    if not KEY:
        return None
    try:
        r = httpx.post(
            f"{BASE}/chat/completions",
            headers={"Authorization": f"Bearer {KEY}"},
            json={
                "model": MODEL,
                "temperature": 0,
                "response_format": {"type": "json_object"},
                "messages": [{"role": "system", "content": system}, {"role": "user", "content": user}],
            },
            timeout=timeout,
        )
        r.raise_for_status()
        txt = r.json()["choices"][0]["message"]["content"]
        m = re.search(r"\{.*\}", txt, re.S)
        STATS["ok"] += 1
        return json.loads(m.group(0)) if m else None
    except Exception as e:
        STATS["fail"] += 1
        body = getattr(getattr(e, "response", None), "text", "")[:200]
        STATS["last_error"] = f"{type(e).__name__}: {str(e)[:120]} {body}"
        print("LLM call failed:", STATS["last_error"], flush=True)
        return None
