"""Проба 48, слежение v2: полоса 9:16 за тем, КТО ГОВОРИТ.
python track2.py <video> <start> <dur> <transcript.json> <out.json> [fps=5]
- кадры 960x540, 5 в секунду; лица — YuNet (5 точек: глаза, нос, углы рта);
- лица связываются между кадрами по месту (дорожки);
- «активность рта» = изменение области рта между кадрами минус изменение области глаз (движение головы);
- говорящий = дорожка с наибольшей сглаженной активностью, пока по Расшифровке звучит речь;
- переход к другому — только если тот активнее в 1,3 раза ~1 с подряд (гистерезис);
- путь сглаживается внутри отрезка одного говорящего; смена говорящего далеко — склейка (прыжок), близко — проезд.
"""
import json, subprocess, sys, time, os
import numpy as np, cv2

video, start, dur, trf, out = sys.argv[1], float(sys.argv[2]), float(sys.argv[3]), sys.argv[4], sys.argv[5]
fps = float(sys.argv[6]) if len(sys.argv) > 6 else 5.0
W, H = 960, 540
SRC_W = 1920
CROP_W = 608
SC = SRC_W / W

words = [w for w in json.load(open(trf))["words"] if w["end"] >= start and w["start"] <= start + dur]
def speaking(t):
    ta = t + start
    return any(w["start"] - 0.15 <= ta <= w["end"] + 0.15 for w in words)

here = os.path.dirname(os.path.abspath(__file__))
det = cv2.FaceDetectorYN.create(os.path.join(here, "face_detection_yunet_2023mar.onnx"), "", (W, H), 0.6, 0.3, 50)
cmd = ["ffmpeg", "-v", "error", "-ss", str(start), "-t", str(dur), "-i", video,
       "-vf", f"fps={fps},scale={W}:{H}", "-f", "rawvideo", "-pix_fmt", "bgr24", "-"]
t0 = time.time()
p = subprocess.Popen(cmd, stdout=subprocess.PIPE)

def roi(gray, cx, cy, w, h):
    x0, y0 = int(max(0, cx - w / 2)), int(max(0, cy - h / 2))
    x1, y1 = int(min(W, cx + w / 2)), int(min(H, cy + h / 2))
    if x1 - x0 < 4 or y1 - y0 < 4: return None
    return cv2.resize(gray[y0:y1, x0:x1], (32, 16)).astype(np.float32)

tracks = []   # {id, cx, fw, last_i, mouth, eyes, act(ema), hist:{i:cx}}
frames = []   # по кадрам: {t, faces:[(track_id, cx, act)], speech}
ms_det = 0.0
i = 0
while True:
    buf = p.stdout.read(W * H * 3)
    if len(buf) < W * H * 3: break
    img = np.frombuffer(buf, np.uint8).reshape(H, W, 3)
    gray = cv2.cvtColor(img, cv2.COLOR_BGR2GRAY)
    gray = cv2.equalizeHist(gray)
    a = time.time(); _, faces = det.detect(img); ms_det += time.time() - a
    t = i / fps
    cur = []
    for f in (faces if faces is not None else []):
        x, y, fw, fh = f[:4]
        cx = x + fw / 2
        reye, leye, nose, rm, lm = f[4:6], f[6:8], f[8:10], f[10:12], f[12:14]
        mcx, mcy = (rm[0] + lm[0]) / 2, (rm[1] + lm[1]) / 2
        mw = max(abs(lm[0] - rm[0]) * 1.5, fw * 0.4)
        mouth = roi(gray, mcx, mcy + fh * 0.03, mw, fh * 0.28)
        ecx, ecy = (reye[0] + leye[0]) / 2, (reye[1] + leye[1]) / 2
        eyes = roi(gray, ecx, ecy, fw * 0.8, fh * 0.22)
        # связать с дорожкой
        best, bd = None, 1e9
        for tr in tracks:
            if i - tr["last_i"] > fps * 1.5: continue
            d = abs(tr["cx"] - cx)
            if d < max(tr["fw"], fw) * 0.8 and d < bd: best, bd = tr, d
        if best is None:
            best = {"id": len(tracks), "cx": cx, "fw": fw, "last_i": -99, "mouth": None, "eyes": None, "act": 0.0, "hist": {}}
            tracks.append(best)
        raw = 0.0
        if best["last_i"] == i - 1 and mouth is not None and best["mouth"] is not None and eyes is not None and best["eyes"] is not None:
            dm = float(np.mean(np.abs(mouth - best["mouth"])))
            de = float(np.mean(np.abs(eyes - best["eyes"])))
            raw = max(0.0, dm - 0.8 * de)
        best["act"] = 0.75 * best["act"] + 0.25 * raw   # EMA ≈ 1 с при 5 кадрах/с
        best.update(cx=cx, fw=fw, last_i=i, mouth=mouth, eyes=eyes)
        best["hist"][i] = cx
        cur.append((best["id"], float(cx), float(best["act"]), float(fw)))
    frames.append({"t": t, "faces": cur, "speech": speaking(t)})
    i += 1
p.wait()

# ---- выбор говорящего с гистерезисом
target, lead_cnt, cand_prev = None, 0, None
NEED = int(fps * 1.0)
choice = []
for fr in frames:
    ids = {f[0]: f for f in fr["faces"]}
    if target is not None and target not in ids:
        # потеряли: держим, если пропал недавно; иначе — крупнейшее лицо
        lost = sum(1 for c in choice[-int(fps * 1.5):] if c.get("seen") is False)
        if lost >= fps * 1.5 - 1: target = None
    if target is None and ids:
        target = max(ids.values(), key=lambda f: (f[2], f[3]))[0]; lead_cnt = 0
    elif ids and fr["speech"] and len(ids) > 1:
        cand = max(ids.values(), key=lambda f: f[2])
        tcur = ids.get(target)
        if cand[0] != target and (tcur is None or cand[2] > 1.3 * tcur[2] + 0.3):
            lead_cnt = lead_cnt + 1 if cand_prev == cand[0] else 1
            cand_prev = cand[0]
            if lead_cnt >= NEED: target, lead_cnt = cand[0], 0
        else:
            lead_cnt = 0
    choice.append({"t": fr["t"], "target": target, "cx": ids[target][1] if target in ids else None, "seen": target in ids})

# ---- путь: пропуски держим, сглаживание внутри отрезков одного говорящего
xs, last = [], None
first = next((c["cx"] for c in choice if c["cx"] is not None), W / 2)
last = first
for c in choice:
    if c["cx"] is not None: last = c["cx"]
    xs.append(last)
xs = np.array(xs) * SC
tg = [c["target"] for c in choice]
cuts = [0] + [j for j in range(1, len(tg)) if tg[j] != tg[j - 1] and tg[j] is not None and tg[j - 1] is not None] + [len(tg)]
sig = fps * 0.8
ker = np.exp(-0.5 * (np.arange(-int(3 * sig), int(3 * sig) + 1) / sig) ** 2); ker /= ker.sum()
sm = np.zeros_like(xs)
for a, b in zip(cuts, cuts[1:]):
    seg = xs[a:b]
    k = 2
    med = np.array([np.median(seg[max(0, j - k): j + k + 1]) for j in range(len(seg))])
    pad = np.pad(med, (len(ker) // 2, len(ker) // 2), mode="edge")
    sm[a:b] = np.convolve(pad, ker, mode="valid")[: len(seg)]
crop = np.clip(sm - CROP_W / 2, 0, SRC_W - CROP_W)
path = []
for j, c in enumerate(choice):
    if j in cuts[1:-1]:
        if abs(crop[j] - crop[j - 1]) > CROP_W * 0.33:
            path.append({"t": round(c["t"] - 0.001, 3), "x": int(round(crop[j - 1]))})  # склейка
    path.append({"t": round(c["t"], 3), "x": int(round(crop[j]))})
n = max(len(frames), 1)
res = {"frames": len(frames), "fps": fps, "wall_s": round(time.time() - t0, 1), "det_ms": round(ms_det * 1000 / n, 1),
       "faces_hit": round(sum(1 for f in frames if f["faces"]) / n, 2), "multi": round(sum(1 for f in frames if len(f["faces"]) > 1) / n, 2),
       "switches": len(cuts) - 2, "path": path, "choice": choice}
json.dump(res, open(out, "w"), ensure_ascii=False)
print(json.dumps({k: res[k] for k in ("frames", "wall_s", "det_ms", "faces_hit", "multi", "switches")}))
print(" ".join(f"{c['t']:.0f}:{c['target']}" for c in choice[:: int(fps)]))
