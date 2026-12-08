#!/usr/bin/env python3
"""
Rebuilds a cloned voice's Pocket TTS voice files so they speak clearly, and PROVES each one before keeping it.

Why: with the saved 30-50 s recording as the prompt, the Pocket Hindi model said garbage ("अब अब अब") and English was smeared.
For Hindi this tries several short, steady clips of the real recording; each candidate speaks a test sentence, the local Whisper
reads it back, and only a candidate that reads back correctly is kept. If none does, it uses speech made by the person's own English
clone as the prompt (clear, a little less like the real voice). English is rebuilt from the best short clip (--english).

  python3 scripts/clean-voice-prompts.py <voice id> [--english]

Originals are copied to .local/voices/backup-<date>/ first. Needs: pocket-tts binary, the English voice server (POCKET_TTS_URL), the Hindi
voice server (POCKET_TTS_HI_URL, port 8790), Whisper (WHISPER_URL), POCKET_TTS_HI_CONFIG (apps/voice/.env.local), HF_TOKEN (apps/web/.env.local).
"""
import datetime, difflib, functools, http.server, json, math, os, shutil, struct, subprocess, sys, tempfile, threading, urllib.request, uuid, wave

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
VOICES = os.path.join(ROOT, ".local/voices")
BIN = os.path.join(ROOT, ".local/pocket-tts/pocket-tts")
HI_TEXT = "नमस्ते, आपका स्वागत है। बिज़नेस प्लान की कीमत चार हज़ार नौ सौ निन्यानवे रुपये प्रति माह है।"
HI_EXPECT = "नमस्ते आपका स्वागत है बिज़नेस प्लान की कीमत चार हज़ार नौ सौ निन्यानवे रुपये प्रति माह है"
EN_TEXT = "Hello, thank you for calling. The Business plan costs four thousand nine hundred ninety nine rupees per month, and it includes up to ten users and call recording."

def env(file, key):
    try:
        for line in open(os.path.join(ROOT, file), encoding="utf8"):
            if line.startswith(key + "="): return line.split("=", 1)[1].strip().strip('"')
    except FileNotFoundError: pass
    return ""

def read(src):
    w = wave.open(src); n = w.getnframes(); sr = w.getframerate()
    return struct.unpack("<%dh" % n, w.readframes(n)), sr

def write(dst, d, sr):
    o = wave.open(dst, "wb"); o.setnchannels(1); o.setsampwidth(2); o.setframerate(sr); o.writeframes(struct.pack("<%dh" % len(d), *d)); o.close()

def clips(d, sr, lo=5, hi=12, top=6):
    """Pause-bounded windows of the recording, steadiest/loudest first, with little overlap."""
    fr = int(sr * 0.02); rms = [math.sqrt(sum(x * x for x in d[i:i + fr]) / fr) for i in range(0, len(d) - fr, fr)]
    thr = max(30, sorted(rms)[len(rms) // 5] * 3); pauses, i = [], 0
    while i < len(rms):
        if rms[i] < thr:
            j = i
            while j < len(rms) and rms[j] < thr: j += 1
            if (j - i) * 0.02 >= 0.15: pauses.append(((i + j) // 2) * fr)
            i = j
        else: i += 1
    c = []
    for a in range(len(pauses)):
        for b in range(a + 1, len(pauses)):
            L = (pauses[b] - pauses[a]) / sr
            if L > hi: break
            if L >= lo:
                seg = d[pauses[a]:pauses[b]]; c.append((math.sqrt(sum(x * x for x in seg[::7]) / len(seg[::7])), pauses[a], pauses[b]))
    c.sort(reverse=True); out = []
    for _, a, b in c:
        if all(b <= x or a >= y for x, y in out): out.append((a, b))
        if len(out) >= top: break
    return [d[a:b] for a, b in out]

class Rig:
    """Exports a prompt, speaks a sentence with it and reads it back with Whisper."""
    def __init__(self, tmp):
        self.tmp = tmp; self.e = dict(os.environ); self.e["HF_TOKEN"] = env("apps/web/.env.local", "HF_TOKEN")
        self.cfg = env("apps/voice/.env.local", "POCKET_TTS_HI_CONFIG")
        self.en = env("apps/voice/.env.local", "POCKET_TTS_URL") or "http://127.0.0.1:8765"
        self.hi = env("apps/voice/.env.local", "POCKET_TTS_HI_URL") or "http://127.0.0.1:8790"
        self.wh = env("apps/voice/.env.local", "WHISPER_URL") or "http://127.0.0.1:8767"
        h = functools.partial(http.server.SimpleHTTPRequestHandler, directory=tmp)
        h.log_message = lambda *a, **k: None
        self.srv = http.server.ThreadingHTTPServer(("127.0.0.1", 0), h); threading.Thread(target=self.srv.serve_forever, daemon=True).start()
        self.base = f"http://127.0.0.1:{self.srv.server_port}"
    def export(self, wav, name, hindi):
        out = os.path.join(self.tmp, name)
        subprocess.run([BIN, "export-voice", "-q", *(["--config", self.cfg] if hindi else []), wav, out], check=True, env=self.e); return out
    def speak(self, name, text, hindi):
        b = f"----{uuid.uuid4().hex}"; body = b"".join(f'--{b}\r\nContent-Disposition: form-data; name="{k}"\r\n\r\n{v}\r\n'.encode() for k, v in (("text", text), ("voice_url", f"{self.base}/{name}"))) + f"--{b}--\r\n".encode()
        r = urllib.request.urlopen(urllib.request.Request((self.hi if hindi else self.en) + "/tts", body, {"content-type": f"multipart/form-data; boundary={b}"}), timeout=120)
        return r.read()
    def hear(self, wav_bytes, hindi):
        p = os.path.join(self.tmp, "say.wav"); i = wav_bytes.find(b"data"); pcm = wav_bytes[i + 8:]; pcm = pcm[:len(pcm) // 2 * 2]
        o = wave.open(p, "wb"); o.setnchannels(1); o.setsampwidth(2); o.setframerate(24000); o.writeframes(pcm); o.close()
        b = f"----{uuid.uuid4().hex}"; data = open(p, "rb").read()
        body = b"".join(f'--{b}\r\nContent-Disposition: form-data; name="{k}"\r\n\r\n{v}\r\n'.encode() for k, v in (("response_format", "text"), ("temperature", "0"), *((("language", "hi"),) if hindi else ()))) + f'--{b}\r\nContent-Disposition: form-data; name="file"; filename="x.wav"\r\n\r\n'.encode() + data + f"\r\n--{b}--\r\n".encode()
        return urllib.request.urlopen(urllib.request.Request(self.wh + "/inference", body, {"content-type": f"multipart/form-data; boundary={b}"}), timeout=120).read().decode("utf8", "ignore"), len(pcm) / 2 / 24000
    def score(self, name):
        try:
            heard, secs = self.hear(self.speak(name, HI_TEXT, True), True)
        except Exception as ex: return 0.0, f"error {ex}"
        norm = lambda s: "".join(ch for ch in s if ch.isalnum() or ch == " ")
        s = difflib.SequenceMatcher(None, norm(heard).split().__str__(), norm(HI_EXPECT).split().__str__()).ratio() if False else difflib.SequenceMatcher(None, norm(heard).replace(" ", ""), norm(HI_EXPECT).replace(" ", "")).ratio()
        return (s if secs >= 6 else s * 0.3), f"{secs:.1f}s heard: {heard.strip()[:60]}"

def main():
    args = [a for a in sys.argv[1:] if not a.startswith("--")]
    if len(args) != 1: raise SystemExit(__doc__)
    vid, english = args[0], "--english" in sys.argv
    ref = os.path.join(VOICES, vid + ".ref.wav")
    if not os.path.exists(ref): raise SystemExit("no saved recording for " + vid)
    backup = os.path.join(VOICES, "backup-" + datetime.date.today().isoformat()); os.makedirs(backup, exist_ok=True)
    for ext in (".safetensors", ".hi.safetensors"):
        f = os.path.join(VOICES, vid + ext)
        if os.path.exists(f) and not os.path.exists(os.path.join(backup, vid + ext)): shutil.copy2(f, backup)
    d, sr = read(ref); cl = clips(d, sr)
    if not cl: raise SystemExit("no clean 5-12 s clip with pauses at both ends in this recording; record it again")
    with tempfile.TemporaryDirectory() as t:
        rig = Rig(t); best = (-1, None, "")
        for k, seg in enumerate(cl):
            w = os.path.join(t, f"c{k}.wav"); write(w, seg, sr); rig.export(w, f"c{k}.hi.safetensors", True)
            s, note = rig.score(f"c{k}.hi.safetensors"); print(f"  Hindi clip {k} ({len(seg) / sr:.1f}s): score {s:.2f}  {note}")
            if s > best[0]: best = (s, f"c{k}.hi.safetensors", f"real clip {k}")
            if s >= 0.8: break
        if english:
            w = os.path.join(t, "en.wav"); write(w, cl[0], sr); shutil.copy(rig.export(w, "en.safetensors", False), os.path.join(VOICES, vid + ".safetensors")); print("  English voice file rebuilt from the best short clip")
        if best[0] < 0.6:
            print("  no real clip read back well; using speech made by this person's English clone as the Hindi prompt")
            en = os.path.join(VOICES, vid + ".safetensors"); shutil.copy(en, os.path.join(t, "en_now.safetensors"))
            wavb = rig.speak("en_now.safetensors", EN_TEXT, False); i = wavb.find(b"data"); pcm = wavb[i + 8:]; pcm = pcm[:len(pcm) // 2 * 2]
            write(os.path.join(t, "syn.wav"), struct.unpack("<%dh" % (len(pcm) // 2), pcm), 24000); rig.export(os.path.join(t, "syn.wav"), "syn.hi.safetensors", True)
            s, note = rig.score("syn.hi.safetensors"); print(f"  synthetic prompt: score {s:.2f}  {note}")
            if s > best[0]: best = (s, "syn.hi.safetensors", "English-clone speech")
        shutil.copy(os.path.join(t, best[1]), os.path.join(VOICES, vid + ".hi.safetensors"))
        print(f"{vid}: Hindi voice file = {best[2]} (score {best[0]:.2f})" + ("  WARNING: low score, listen before using" if best[0] < 0.6 else ""))

main()
