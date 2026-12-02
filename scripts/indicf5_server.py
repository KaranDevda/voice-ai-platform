"""
Hindi voice cloning server: IndicF5 (AI4Bharat, MIT) speaks Hindi in the voice of a short reference recording.
Run (any Python with torch + IndicF5 installed, on a GPU):  python indicf5_server.py --port 8084 --secret TOKEN

  POST /{secret}/tts   JSON {"text": "...Devanagari...", "ref_wav": "<base64 wav of the person>", "ref_text": "<what the recording says>"}  ->  audio/wav (24 kHz)
  GET  /health
The model is downloaded from Hugging Face (ai4bharat/IndicF5 is gated: accept its terms once on huggingface.co and set HF_TOKEN).
"""
import argparse, asyncio, base64, hashlib, io, os, re, threading, time
import numpy as np
import soundfile as sf
import torch
from aiohttp import web
from transformers import AutoModel

device = "cuda" if torch.cuda.is_available() else "cpu"
print("loading IndicF5...", flush=True)
model = AutoModel.from_pretrained("ai4bharat/IndicF5", trust_remote_code=True).to(device)
lock = threading.Lock()
SR = 24000
refs: dict = {}


def ref_path(b64: str) -> str:
    key = hashlib.sha1(b64.encode()).hexdigest()[:16]
    p = f"/tmp/ref_{key}.wav"
    if not os.path.exists(p):
        open(p, "wb").write(base64.b64decode(b64))
    return p


def pieces(text: str):
    """Short sentences are spoken more steadily than one long paragraph."""
    parts = [p.strip() for p in re.split(r"(?<=[।.!?])\s+", text.strip()) if p.strip()]
    out, cur = [], ""
    for p in parts:
        if len(cur) + len(p) < 140: cur = f"{cur} {p}".strip()
        else:
            if cur: out.append(cur)
            cur = p
    if cur: out.append(cur)
    return out or [text]


def speak(text: str, ref_wav: str, ref_text: str) -> bytes:
    path, chunks, gap = ref_path(ref_wav), [], np.zeros(int(SR * 0.22), dtype=np.float32)
    with lock, torch.no_grad():
        for p in pieces(text):
            a = model(p, ref_audio_path=path, ref_text=ref_text)
            a = np.asarray(a)
            if a.dtype == np.int16: a = a.astype(np.float32) / 32768.0
            chunks += [a.astype(np.float32).reshape(-1), gap]
    buf = io.BytesIO(); sf.write(buf, np.concatenate(chunks[:-1]), SR, format="WAV", subtype="PCM_16")
    return buf.getvalue()


def make_app(secret: str):
    app = web.Application(client_max_size=20 * 1024 * 1024)

    async def health(_): return web.json_response({"ok": True, "model": "IndicF5", "gpu": torch.cuda.get_device_name(0) if torch.cuda.is_available() else None})

    async def tts(req):
        if req.match_info["secret"] != secret: return web.Response(status=401, text="bad token")
        j = await req.json()
        text, ref_wav, ref_text = (j.get("text") or "").strip(), j.get("ref_wav"), (j.get("ref_text") or "").strip()
        if not text or not ref_wav or not ref_text: return web.json_response({"error": "text, ref_wav and ref_text are required"}, status=400)
        t = time.time()
        try:
            wav = await asyncio.get_running_loop().run_in_executor(None, speak, text[:3000], ref_wav, ref_text)
        except Exception as e:
            return web.json_response({"error": str(e)[:300]}, status=500)
        print(f"tts {len(text)} chars in {time.time() - t:.1f}s", flush=True)
        return web.Response(body=wav, content_type="audio/wav")

    app.router.add_get("/health", health)
    app.router.add_post("/{secret}/tts", tts)
    return app


if __name__ == "__main__":
    ap = argparse.ArgumentParser(); ap.add_argument("--port", type=int, default=8084); ap.add_argument("--secret", default="dev")
    a = ap.parse_args()
    print("serving", flush=True)
    web.run_app(make_app(a.secret), host="127.0.0.1", port=a.port, print=None)
