# 逐帧清晰度 / 参照清晰度；>=0.9 视为清晰。输出每个 LABEL-dpr-手势：首个清晰帧的时间
import sys, glob, re, json, numpy as np
from PIL import Image
def sharp(f):
    a = np.asarray(Image.open(f).convert('L'), dtype=np.float32)
    l = -4*a[1:-1,1:-1] + a[:-2,1:-1] + a[2:,1:-1] + a[1:-1,:-2] + a[1:-1,2:]
    return float(l.var())
d = sys.argv[1]; out = {}
for ref in sorted(glob.glob(d + '/*-ref.png')):
    key = ref.split('/')[-1][:-8]; rs = sharp(ref)
    seq = []
    for f in sorted(glob.glob(f'{d}/{key}-[0-9][0-9]-t*.png')):
        t = int(re.search(r'-t(\d+)\.png$', f).group(1)); seq.append((t, round(sharp(f) / max(rs, 1e-6), 2)))
    first = next((t for t, r in seq if r >= 0.9), None)
    out[key] = {'sharp_at_ms': first, 'first_frame_ratio': seq[0][1] if seq else None, 'seq': seq}
print(json.dumps(out, ensure_ascii=False))
