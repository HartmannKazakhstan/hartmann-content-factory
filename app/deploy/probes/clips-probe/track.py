"""Проба 48, слежение (итог, v6): полоса 9:16 за тем, КТО ГОВОРИТ.
python track.py <video> <start> <dur> <transcript.json> <out.json> [debug_dir]

Нужны рядом: face_detection_yunet_2023mar.onnx (opencv_zoo), face_landmarker.task и
efficientdet_lite0.tflite (storage.googleapis.com/mediapipe-models), pip: opencv-python-headless, mediapipe;
apt: libegl1 libgles2 (mediapipe грузит libEGL даже на CPU).

1. Кадры 10/с в 1920x1080, лица — YuNet на 960x540; дорожки лиц по месту, сброс на смене плана.
2. Дорожки → люди: k-средних по цвету одежды под подбородком (Lab), k = обычное число лиц в кадре.
3. Реплики — слова Расшифровки с паузой > 0,35 с. Метка «ведущий/представитель» — ИИ по тексту (запасной вариант).
4. Кто говорит реплику — по губам: MediaPipe FaceLandmarker на каждом лице (не в профиль > 45°),
   размах раскрытия рта (90-й − 10-й процентиль) за реплику; лидер с запасом 1,35× — говорящий.
   Губы неясны: короткая пауза (< 0,3 с) — тот же; иначе метка ИИ → человек (по репликам, где губы ясны).
5. Лица нет вовсе (спиной) — полоса идёт за ближайшей фигурой (MediaPipe ObjectDetector, person).
6. Путь: смена человека далеко — склейка, внутри — медиана + гаусс 0,6 с.
"""
import json, subprocess, sys, time, os, urllib.request, re
import numpy as np, cv2

video, start, dur, trf, out = sys.argv[1], float(sys.argv[2]), float(sys.argv[3]), sys.argv[4], sys.argv[5]
dbg = sys.argv[6] if len(sys.argv) > 6 else None
FPS = 10.0
FW, FH = 1920, 1080
DW, DH = 960, 540
CROP_W = 608
here = os.path.dirname(os.path.abspath(__file__))
import mediapipe as mp
from mediapipe.tasks.python import vision as mpv, BaseOptions
lmk = mpv.FaceLandmarker.create_from_options(mpv.FaceLandmarkerOptions(
    base_options=BaseOptions(model_asset_path=os.path.join(here, "face_landmarker.task")), num_faces=1, output_facial_transformation_matrixes=True, running_mode=mpv.RunningMode.IMAGE))
objdet = mpv.ObjectDetector.create_from_options(mpv.ObjectDetectorOptions(
    base_options=BaseOptions(model_asset_path=os.path.join(here, "efficientdet_lite0.tflite")),
    category_allowlist=["person"], score_threshold=0.4, max_results=4, running_mode=mpv.RunningMode.IMAGE))
def bodies(small):
    """Люди целиком (когда лица не видно — спиной, боком): центр по x в координатах 1920."""
    r = objdet.detect(mp.Image(image_format=mp.ImageFormat.SRGB, data=np.ascontiguousarray(cv2.cvtColor(small, cv2.COLOR_BGR2RGB))))
    out = []
    for d in r.detections:
        b = d.bounding_box
        if b.height < DH * 0.25: continue  # мелкие фигуры вдали не берём
        out.append({"cx": (b.origin_x + b.width / 2) * FW / DW, "h": b.height * FH / DH})
    return out
def mouth_open(img, x, y, w, h):
    """Раскрытие рта по точкам губ: зазор между губами / ширина рта (0 — сомкнут)."""
    side = 1.5 * max(w, h); cx, cy = x + w / 2, y + h / 2
    x0, y0 = int(max(0, cx - side / 2)), int(max(0, cy - side / 2))
    x1, y1 = int(min(FW, cx + side / 2)), int(min(FH, cy + side / 2))
    if x1 - x0 < 40 or y1 - y0 < 40: return None
    rgb = cv2.cvtColor(cv2.resize(img[y0:y1, x0:x1], (256, 256), interpolation=cv2.INTER_CUBIC), cv2.COLOR_BGR2RGB)
    r = lmk.detect(mp.Image(image_format=mp.ImageFormat.SRGB, data=np.ascontiguousarray(rgb)))
    if not r.face_landmarks: return None
    L = r.face_landmarks[0]
    if r.facial_transformation_matrixes:
        R = np.array(r.facial_transformation_matrixes[0])[:3, :3]
        yaw = abs(np.degrees(np.arctan2(R[0, 2], R[2, 2])))
        if yaw > 45: return None  # сильный профиль — губы не видны
    d = lambda a, b: ((L[a].x - L[b].x) ** 2 + (L[a].y - L[b].y) ** 2) ** 0.5
    return d(13, 14) / max(1e-6, d(78, 308))
det = cv2.FaceDetectorYN.create(os.path.join(here, "face_detection_yunet_2023mar.onnx"), "", (DW, DH), 0.55, 0.3, 50)

# ---------- реплики
words = [w for w in json.load(open(trf))["words"] if w["end"] > start and w["start"] < start + dur]
utts, cur = [], []
for w in words:
    ws, we = max(0.0, w["start"] - start), min(dur, w["end"] - start)
    if cur and ws - cur[-1][1] > 0.35:
        utts.append(cur); cur = []
    cur.append((ws, we, w["word"]))
if cur: utts.append(cur)
U = [{"a": u[0][0], "b": u[-1][1], "text": " ".join(x[2] for x in u)} for u in utts]

# ---------- 2. кто говорит (ИИ по тексту)
env = open("/opt/content-factory/.env", encoding="utf8").read()
key = re.search(r"^OPENAI_API_KEY=(.*)$", env, re.M).group(1).strip().strip('"')
prompt = ("Это реплики из видео-интервью на заводе (ведущий от Hartmann Kazakhstan расспрашивает представителя завода), "
          "в порядке звучания. Реплики разрезаны по паузам, поэтому одна фраза может быть разбита на несколько реплик. "
          "Определи, кто говорит каждую: 1 — ведущий (спрашивает, уточняет, переспрашивает), 2 — представитель завода "
          "(рассказывает, отвечает), 3 — кто-то ещё. Если реплика продолжает предыдущую мысль — тот же говорящий.\n\n" +
          "\n".join(f"#{i}: {u['text']}" for i, u in enumerate(U)))
schema = {"type": "object", "additionalProperties": False, "required": ["labels"], "properties": {"labels": {"type": "array", "items": {
    "type": "object", "additionalProperties": False, "required": ["n", "speaker"], "properties": {"n": {"type": "integer"}, "speaker": {"type": "integer"}}}}}}
body = json.dumps({"model": "gpt-6-luna", "input": [{"role": "system", "content": "Ты размечаешь диалоги. Отвечай строго по схеме."},
                   {"role": "user", "content": prompt}], "text": {"format": {"type": "json_schema", "name": "labels", "schema": schema, "strict": True}}}).encode()
t_ai = time.time()
req = urllib.request.Request("https://api.openai.com/v1/responses", data=body, headers={"authorization": f"Bearer {key}", "content-type": "application/json"})
resp = json.load(urllib.request.urlopen(req, timeout=180))
txt = next(c["text"] for o in resp["output"] if o["type"] == "message" for c in o["content"] if c["type"] == "output_text")
for l in json.loads(txt)["labels"]:
    if 0 <= l["n"] < len(U): U[l["n"]]["spk"] = l["speaker"]
for u in U: u.setdefault("spk", 1)
t_ai = time.time() - t_ai

# ---------- кадры
def roi(gray, cx, cy, w, h, size):
    x0, y0 = int(max(0, cx - w / 2)), int(max(0, cy - h / 2))
    x1, y1 = int(min(FW, cx + w / 2)), int(min(FH, cy + h / 2))
    if x1 - x0 < 8 or y1 - y0 < 6: return None
    r = cv2.resize(gray[y0:y1, x0:x1], size, interpolation=cv2.INTER_AREA).astype(np.float32)
    return (r - r.mean()) / (r.std() + 6.0)

def torso_hist(lab, x, y, w, h):
    # средний цвет (Lab) узкого участка груди прямо под подбородком — одежда, почти без фона
    x0, x1 = int(max(0, x + 0.15 * w)), int(min(FW, x + 0.85 * w))
    y0, y1 = int(min(FH - 1, y + 1.35 * h)), int(min(FH, y + 2.3 * h))
    if x1 - x0 < 6 or y1 - y0 < 6: return None
    return np.median(lab[y0:y1, x0:x1].reshape(-1, 3), axis=0).astype(np.float32)

cmd = ["ffmpeg", "-v", "error", "-ss", str(start), "-t", str(dur), "-i", video, "-vf", f"fps={FPS}",
       "-f", "rawvideo", "-pix_fmt", "bgr24", "-"]
t0 = time.time()
p = subprocess.Popen(cmd, stdout=subprocess.PIPE)
tracks, frames = [], []
prev_g = None
i = 0
while True:
    buf = p.stdout.read(FW * FH * 3)
    if len(buf) < FW * FH * 3: break
    img = np.frombuffer(buf, np.uint8).reshape(FH, FW, 3)
    small = cv2.resize(img, (DW, DH), interpolation=cv2.INTER_AREA)
    g = cv2.resize(cv2.cvtColor(small, cv2.COLOR_BGR2GRAY), (64, 36)).astype(np.float32)
    cut = prev_g is not None and float(np.mean(np.abs(g - prev_g))) > 40
    prev_g = g
    if cut:
        for tr in tracks: tr["last_i"] = -999
    _, faces = det.detect(small)
    gray = hsv = None
    cur = []
    for f in (faces if faces is not None else []):
        if gray is None:
            gray = cv2.cvtColor(img, cv2.COLOR_BGR2GRAY); hsv = cv2.cvtColor(img, cv2.COLOR_BGR2LAB)
        f = f.copy(); f[:14] *= FW / DW
        x, y, w, h = [float(v) for v in f[:4]]
        cx = x + w / 2
        reye, leye, rm, lm = f[4:6], f[6:8], f[10:12], f[12:14]
        nose = f[8:10]
        ed = abs(leye[0] - reye[0])
        # лицо к камере: глаза широко, нос между глазами (в профиль и спиной губы не считаем)
        frontal = ed > 0.12 * w and float(f[14]) > 0.6
        mcx, mcy = (rm[0] + lm[0]) / 2, (rm[1] + lm[1]) / 2
        mouth = roi(gray, mcx, mcy + h * 0.04, max(abs(lm[0] - rm[0]) * 1.6, w * 0.45), h * 0.32, (64, 32))
        eyes = roi(gray, (reye[0] + leye[0]) / 2, (reye[1] + leye[1]) / 2, w * 0.85, h * 0.25, (64, 20))
        best, bd = None, 1e9
        for tr in tracks:
            if i - tr["last_i"] > FPS * 2: continue
            d = abs(tr["cx"] - cx) + 0.5 * abs(tr["cy"] - (y + h / 2))
            if d < max(tr["w"], w) * 0.9 and d < bd: best, bd = tr, d
        if best is None:
            best = {"id": len(tracks), "cx": cx, "cy": y + h / 2, "w": w, "last_i": -999, "mouth": None, "eyes": None, "hists": [], "frames": []}
            tracks.append(best)
        act = None
        if best["last_i"] == i - 1 and mouth is not None and best["mouth"] is not None and eyes is not None and best["eyes"] is not None:
            act = max(0.0, float(np.mean(np.abs(mouth - best["mouth"]))) - 0.7 * float(np.mean(np.abs(eyes - best["eyes"]))))
        th = torso_hist(hsv, x, y, w, h)
        if th is not None and len(best["hists"]) < 60: best["hists"].append(th)
        best["frames"].append(i)
        best.update(cx=cx, cy=y + h / 2, w=w, last_i=i, mouth=mouth, eyes=eyes)
        cur.append({"tid": best["id"], "cx": cx, "box": [x, y, w, h], "act": act, "mar": mouth_open(img, x, y, w, h) if frontal else None})
    frames.append({"t": i / FPS, "faces": cur, "cut": cut, "bodies": bodies(small) if not cur else [], "_img": cv2.resize(img, (480, 270)) if (dbg and i % 5 == 0) else None})
    i += 1
p.wait()
N = len(frames)

# ---------- 3. дорожки → люди: k-средних по цвету одежды, k = число говорящих по ИИ
good = [t for t in tracks if len(t["frames"]) >= 3 and t["hists"]]
cnt = [len(fr["faces"]) for fr in frames if fr["faces"]]
K = int(round(np.percentile(cnt, 90))) if cnt else 1
K = max(1, min(4, max(K, len({u["spk"] for u in U})), len(good)))
person = {}
if good:
    X = np.array([np.median(t["hists"], axis=0) for t in good], dtype=np.float32)
    W = np.array([len(t["frames"]) for t in good], dtype=np.float32)
    # взвешенно: длинные дорожки важнее — повторяем их в выборке
    rep = np.repeat(X, np.maximum(1, (W / 5).astype(int)), axis=0)
    _, _, centers = cv2.kmeans(rep, K, None, (cv2.TERM_CRITERIA_EPS + cv2.TERM_CRITERIA_MAX_ITER, 50, 0.5), 5, cv2.KMEANS_PP_CENTERS)
    for t, x in zip(good, X):
        person[t["id"]] = int(np.argmin(np.linalg.norm(centers - x, axis=1)))
    print("person colors (Lab):", [list(map(int, c)) for c in centers])
for fr in frames:
    for f in fr["faces"]: f["pid"] = person.get(f["tid"])
pids = sorted({f["pid"] for fr in frames for f in fr["faces"] if f["pid"] is not None},
              key=lambda k: -sum(1 for fr in frames for f in fr["faces"] if f["pid"] == k))

# ---------- 4. кто говорит реплику: по движению губ; если по губам не ясно — по ИИ
def lips(u):
    i0, i1 = int(u["a"] * FPS), min(N, int(np.ceil(u["b"] * FPS)) + 1)
    per = {}
    for j in range(i0, i1):
        for f in frames[j]["faces"]:
            if f["pid"] is not None and f["mar"] is not None: per.setdefault(f["pid"], []).append(f["mar"])
    need = max(4, 0.35 * (i1 - i0))
    # движение рта: размах раскрытия (90-й минус 10-й процентиль) — говорящий открывает и закрывает рот
    return {k: float(np.percentile(v, 90) - np.percentile(v, 10)) for k, v in per.items() if len(v) >= need}
for u in U:
    sc = lips(u); u["lips"] = {str(k): round(v, 3) for k, v in sc.items()}
    r = sorted(sc.items(), key=lambda kv: -kv[1])
    u["vis"] = None
    if len(r) >= 2 and r[0][1] > 0.08 and r[0][1] > 1.35 * r[1][1]: u["vis"] = r[0][0]
    elif len(r) == 1 and r[0][1] > 0.12: u["vis"] = r[0][0]
# метка ИИ → человек: по репликам, где губы дали ясный ответ
spks = sorted({u["spk"] for u in U})
votes = {}
for u in U:
    if u["vis"] is not None: votes[(u["spk"], u["vis"])] = votes.get((u["spk"], u["vis"]), 0) + (u["b"] - u["a"])
assign, used = {}, set()
for (sp, k), v in sorted(votes.items(), key=lambda kv: -kv[1]):
    if sp in assign or k in used: continue
    assign[sp] = k; used.add(k)
rest = [k for k in pids if k not in used]
for sp in spks:
    if sp not in assign and rest: assign[sp] = rest.pop(0)
M = votes
prev = None
for u in U:
    if u["vis"] is not None: u["who"], u["src"] = u["vis"], "губы"
    elif prev is not None and u["a"] - prev["b"] < 0.3: u["who"], u["src"] = prev["who"], "продолжение"
    else: u["who"], u["src"] = assign.get(u["spk"]), "ИИ"
    prev = u

# ---------- 5. путь
tgt = [None] * N
for u in U:
    for j in range(int(u["a"] * FPS), min(N, int(np.ceil(u["b"] * FPS)) + 1)):
        tgt[j] = u["who"]
lastp = next((x for x in tgt if x is not None), pids[0] if pids else None)
for j in range(N):
    if tgt[j] is None: tgt[j] = lastp
    else: lastp = tgt[j]
xs, lastx, shown = [], None, []
for j, fr in enumerate(frames):
    m = {}
    for f in fr["faces"]:
        if f["pid"] is not None and (f["pid"] not in m or f["box"][2] > m[f["pid"]]["box"][2]): m[f["pid"]] = f
    if tgt[j] in m:
        lastx = m[tgt[j]]["cx"]; shown.append(tgt[j])
    elif not fr["faces"] and fr["bodies"] and lastx is not None:
        # лица нет — идём за ближайшей фигурой (человек отвернулся или стоит спиной)
        b = min(fr["bodies"], key=lambda q: abs(q["cx"] - lastx))
        if abs(b["cx"] - lastx) < FW * 0.45: lastx = b["cx"]
        shown.append(shown[-1] if shown else None)
    else:
        if lastx is None and fr["faces"]: lastx = max(fr["faces"], key=lambda f: f["box"][2])["cx"]
        shown.append(shown[-1] if shown else None)
    xs.append(lastx if lastx is not None else FW / 2)
xs = np.array(xs, dtype=float)
bounds = [0] + [j for j in range(1, N) if shown[j] != shown[j - 1] or frames[j]["cut"]] + [N]
sig = FPS * 0.6
ker = np.exp(-0.5 * (np.arange(-int(3 * sig), int(3 * sig) + 1) / sig) ** 2); ker /= ker.sum()
sm = np.zeros_like(xs)
for a, b in zip(bounds, bounds[1:]):
    seg = xs[a:b]
    med = np.array([np.median(seg[max(0, k - 3): k + 4]) for k in range(len(seg))])
    pad = np.pad(med, (len(ker) // 2, len(ker) // 2), mode="edge")
    sm[a:b] = np.convolve(pad, ker, mode="valid")[: len(seg)]
crop = np.clip(sm - CROP_W / 2, 0, FW - CROP_W)
path = []
bset = set(bounds[1:-1])
for j in range(N):
    if j in bset and abs(crop[j] - crop[j - 1]) > CROP_W * 0.25:
        path.append({"t": round(frames[j]["t"] - 0.001, 3), "x": int(round(crop[j - 1]))})
    if j % 2 == 0 or j in bset:
        path.append({"t": round(frames[j]["t"], 3), "x": int(round(crop[j]))})

if dbg:
    os.makedirs(dbg, exist_ok=True)
    s = 480 / FW
    for j, fr in enumerate(frames):
        im = fr["_img"]
        if im is None: continue
        im = im.copy()
        for f in fr["faces"]:
            x, y, w, h = [v * s for v in f["box"]]
            col = (0, 255, 0) if f["pid"] == tgt[j] else (0, 0, 255)
            cv2.rectangle(im, (int(x), int(y)), (int(x + w), int(y + h)), col, 2)
            cv2.putText(im, f"P{f['pid']}", (int(x), int(y) - 3), cv2.FONT_HERSHEY_SIMPLEX, 0.45, col, 1)
        x0 = int(crop[j] * s); cv2.rectangle(im, (x0, 0), (x0 + int(CROP_W * s), 269), (255, 255, 0), 1)
        sp = next((u["spk"] for u in U if u["a"] <= fr["t"] <= u["b"] + 0.3), "-")
        cv2.putText(im, f"{fr['t']:.1f}s spk{sp}->P{tgt[j]}", (5, 15), cv2.FONT_HERSHEY_SIMPLEX, 0.45, (255, 255, 255), 1)
        cv2.imwrite(os.path.join(dbg, f"f{j:04d}.jpg"), im)
for fr in frames: fr.pop("_img", None)

res = {"frames": N, "wall_s": round(time.time() - t0, 1), "ai_s": round(t_ai, 1), "tracks": len(tracks), "persons": len(pids),
       "assign": {str(k): v for k, v in assign.items()}, "M": {f"{s}->{k}": round(v, 2) for (s, k), v in M.items()},
       "utterances": [{k: (round(v, 2) if isinstance(v, float) else v) for k, v in u.items()} for u in U], "path": path}
json.dump(res, open(out, "w"), ensure_ascii=False)
print(json.dumps({k: res[k] for k in ("frames", "wall_s", "ai_s", "tracks", "persons", "assign", "M")}, ensure_ascii=False))
for u in U: print(f"{u['a']:5.1f}-{u['b']:5.1f} ИИ=spk{u['spk']} губы={u['lips']} -> P{u['who']} ({u['src']})  {u['text'][:50]}")
