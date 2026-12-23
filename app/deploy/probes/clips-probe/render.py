"""Проба 48: сборка одной Нарезки 9:16.
python render.py <video> <transcript.json> <clips.json> <n> <track.json|-> <mode:track|center|blur> <out.mp4> [logo.png]
- кроп 608x1080 по пути слежения (кусочно-линейно, шаг 0,5 с) → 1080x1920;
- субтитры ASS: 2–4 слова, звучащее слово жёлтое, Lato Black, чуть ниже середины;
- заголовок вверху 0–2,8 с с плавным появлением; логотип в правом верхнем углу (если дан);
- обложка: кадр на 1,2 с (виден заголовок) в JPEG рядом с mp4.
"""
import json, subprocess, sys, time, os

video, trf, clf, n, trackf, mode, out = sys.argv[1:8]
logo = sys.argv[8] if len(sys.argv) > 8 else None
clip = json.load(open(clf))["clips"][int(n)]
start, end = clip["start"], clip["end"]
dur = round(end - start, 2)
words = [w for w in json.load(open(trf))["words"] if w["start"] >= start - 0.05 and w["end"] <= end + 0.3]
segs = json.load(open(trf))["segments"]
seg_ends = {round(s["end"], 2) for s in segs}

# ---- стиль по образцу пользователя («Тима про комп»): мелкие строчные субтитры в одну строку, 1–3 слова,
# широкий гротеск (Montserrat SemiBold) с мягким белым свечением; сказанные слова яркие, будущие — полупрозрачные.
seg_starts = [round(s["start"], 2) for s in segs]
allw = json.load(open(trf))["words"]
first_ids = set()
for sg in segs:  # первое слово каждой фразы
    k = next((ix for ix, x in enumerate(allw) if x["start"] >= sg["start"] - 0.3), None)
    if k is not None: first_ids.add((round(allw[k]["start"], 2), allw[k]["word"]))
import re
sent_first = set()  # слова, которые в тексте фраз стоят в начале предложения
for sg in segs:
    for m in re.finditer(r"(?:^|[.!?…]\s+)([A-ZА-ЯЁӘҒҚҢӨҰҮҺІ][^\s.,!?…]*)", sg["text"].strip()):
        sent_first.add(m.group(1))
def norm(w):
    t = w["word"].strip()
    # первое слово фразы у whisper с заглавной — в образце всё строчное; имена внутри фразы не трогаем
    if ((round(w["start"], 2), w["word"]) in first_ids or t in sent_first) and t[:1].isupper() and t[1:2].islower():
        t = t[:1].lower() + t[1:]
    return t
groups, cur = [], []
for i, w in enumerate(words):
    cur.append(w)
    nxt = words[i + 1] if i + 1 < len(words) else None
    letters = sum(len(x["word"]) + 1 for x in cur) + (len(nxt["word"]) if nxt else 0)
    brk = nxt is None or len(cur) >= 3 or letters > 26 or (nxt["start"] - w["end"] > 0.4) \
        or any(abs(w["end"] - e) < 0.15 for e in seg_ends)
    if brk:
        groups.append(cur); cur = []
if cur: groups.append(cur)

def ts(t):
    t = max(0.0, t)
    h = int(t // 3600); m = int(t % 3600 // 60); s = t % 60
    return f"{h}:{m:02d}:{s:05.2f}"

ON = r"{\blur6\alpha&H00&\3a&H70&}"
DIM = r"{\blur6\alpha&H90&\3a&HF0&}"
ev = []
for gi, g in enumerate(groups):
    g_end = g[-1]["end"] + 0.2
    if gi + 1 < len(groups): g_end = min(g_end, groups[gi + 1][0]["start"])  # без наслоения групп
    for j, w in enumerate(g):
        a = w["start"] - start
        b = (g[j + 1]["start"] if j + 1 < len(g) else g_end) - start
        txt = " ".join((ON if k <= j else DIM) + norm(x) for k, x in enumerate(g))
        ev.append(f"Dialogue: 0,{ts(a)},{ts(min(b, dur))},Sub,,0,0,0,,{{\\fad(60,0)}}{txt}" if j == 0 else
                  f"Dialogue: 0,{ts(a)},{ts(min(b, dur))},Sub,,0,0,0,,{txt}")

# ---- заголовок в две строки: сверху мелко белым капсом, ниже крупно жёлтым узким курсивом
top = (clip.get("top") or "").upper()
main = (clip.get("main") or clip["title"]).upper()
msize = int(min(230, 1000 / max(1, 0.46 * len(main))))
ev.append(r"Dialogue: 1,0:00:00.00,0:00:03.00,TitleTop,,0,0,0,,{\an8\pos(540,300)\blur3\fad(250,350)}" + top)
ev.append(r"Dialogue: 1,0:00:00.15,0:00:03.00,TitleMain,,0,0,0,,{\an8\pos(540,375)\blur3\fs" + str(msize) +
          r"\fad(150,350)\fscx125\fscy125\t(0,220,\fscx100\fscy100)}" + main)

# ---- плашка «Полный выпуск на канале» со значком YouTube на весь ролик (по образцу Reels hartmann.kz, вместо логотипа)
CTA_Y = 960   # верх значка
def rrect(w, h, r):  # скруглённый прямоугольник для \p1 (кривые Безье)
    k = r * 0.45
    return (f"m {r} 0 l {w-r} 0 b {w-k} 0 {w} {k} {w} {r} l {w} {h-r} b {w} {h-k} {w-k} {h} {w-r} {h} "
            f"l {r} {h} b {k} {h} 0 {h-k} 0 {h-r} l 0 {r} b 0 {k} {k} 0 {r} 0")
IW, IH = 132, 92
ev.append(r"Dialogue: 2,0:00:00.00," + ts(dur) + r",Cta,,0,0,0,,{\an7\pos(" + f"{540-IW//2},{CTA_Y}" + r")\c&H0000FF&\bord0\shad3\4a&H90&\p1}" + rrect(IW, IH, 24) + r"{\p0}")
ev.append(r"Dialogue: 3,0:00:00.00," + ts(dur) + r",Cta,,0,0,0,,{\an7\pos(" + f"{540-IW//2+52},{CTA_Y+26}" + r")\c&HFFFFFF&\bord0\shad0\p1}m 0 0 l 36 20 l 0 40{\p0}")
ev.append(r"Dialogue: 2,0:00:00.00," + ts(dur) + r",CtaText,,0,0,0,,{\an8\pos(540," + str(CTA_Y + IH + 14) + r")\blur2}Полный выпуск\Nна канале")
ev.append(r"Dialogue: 2,0:00:00.00," + ts(dur) + r",CtaBrand,,0,0,0,,{\an8\pos(540," + str(CTA_Y + IH + 132) + r")\blur2}HARTMANN KAZAKHSTAN")

ass = f"""[Script Info]
ScriptType: v4.00+
PlayResX: 1080
PlayResY: 1920
WrapStyle: 2
ScaledBorderAndShadow: yes

[V4+ Styles]
Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding
Style: Sub,Montserrat SemiBold,54,&H00FFFFFF,&H00FFFFFF,&H70FFFFFF,&HA0000000,0,0,0,0,100,100,0,0,1,2.5,1.5,2,60,60,480,1
Style: TitleTop,Montserrat ExtraBold,66,&H00FFFFFF,&H00FFFFFF,&H00000000,&H60000000,0,0,0,0,100,100,1,0,1,0,5,8,40,40,0,1
Style: Cta,Montserrat ExtraBold,60,&H00FFFFFF,&H00FFFFFF,&H00000000,&H90000000,0,0,0,0,100,100,0,0,1,0,3,7,0,0,0,1
Style: CtaText,Montserrat ExtraBold,60,&H00FFFFFF,&H00FFFFFF,&H00000000,&H80000000,0,0,0,0,100,100,0,0,1,0,4,8,40,40,0,1
Style: CtaBrand,Roboto Condensed,88,&H0000E6FF,&H0000E6FF,&H00000000,&H80000000,-1,-1,0,0,100,100,1,0,1,0,4,8,40,40,0,1
Style: TitleMain,Roboto Condensed,230,&H0000E6FF,&H0000E6FF,&H00000000,&H90000000,-1,-1,0,0,100,100,0,0,1,0,6,8,30,30,0,1

[Events]
Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text
""" + "\n".join(ev) + "\n"
base = os.path.splitext(out)[0]
open(base + ".ass", "w", encoding="utf8").write(ass)

# ---- картинка
if mode == "track":
    path = json.load(open(trackf))["path"]
    pts = path  # все точки пути (дерево if-ов держит сотни)
    segs_xy = list(zip(pts, pts[1:]))
    def lin(a, b):
        return f"{a['x']}+({b['x']}-{a['x']})*(t-{a['t']})/{round(b['t'] - a['t'], 3)}"
    def tree(lo, hi):  # двоичное дерево if-ов: глубина log2, а не по числу точек (ffmpeg не тянет 100 вложений)
        if hi - lo == 1:
            return lin(*segs_xy[lo])
        mid = (lo + hi) // 2
        return f"if(lt(t,{segs_xy[mid][0]['t']}),{tree(lo, mid)},{tree(mid, hi)})"
    expr = f"if(gte(t,{pts[-1]['t']}),{pts[-1]['x']},{tree(0, len(segs_xy))})" if segs_xy else str(pts[0]["x"])
    vf = f"[0:v]crop=608:1080:'{expr}':0,format=yuv420p,scale=1080:1920:flags=bicubic,setsar=1[base]"
elif mode == "center":
    vf = "[0:v]crop=608:1080:656:0,format=yuv420p,scale=1080:1920:flags=bicubic,setsar=1[base]"
else:  # blur: весь кадр в середине, фон — тот же кадр, размытый
    vf = ("[0:v]format=yuv420p,split[a][b];[a]scale=1080:1920:force_original_aspect_ratio=increase,crop=1080:1920,boxblur=30:2[bg];"
          "[b]scale=1080:-2[fg];[bg][fg]overlay=0:(H-h)/2,setsar=1[base]")
ass_path = (base + ".ass").replace(":", r"\:")
if logo:
    vf += f";[1:v]scale=200:-1,format=rgba,colorchannelmixer=aa=0.85[lg];[base][lg]overlay=W-w-50:60[withlogo];[withlogo]ass='{ass_path}'[v]"
else:
    vf += f";[base]ass='{ass_path}'[v]"

cmd = ["/usr/bin/time", "-f", "%e %M", "nice", "-n", "19", "ionice", "-c3",
       "ffmpeg", "-v", "error", "-y", "-threads", "1", "-filter_threads", "1", "-filter_complex_threads", "1", "-ss", str(start), "-t", str(dur), "-i", video]
if logo: cmd += ["-i", logo]
cmd += ["-filter_complex", vf, "-map", "[v]", "-map", "0:a", "-c:v", "libx264", "-preset", "veryfast", "-crf", "22", "-threads", "1", "-x264-params", "rc-lookahead=10",
        "-pix_fmt", "yuv420p", "-c:a", "aac", "-b:a", "128k", "-movflags", "+faststart", out]
t0 = time.time()
r = subprocess.run(cmd, capture_output=True, text=True)
if r.returncode:
    print(r.stderr[-2000:]); sys.exit(1)
wall, peak = r.stderr.strip().splitlines()[-1].split()
subprocess.run(["ffmpeg", "-v", "error", "-y", "-threads", "1", "-filter_threads", "1", "-filter_complex_threads", "1", "-ss", "1.2", "-i", out, "-frames:v", "1", "-q:v", "3", base + "-cover.jpg"])
print(json.dumps({"clip": int(n), "mode": mode, "dur": dur, "render_s": float(wall), "peak_mb": round(int(peak) / 1024),
                  "size_mb": round(os.path.getsize(out) / 1e6, 1), "groups": len(groups), "words": len(words)}, ensure_ascii=False))
