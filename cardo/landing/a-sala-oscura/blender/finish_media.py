# Composite the studio on dark paper and apply the vignette in linear color.
import numpy as np, sys, os
from PIL import Image
BG = np.array([13, 13, 14], np.float32) / 255
src_dir, media = sys.argv[1], sys.argv[2]   # input and output directories
os.makedirs(media, exist_ok=True)
def vignette(w, h, strength, r0=0.30, r1=0.98):
    y, x = np.mgrid[0:h, 0:w].astype(np.float32)
    nx, ny = (x / w - 0.5) * 2, (y / h - 0.5) * 2
    d = np.sqrt(nx ** 2 + (ny * 0.92) ** 2)
    t = np.clip((d - r0) / (r1 - r0), 0, 1)
    fade = t * t * (3 - 2 * t)              # fade to zero at the edges
    return np.clip(1 - strength * fade, 0, 1)
def finish(src, dst, strength=1.0, size=None, gain=1.0, r0=0.30, r1=0.98):
    im = Image.open(os.path.join(src_dir, src)).convert('RGBA')
    if size: im = im.resize(size, Image.LANCZOS)
    a = np.asarray(im, np.float32) / 255
    rgb, al = a[..., :3], a[..., 3:4]
    lin = lambda c: np.where(c <= 0.04045, c / 12.92, ((c + 0.055) / 1.055) ** 2.4)
    srgb = lambda c: np.where(c <= 0.0031308, c * 12.92, 1.055 * np.power(np.clip(c, 0, None), 1 / 2.4) - 0.055)
    out = lin(rgb) * gain * al + lin(BG) * (1 - al)
    v = vignette(out.shape[1], out.shape[0], strength, r0, r1)[..., None]
    out = out * v + lin(BG) * (1 - v)
    Image.fromarray((np.clip(srgb(out), 0, 1) * 255).astype(np.uint8)).save(os.path.join(media, dst), 'WEBP', quality=86, method=6)
    print(dst)
finish('render-hero-wide.png', 'hero-wide.webp', 1.0, r0=0.18, r1=0.82)   # fade the stone early to avoid a halo
finish('render-hero-tall.png', 'hero-tall.webp', 1.0, r0=0.18, r1=0.86)
finish('render-top.png', 'render-top.webp', 0.8, (1600, 1200), gain=0.55)   # preserve highlights
finish('render-edge.png', 'render-edge.webp', 0.6, (1600, 1200))
im = Image.open(os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', 'assets', 'gen', 'stone-raking-light.png')).convert('RGB')
im.save(os.path.join(media, 'stone-raking.webp'), 'WEBP', quality=84, method=6); print('stone-raking.webp')
