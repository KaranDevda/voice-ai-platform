"""
Talking-avatar server (MuseTalk 1.5) on Modal: a rented T4, no queue, no notebook to keep open. Same server file as the Colab notebook (scripts/avatar_server.py).
Deploy:  MODAL_IMAGE_BUILDER_VERSION=2025.06 AVATAR_SECRET=$(python3 -c "import secrets;print(secrets.token_urlsafe(24))") modal deploy scripts/avatar-modal.py
The link printed ends in .modal.run. Paste  <that link>/<AVATAR_SECRET>  into the Avatar card on /live (this is AVATAR_URL).
The GPU starts on the first request (first build about 10-15 minutes, then cached; cold start about 1 minute) and stops after 10 idle minutes.
Voice (Maya 2) is a separate app: scripts/maya2-modal.py.
"""
import os
import modal

GPU = os.environ.get("AVATAR_GPU", "T4")
app = modal.App("avatar-musetalk")
cu = "https://download.pytorch.org/whl/cu118"
MT = "/root/MuseTalk"


def fetch_models():
    import os, subprocess
    os.chdir(MT)
    for d in ["musetalkV15", "dwpose", "face-parse-bisent", "sd-vae", "whisper"]: os.makedirs(f"models/{d}", exist_ok=True)
    H = "huggingface-cli"
    for repo, d, inc in [("TMElyralab/MuseTalk", "models", ["musetalkV15/musetalk.json", "musetalkV15/unet.pth"]),
                         ("stabilityai/sd-vae-ft-mse", "models/sd-vae", ["config.json", "diffusion_pytorch_model.bin"]),
                         ("openai/whisper-tiny", "models/whisper", ["config.json", "pytorch_model.bin", "preprocessor_config.json"]),
                         ("yzd-v/DWPose", "models/dwpose", ["dw-ll_ucoco_384.pth"]),
                         ("ManyOtherFunctions/face-parse-bisent", "models/face-parse-bisent", [])]:
        subprocess.run([H, "download", repo, "--local-dir", d] + (["--include"] + inc if inc else []), check=True)
    for f in ["musetalkV15/unet.pth", "sd-vae/diffusion_pytorch_model.bin", "whisper/pytorch_model.bin", "dwpose/dw-ll_ucoco_384.pth", "face-parse-bisent/79999_iter.pth"]:
        assert os.path.getsize(f"models/{f}") > 500, f"download failed: {f}"


image = (
    modal.Image.debian_slim(python_version="3.10")
    .apt_install("ffmpeg", "git", "libgl1", "libglib2.0-0", "build-essential")
    .run_commands(f"git clone -q https://github.com/TMElyralab/MuseTalk.git {MT}")
    .pip_install("torch==2.0.1", "torchvision==0.15.2", "torchaudio==2.0.2", index_url=cu)
    .run_commands(f'grep -v -i -E "^(tensorflow|tensorboard|gradio)" {MT}/requirements.txt > /tmp/req.txt && pip install -q -r /tmp/req.txt')
    .pip_install("openmim", "mmengine")
    .run_commands('pip install -q "mmcv==2.0.1" -f https://download.openmmlab.com/mmcv/dist/cu118/torch2.0/index.html')
    .run_commands('pip install -q pip "setuptools<70" wheel && pip install -q --no-build-isolation "chumpy==0.70"')
    .pip_install("mmdet==3.1.0", "mmpose==1.1.0", "huggingface_hub[cli]==0.25.2", "aiohttp")
    .run_function(fetch_models)
    .add_local_file(os.path.join(os.path.dirname(os.path.abspath(__file__)), "avatar_server.py"), f"{MT}/avatar_server_src.py", copy=True)
)


@app.function(image=image, gpu=GPU, secrets=[modal.Secret.from_dict({"AVATAR_SECRET": os.environ.get("AVATAR_SECRET", "")})],
              scaledown_window=600, timeout=3600, max_containers=1)
@modal.concurrent(max_inputs=4)
@modal.web_server(port=8083, startup_timeout=900)
def serve():
    import subprocess, sys
    secret = os.environ["AVATAR_SECRET"]
    assert secret, "set AVATAR_SECRET when deploying"
    src = open(f"{MT}/avatar_server_src.py").read().replace('host="127.0.0.1"', 'host="0.0.0.0"')  # Modal reaches the server from outside the container
    open(f"{MT}/avatar_server.py", "w").write(src)
    subprocess.Popen([sys.executable, "avatar_server.py", "--port", "8083", "--secret", secret], cwd=MT)
