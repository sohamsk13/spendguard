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
MODEL = os.getenv("LLM_MODEL", "openai/gpt-oss-120b")
FALLBACKS = [m for m in os.getenv("LLM_FALLBACK_MODELS", "openai/gpt-oss-20b,llama-3.1-8b-instant").split(",") if m]
STATS = {"ok": 0, "fail": 0, "last_error": None}


def enabled() -> bool:
    return bool(KEY)


def _call(model, system, user, timeout):
    r = httpx.post(
        f"{BASE}/chat/completions",
        headers={"Authorization": f"Bearer {KEY}"},
        json={"model": model, "temperature": 0, "response_format": {"type": "json_object"},
              "messages": [{"role": "system", "content": system}, {"role": "user", "content": user}]},
        timeout=timeout,
    )
    r.raise_for_status()
    txt = r.json()["choices"][0]["message"]["content"]
    m = re.search(r"\{.*\}", txt, re.S)
    return json.loads(m.group(0)) if m else None


def chat_json(system: str, user: str, timeout: float = 25.0):
    """Ask for a JSON object, trying the main model then fallbacks. Returns dict or None."""
    if not KEY:
        return None
    for model in [MODEL] + FALLBACKS:
        try:
            out = _call(model, system, user, timeout)
            STATS["ok"] += 1
            STATS["last_model"] = model
            return out
        except Exception as e:
            STATS["fail"] += 1
            body = getattr(getattr(e, "response", None), "text", "")[:200]
            STATS["last_error"] = f"{model}: {type(e).__name__} {str(e)[:100]} {body}"
            print("LLM call failed:", STATS["last_error"], flush=True)
    return None
