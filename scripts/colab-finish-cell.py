# Finish the current run: public link for the avatar server, then the Hindi voice server.
import os, re, subprocess, time
def start_tunnel(port, tries=12):
    """A public https link to a local port. Cloudflare's free tunnels are sometimes rate-limited (429): retry, then fall back to localhost.run."""
    if not os.path.exists("/content/cloudflared"):
        subprocess.run("wget -q https://github.com/cloudflare/cloudflared/releases/latest/download/cloudflared-linux-amd64 -O /content/cloudflared && chmod +x /content/cloudflared", shell=True, check=True)
    for n in range(tries):
        subprocess.run(["pkill", "-f", f"cloudflared tunnel --protocol http2 --url http://127.0.0.1:{port}"]); time.sleep(1)
        log = f"/content/tunnel_{port}.log"
        subprocess.Popen(["/content/cloudflared", "tunnel", "--protocol", "http2", "--url", f"http://127.0.0.1:{port}"], stdout=open(log, "w"), stderr=subprocess.STDOUT)
        for i in range(20):
            time.sleep(2); txt = open(log).read()
            m = re.search(r"https://[a-z0-9-]+\.trycloudflare\.com", txt)
            if m: return m.group(0)
            if "429" in txt or "failed" in txt.lower(): break
        print(f"Cloudflare is busy (429); trying again in 20 s ({n + 1}/{tries})", flush=True); time.sleep(20)
    print("Cloudflare keeps refusing; switching to localhost.run", flush=True)
    subprocess.run("which ssh > /dev/null || apt-get -qq install -y openssh-client > /dev/null", shell=True)
    log = f"/content/lhr_{port}.log"
    subprocess.Popen(f"ssh -o StrictHostKeyChecking=no -o ServerAliveInterval=30 -R 80:127.0.0.1:{port} nokey@localhost.run", shell=True, stdout=open(log, "w"), stderr=subprocess.STDOUT)
    for i in range(40):
        time.sleep(2); m = re.search(r"https://[a-z0-9]+\.lhr\.life", open(log).read())
        if m: return m.group(0)
    raise RuntimeError("No public link could be started:\n" + open(log).read()[-800:])

assert 'AV_SECRET' in globals() and os.environ.get("HF_TOKEN"), "Run the earlier cells first (token and avatar server)."
import base64, gzip, secrets
url = start_tunnel(8083)
for i in range(60):
    try: print("avatar link answers:", __import__("urllib.request").request.urlopen(url + "/health", timeout=5).read().decode()); break
    except Exception: time.sleep(2)
print(); print(f"AVATAR_URL={url}/{AV_SECRET}"); print(flush=True)

subprocess.run("pip -q install git+https://github.com/ai4bharat/IndicF5.git soundfile aiohttp huggingface_hub", shell=True, check=True)
open("/content/indicf5_server.py", "wb").write(gzip.decompress(base64.b64decode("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")))
subprocess.run(["pkill", "-f", "indicf5_server.py"]); time.sleep(1)
SECRET = secrets.token_urlsafe(24)
srv2 = subprocess.Popen(["python", "/content/indicf5_server.py", "--port", "8084", "--secret", SECRET], stdout=open("/content/indicf5.log", "w"), stderr=subprocess.STDOUT, env=os.environ)
for i in range(240):
    time.sleep(2)
    if "serving" in open("/content/indicf5.log").read() or srv2.poll() is not None: break
assert "serving" in open("/content/indicf5.log").read(), "IndicF5 did not start:\n" + open("/content/indicf5.log").read()[-2500:]
url2 = start_tunnel(8084)
print(); print(f"INDICF5_URL={url2}/{SECRET}")
