# 清晰度：Laplacian 方差（越大越清晰）+ mid 相对 end 的比例
import sys, glob, json, numpy as np
from PIL import Image
def sharp(f):
    im = Image.open(f).convert('L'); w, h = im.size
    a = np.asarray(im.crop((w//4, h//4, w*3//4, h*3//4)), dtype=np.float32)
    l = -4*a[1:-1,1:-1] + a[:-2,1:-1] + a[2:,1:-1] + a[1:-1,:-2] + a[1:-1,2:]
    return float(l.var())
out = {}
for f in sorted(glob.glob(sys.argv[1] + '/*.png')): out[f.split('/')[-1]] = round(sharp(f), 1)
print(json.dumps(out, indent=1))
