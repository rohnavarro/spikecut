#!/usr/bin/env python3
"""Rebuilds docs/demo.gif from nothing: draws a small fake stream, runs spikecut on it with the default detector, films the result.

Everything on screen is drawn here (no footage, music, logos or fonts are bundled). Needs Pillow and ffmpeg.
Usage: python3 docs/demo/make.py [work_dir]
"""
import json, math, random, subprocess, sys, tempfile
from pathlib import Path
from PIL import Image, ImageDraw, ImageFont

ROOT = Path(__file__).resolve().parents[2]
WORK = Path(sys.argv[1] if len(sys.argv) > 1 else tempfile.mkdtemp(prefix="spikecut-demo-"))
WORK.mkdir(parents=True, exist_ok=True)
W, H, FPS, LEN, HIT = 960, 540, 24, 180, 150  # the rocket crashes at 2:30
SKY, FAR, NEAR, SUN = "#1d1b3a", "#2f2b5c", "#443b7d", "#ffb35c"
CORAL, CREAM, MINT, YELLOW, INK = "#ff6b4a", "#fff3e0", "#5fd4b1", "#ffe600", "#12121c"
rnd = random.Random(7)
SPARKS = [(rnd.uniform(0, math.tau), rnd.uniform(60, 330), rnd.choice([CORAL, YELLOW, CREAM, MINT]), rnd.randint(4, 11)) for _ in range(90)]

STARS = [(rnd.uniform(0, W), rnd.uniform(0, 330)) for _ in range(60)]


def font(size, bold=True):
    return ImageFont.truetype("DejaVuSans-Bold.ttf" if bold else "DejaVuSans.ttf", size)


def hills(d, t, speed, base, amp, color):
    pts = [(x, base - amp * (math.sin((x + t * speed) / 140) + 0.5 * math.sin((x + t * speed) / 53))) for x in range(0, W + 12, 12)]
    d.polygon([(0, H), *pts, (W, H)], fill=color)


def rocket(d, x, y, tilt):
    def p(dx, dy):
        c, s = math.cos(tilt), math.sin(tilt)
        return (x + dx * c - dy * s, y + dx * s + dy * c)
    d.polygon([p(-34, -9), p(-62 - rnd.randint(0, 16), 0), p(-34, 9)], fill=YELLOW)
    d.polygon([p(-34, -26), p(-12, -14), p(-34, -12)], fill=CORAL)
    d.polygon([p(-34, 26), p(-12, 14), p(-34, 12)], fill=CORAL)
    d.polygon([p(-36, -14), p(16, -14), p(44, 0), p(16, 14), p(-36, 14)], fill=CREAM)
    cx, cy = p(8, 0)
    d.ellipse([cx - 7, cy - 7, cx + 7, cy + 7], fill=FAR)


CAM = (234, 176)
MASK = Image.new("L", CAM, 0)
ImageDraw.Draw(MASK).rounded_rectangle([0, 0, CAM[0] - 1, CAM[1] - 1], 14, fill=255)


def facecam(t):
    """Calm most of the time, wide open at the crash."""
    im = Image.new("RGB", CAM, MINT)
    d = ImageDraw.Draw(im)
    shock = HIT <= t < HIT + 9
    jitter = rnd.randint(-4, 4) if shock else 0
    cx = CAM[0] / 2 + (jitter or 4 * math.sin(t * 1.3))
    cy = CAM[1] / 2 + 10 + jitter
    d.pieslice([cx - 74, cy + 44, cx + 74, cy + 190], 180, 360, fill=FAR)
    d.ellipse([cx - 54, cy - 62, cx + 54, cy + 54], fill="#f3b48b")
    d.pieslice([cx - 58, cy - 74, cx + 58, cy + 30], 180, 360, fill="#3b2447")
    r = 13 if shock else 7
    for ex in (-22, 22):
        d.ellipse([cx + ex - r, cy - 6 - r, cx + ex + r, cy - 6 + r], fill="white" if shock else INK)
        d.ellipse([cx + ex - 5, cy - 11, cx + ex + 5, cy - 1], fill=INK)
    if shock:
        d.ellipse([cx - 16, cy + 14, cx + 16, cy + 46], fill="#7a1f2b")
    else:
        d.arc([cx - 16, cy + 8, cx + 16, cy + 30], 20, 160, fill=INK, width=4)
    return im


def scene(i):
    t = i / FPS
    k = t - HIT
    im = Image.new("RGB", (W, H), SKY)
    d = ImageDraw.Draw(im)
    for sx, sy in STARS:
        x = (sx - t * 6) % W
        d.ellipse([x, sy, x + 2, sy + 2], fill="#8f8ac4")
    d.ellipse([130, 90, 230, 190], fill=SUN)
    hills(d, t, 30, 400, 34, FAR)
    hills(d, t, 90, 470, 26, NEAR)
    for g in range(5):  # gates to fly through
        gx = (g * 300 - t * 150) % 1500 - 100
        gap = 250 + 70 * math.sin(g * 2.1)
        d.rounded_rectangle([gx, -20, gx + 46, gap - 85], 10, fill=CORAL)
        d.rounded_rectangle([gx, gap + 85, gx + 46, H + 20], 10, fill=CORAL)
    if k < 0 or k > 9:
        rocket(d, 330, 250 + 50 * math.sin(t * 1.7), 0.35 * math.cos(t * 1.7))
    else:
        for a, v, c, r in SPARKS:
            q = min(k, 2.2)
            x, y = 330 + math.cos(a) * v * q, 250 + math.sin(a) * v * q + 40 * k * k
            d.ellipse([x - r, y - r, x + r, y + r], fill=c)
    im.paste(facecam(t), (W - 252, 18), MASK)
    d.text((24, 20), f"{int(t * 7):05d}", font=font(30), fill=CREAM)
    return Image.blend(im, Image.new("RGB", (W, H), CREAM), 0.6) if 0 <= k < 0.12 else im


def ffpipe(args, frames):
    p = subprocess.Popen(["ffmpeg", "-hide_banner", "-loglevel", "error", "-y", *args], stdin=subprocess.PIPE)
    for f in frames:
        p.stdin.write(f.tobytes())
    p.stdin.close()
    assert p.wait() == 0


def grab(video, start, seconds, fps, size):
    raw = subprocess.run(["ffmpeg", "-loglevel", "error", "-ss", str(start), "-t", str(seconds), "-i", str(video), "-vf", f"fps={fps},scale={size[0]}:{size[1]}:flags=lanczos", "-f", "rawvideo", "-pix_fmt", "rgb24", "-"], capture_output=True, check=True).stdout
    n = size[0] * size[1] * 3
    return [Image.frombytes("RGB", size, raw[i:i + n]) for i in range(0, len(raw) - n + 1, n)]


# 1. the stream, its chat and its transcript
video, chat, words, config = WORK / "rocket-run.mp4", WORK / "chat.jsonl", WORK / "words.json", WORK / "config.json"
noise = f"anoisesrc=color=pink:amplitude=0.03:duration={LEN}:seed=3,volume=enable='between(t,{HIT},{HIT + 8})':volume=9"
ffpipe(["-f", "rawvideo", "-pix_fmt", "rgb24", "-s", f"{W}x{H}", "-r", str(FPS), "-i", "-", "-f", "lavfi", "-i", noise,
        "-c:v", "libx264", "-preset", "veryfast", "-crf", "18", "-pix_fmt", "yuv420p", "-c:a", "aac", "-shortest", str(video)], (scene(i) for i in range(LEN * FPS)))
msgs = [(rnd.uniform(0, LEN), f"viewer{rnd.randint(1, 40)}", rnd.choice(["nice gap", "how long is this run", "hello", "that was close", "go go"])) for _ in range(140)]
msgs += [(HIT + 1 + rnd.triangular(0, 16, 4), f"viewer{rnd.randint(1, 80)}", rnd.choice(["hahahaha", "LOL", "lmao", "kkkkkk", "jajaja"])) for _ in range(110)]
chat.write_text("".join(json.dumps({"t": round(t * 1000), "user": u, "text": x}) + "\n" for t, u, x in sorted(msgs)))
line, at, spoken = "one more gate and we beat the record | oh my god no way it was right there", HIT - 3.4, []
for w in line.split():
    if w == "|":
        at = HIT + 0.5
        continue
    spoken.append({"w": w, "s": round(at * 1000), "e": round((at + 0.3) * 1000)})
    at += 0.36
words.write_text(json.dumps(spoken))
config.write_text(json.dumps({"dataDir": str(WORK / "data"), "render": {"layout": "stack", "webcam": {"x": 0.742, "y": 0.037, "w": 0.234, "h": 0.32}, "gameplay": {"x": 0.05, "y": 0, "w": 0.6, "h": 1}}}))

# 2. the real thing, default detector settings
cli = ["node", str(ROOT / "bin/spikecut.ts")]
flags = [str(video), "--config", str(config), "--chat", str(chat), "--words", str(words)]
moment = json.loads(subprocess.run([*cli, "find", *flags], capture_output=True, text=True, check=True).stdout)[0]
print(subprocess.run([*cli, "run", *flags, "--title", "one gate from the record"], capture_output=True, text=True, check=True).stdout)
clip = WORK / "data/clips/rocket-run" / f"{moment['id']}.mp4"

# 3. the picture: stream + signals on the left, finished clip on the right
GF, T0, SECS = 12, HIT - 2.6, 6.5
CW, CH = 1120, 640
left, right = grab(video, T0, SECS, GF, (704, 396)), grab(clip, T0 - moment["startMs"] / 1000, SECS, GF, (324, 576))
bars = [0] * (LEN // 2)
for t, _, _ in msgs:
    bars[min(len(bars) - 1, int(t // 2))] += 1
frames = []
for i, (a, b) in enumerate(zip(left, right)):
    im = Image.new("RGB", (CW, CH), INK)
    d = ImageDraw.Draw(im)
    im.paste(a, (32, 32))
    im.paste(b, (764, 32))
    x0, x1, base = 32, 736, 590
    px = lambda s: x0 + (x1 - x0) * s / LEN
    d.rectangle([px(moment["startMs"] / 1000), 474, px(moment["endMs"] / 1000), base], fill="#2c2748")
    for n, v in enumerate(bars):
        hot = moment["startMs"] / 1000 <= n * 2 < moment["endMs"] / 1000
        d.rectangle([px(n * 2) + 1, base - 3 - v * 100 / max(bars), px(n * 2 + 2) - 2, base], fill=CORAL if hot else "#5b5784")
    now = px(T0 + i / GF)
    d.line([now, 468, now, base + 4], fill=YELLOW, width=2)
    d.text((32, 442), "chat messages, 3 min of stream", font=font(15, False), fill="#a9a5cc")
    label = f"cut: {' + '.join(w.split()[0] for w in moment['why'])}"
    d.text((736 - d.textlength(label, font=font(15)), 442), label, font=font(15), fill=CORAL)
    frames.append(im)
ffpipe(["-f", "rawvideo", "-pix_fmt", "rgb24", "-s", f"{CW}x{CH}", "-r", str(GF), "-i", "-",
        "-vf", "split[a][b];[a]palettegen=max_colors=96:stats_mode=diff[p];[b][p]paletteuse=dither=none:diff_mode=rectangle", str(ROOT / "docs/demo.gif")], frames)
frames[int(4.0 * GF)].save(WORK / "still.png")
print(WORK / "still.png", (ROOT / "docs/demo.gif").stat().st_size // 1024, "KB")
