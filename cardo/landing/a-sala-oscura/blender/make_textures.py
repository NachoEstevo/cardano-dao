# Produce engraving, metal, roughness and normal maps from the procedural card.
import numpy as np
from PIL import Image, ImageDraw, ImageFont, ImageFilter
import sys, os
out = sys.argv[1] if len(sys.argv) > 1 else os.path.join(os.path.dirname(__file__), 'tex')
os.makedirs(out, exist_ok=True)
W, H = 2048, 1292            # aspect ratio ID-1 (85.6 x 53.98)
S = W / 85.6                 # px por mm
rng = np.random.default_rng(7)

# engraving mask
m = Image.new('L', (W, H), 0)
d = ImageDraw.Draw(m)
def mm(v): return int(round(v * S))
# Card outline with an interruption and a stop mark.
ox, oy, k = mm(7), mm(6.5), S * 11 / 64
lw = max(2, int(5 * k))
def P(x, y): return (ox + x * k, oy + y * k)
d.rounded_rectangle([P(6, 14), P(58, 50)], radius=int(7 * k), outline=255, width=lw)
# gap in the lower edge
d.rectangle([P(39.2, 46), P(49.8, 54)], fill=0)
d.rectangle([P(42, 43), P(47, 57)], fill=255)
# Use the font bundled with Pillow. The digits are fictional.
f = ImageFont.load_default(size=mm(3.6))
for i in range(4):
    x, y, r = mm(7.8 + i * 1.85), mm(46.6), mm(0.45)
    d.ellipse((x - r, y - r, x + r, y + r), fill=255)
d.text((mm(15.8), mm(44.6)), '4242', font=f, fill=255)
fw = ImageFont.load_default(size=mm(3.1))
d.text((mm(78.2), mm(8.2)), 'CARDO', anchor='ra', font=fw, fill=255, stroke_width=1)
mask = np.asarray(m.filter(ImageFilter.GaussianBlur(1.2)), dtype=np.float32) / 255

# Horizontal grain with noise per row
rows = rng.normal(0, 1, (H, 1)).astype(np.float32)
fine = rng.normal(0, 1, (H, W)).astype(np.float32)
fine = np.asarray(Image.fromarray(((fine * 0.5 + 0.5).clip(0, 1) * 255).astype(np.uint8)).filter(ImageFilter.BoxBlur(0)).resize((W // 16, H), Image.BILINEAR).resize((W, H), Image.BILINEAR), dtype=np.float32) / 255 - 0.5
brush = rows * 0.35 + fine * 1.4
brush = (brush - brush.min()) / (brush.max() - brush.min())

# Warm titanium with darker, matte lettering
base = np.array([0.64, 0.63, 0.61], np.float32)
col = base[None, None, :] * (0.94 + 0.08 * brush[..., None])
col = col * (1 - mask[..., None]) + np.array([0.20, 0.20, 0.205], np.float32) * mask[..., None]
Image.fromarray((np.clip(col, 0, 1) ** (1 / 2.2) * 255).astype(np.uint8)).save(os.path.join(out, 'card_basecolor.png'))

# Roughness and metallic channels
rough = 0.26 + 0.10 * brush
rough = rough * (1 - mask) + 0.62 * mask
metal = 1.0 - 0.35 * mask
mr = np.zeros((H, W, 3), np.float32)
mr[..., 1] = rough; mr[..., 2] = metal
Image.fromarray((mr * 255).astype(np.uint8)).save(os.path.join(out, 'card_metalrough.png'))

# Normal from grooves and recessed lettering
h = brush * 0.6 - mask * 3.0
gy, gx = np.gradient(h)
nx, ny, nz = -gx * 1.5, gy * 1.5, np.ones_like(h)
n = np.stack([nx, ny, nz], -1)
n /= np.linalg.norm(n, axis=-1, keepdims=True)
Image.fromarray(((n * 0.5 + 0.5) * 255).astype(np.uint8)).save(os.path.join(out, 'card_normal.png'))
# The GLB uses JPEG for its color and roughness maps.
for name in ('card_basecolor', 'card_metalrough'):
    Image.open(os.path.join(out, name + '.png')).convert('RGB').save(os.path.join(out, name + '.jpg'), quality=90)
print('ok', W, H)
