# Cardo studio. A fictional card on basalt.
# blender -b -P build_scene.py -- <test|full|hero|clip>
# Each scene unit is 10 cm.
import bpy, bmesh, math, os, sys
from mathutils import Vector, noise, Euler

HERE = os.path.dirname(os.path.abspath(__file__))
TEX = os.path.join(HERE, 'tex')
MODE = sys.argv[sys.argv.index('--') + 1] if '--' in sys.argv else 'test'
OUT_MEDIA = os.path.join(HERE, 'renders')
if MODE not in ('test', 'full', 'hero', 'clip'):
    raise ValueError('Choose test, full, hero or clip')
os.makedirs(OUT_MEDIA, exist_ok=True)

bpy.ops.wm.read_factory_settings(use_empty=True)
scene = bpy.context.scene

# ---------- materials ----------
def img(name, noncolor=False):
    im = bpy.data.images.load(os.path.join(TEX, name))
    if noncolor:
        im.colorspace_settings.name = 'Non-Color'
    return im

def card_face_material():
    m = bpy.data.materials.new('Cardo brushed titanium')
    m.use_nodes = True
    nt = m.node_tree; N = nt.nodes; L = nt.links
    bsdf = N['Principled BSDF']
    tc = N.new('ShaderNodeTexImage'); tc.image = img('card_basecolor.jpg')
    tm = N.new('ShaderNodeTexImage'); tm.image = img('card_metalrough.jpg', True)
    tn = N.new('ShaderNodeTexImage'); tn.image = img('card_normal.png', True)
    sep = N.new('ShaderNodeSeparateColor')
    nm = N.new('ShaderNodeNormalMap'); nm.inputs['Strength'].default_value = 0.6
    L.new(tc.outputs['Color'], bsdf.inputs['Base Color'])
    L.new(tm.outputs['Color'], sep.inputs['Color'])
    L.new(sep.outputs['Green'], bsdf.inputs['Roughness'])
    L.new(sep.outputs['Blue'], bsdf.inputs['Metallic'])
    L.new(tn.outputs['Color'], nm.inputs['Color'])
    L.new(nm.outputs['Normal'], bsdf.inputs['Normal'])
    if 'Anisotropic' in bsdf.inputs:
        bsdf.inputs['Anisotropic'].default_value = 0.5
        tg = N.new('ShaderNodeTangent'); tg.direction_type = 'UV_MAP'; tg.uv_map = 'UVMap'
        L.new(tg.outputs['Tangent'], bsdf.inputs['Tangent'])
    return m

def card_edge_material():
    m = bpy.data.materials.new('Cardo polished edge')
    m.use_nodes = True
    b = m.node_tree.nodes['Principled BSDF']
    b.inputs['Base Color'].default_value = (0.70, 0.68, 0.64, 1)
    b.inputs['Metallic'].default_value = 1.0
    b.inputs['Roughness'].default_value = 0.07
    return m

def stone_material():
    m = bpy.data.materials.new('Basalt')
    m.use_nodes = True
    nt = m.node_tree; N = nt.nodes; L = nt.links
    b = N['Principled BSDF']
    t = N.new('ShaderNodeTexImage')
    t.image = img('basalt.jpg')
    mx = N.new('ShaderNodeMix'); mx.data_type = 'RGBA'; mx.blend_type = 'MULTIPLY'
    mx.inputs['Factor'].default_value = 1.0
    mx.inputs[7].default_value = (0.07, 0.07, 0.075, 1)
    L.new(t.outputs['Color'], mx.inputs[6])
    L.new(mx.outputs[2], b.inputs['Base Color'])
    bump = N.new('ShaderNodeBump'); bump.inputs['Strength'].default_value = 0.55; bump.inputs['Distance'].default_value = 0.02
    L.new(t.outputs['Color'], bump.inputs['Height'])
    L.new(bump.outputs['Normal'], b.inputs['Normal'])
    b.inputs['Roughness'].default_value = 0.7
    b.inputs['Metallic'].default_value = 0.0
    return m

# ---------- card ----------
CW, CH, CT = 0.856, 0.5398, 0.0085
def build_card():
    me = bpy.data.meshes.new('Card')
    bm = bmesh.new()
    bmesh.ops.create_cube(bm, size=1.0)
    for v in bm.verts:
        v.co.x *= CW; v.co.y *= CH; v.co.z *= CT
    vert_edges = [e for e in bm.edges if abs(e.verts[0].co.z - e.verts[1].co.z) > 1e-6]
    bmesh.ops.bevel(bm, geom=vert_edges, offset=0.0318, segments=12, affect='EDGES', profile=0.5)
    rim = [e for e in bm.edges if abs(e.verts[0].co.z - e.verts[1].co.z) < 1e-6 and abs(abs(e.verts[0].co.z) - CT / 2) < 1e-6]
    bmesh.ops.bevel(bm, geom=rim, offset=0.0016, segments=3, affect='EDGES', profile=0.5)
    uv = bm.loops.layers.uv.new('UVMap')
    for f in bm.faces:
        f.smooth = True
        top = f.normal.z > 0.99; bottom = f.normal.z < -0.99
        f.material_index = 0 if (top or bottom) else 1
        for l in f.loops:
            u = (l.vert.co.x + CW / 2) / CW
            v = (l.vert.co.y + CH / 2) / CH
            l[uv].uv = (1 - u if bottom else u, v)
    bm.to_mesh(me); bm.free()
    ob = bpy.data.objects.new('Card', me)
    scene.collection.objects.link(ob)
    me.materials.append(card_face_material())
    me.materials.append(card_edge_material())
    # smooth the edges
    mod = ob.modifiers.new('ws', 'WEIGHTED_NORMAL'); mod.keep_sharp = True
    return ob

# ---------- stone ----------
def build_stone():
    bpy.ops.mesh.primitive_ico_sphere_add(subdivisions=6, radius=1.0)
    ob = bpy.context.active_object; ob.name = 'Stone'
    me = ob.data
    top = 0.0
    for v in me.vertices:
        p = v.co.copy()
        n = p.normalized()
        d = noise.fractal(p * 1.6 + Vector((3.1, 1.7, 0.4)), 0.8, 2.1, 6) * 0.16
        d += noise.noise(p * 5.0) * 0.025
        p = p + n * d
        p.x *= 1.05; p.y *= 0.74; p.z *= 0.36
        v.co = p
    zs = sorted(v.co.z for v in me.vertices)
    top = zs[int(len(zs) * 0.86)]
    for v in me.vertices:
        if v.co.z > top - 0.03:
            # nearly flat basalt with a slight ripple
            v.co.z = min(v.co.z, top) - 0.0 + noise.noise(v.co * 9.0) * 0.0015 - 0.0015
    zmin = min(v.co.z for v in me.vertices)
    for v in me.vertices:
        v.co.z -= zmin
    top -= zmin
    bpy.ops.object.shade_smooth()
    dec = ob.modifiers.new('dec', 'DECIMATE'); dec.ratio = 0.6
    bpy.ops.object.modifier_apply(modifier='dec')
    bpy.ops.object.mode_set(mode='EDIT')
    bpy.ops.mesh.select_all(action='SELECT')
    bpy.ops.uv.smart_project(angle_limit=math.radians(66), island_margin=0.01)
    bpy.ops.object.mode_set(mode='OBJECT')
    me.materials.append(stone_material())
    return ob, top

card = build_card()
stone, top = build_stone()
card.location = (0.06, 0.02, top + CT / 2 + 0.0015)
card.rotation_euler = Euler((0, 0, math.radians(-14)))
bpy.context.view_layer.update()
W = card.matrix_world
def cw(x, y, z=CT / 2):
    return W @ Vector((x, y, z))

# shadow catcher
bpy.ops.mesh.primitive_plane_add(size=30)
ground = bpy.context.active_object; ground.name = 'Ground'
ground.is_shadow_catcher = True

# ---------- light ----------
def area(name, loc, target, size, power, color, spread=None):
    l = bpy.data.lights.new(name, 'AREA'); l.size = size; l.energy = power; l.color = color
    if spread: l.spread = math.radians(spread)
    o = bpy.data.objects.new(name, l); scene.collection.objects.link(o)
    o.location = loc
    o.rotation_euler = (Vector(target) - Vector(loc)).to_track_quat('-Z', 'Y').to_euler()
    return o
tgt = (0.06, 0.02, top)
area('Key', (-0.7, 0.45, 2.2), tgt, 0.6, 42, (1.0, 0.84, 0.66), spread=17)
area('Rim', (1.6, 1.5, 0.7), tgt, 0.5, 12, (0.80, 0.86, 1.0), spread=40)
# long strip reflected in the titanium
area('Strip', (0.1, -1.4, 1.9), tgt, 0.25, 12, (1.0, 0.95, 0.88), spread=40)

world = bpy.data.worlds.new('W'); scene.world = world
world.use_nodes = True
world.node_tree.nodes['Background'].inputs['Color'].default_value = (0.006, 0.006, 0.007, 1)
world.node_tree.nodes['Background'].inputs['Strength'].default_value = 1.0

# ---------- cameras ----------
def cam(name, loc, target, lens, dof=None):
    c = bpy.data.cameras.new(name); c.lens = lens; c.sensor_width = 36
    o = bpy.data.objects.new(name, c); scene.collection.objects.link(o)
    o.location = loc
    o.rotation_euler = (Vector(target) - Vector(loc)).to_track_quat('-Z', 'Y').to_euler()
    if dof:
        c.dof.use_dof = True; c.dof.focus_distance = (Vector(target) - Vector(loc)).length; c.dof.aperture_fstop = dof
    return o
ct = Vector(tgt)
shots = {
    'hero':  cam('HeroCam', (-0.38, -1.30, 1.38), (0.07, 0.03, top - 0.02), 60),
    'macro': cam('MacroCam', cw(-0.05, -0.30, 0.20), cw(-0.27, 0.13), 100, dof=2.0),
    'top':   cam('TopCam', (0.06, -0.30, top + 1.65), (0.06, 0.02, top), 62),
    'edge':  cam('EdgeCam', cw(1.45, -1.05, 0.05), cw(0.05, 0.0), 90, dof=5.6),
}

# ---------- render ----------
scene.render.engine = 'CYCLES'
prefs = bpy.context.preferences.addons['cycles'].preferences
try:
    prefs.compute_device_type = 'OPTIX'; prefs.get_devices()
    for d in prefs.devices: d.use = True
    scene.cycles.device = 'GPU'
except Exception as e:
    print('GPU unavailable', e)
scene.cycles.use_denoising = True
scene.render.film_transparent = True
scene.view_settings.view_transform = 'AgX'
try:
    scene.view_settings.look = 'AgX - Medium High Contrast'
except Exception as e:
    print('look', e)
scene.render.image_settings.file_format = 'PNG'
scene.render.image_settings.color_mode = 'RGBA'

EXPOSURE = {'hero': 0.1, 'macro': -0.35, 'top': -1.9, 'edge': -1.4}
def render(name, w, h, samples):
    scene.camera = shots[name]
    scene.view_settings.exposure = EXPOSURE[name]
    scene.render.resolution_x = w; scene.render.resolution_y = h
    scene.cycles.samples = samples
    path = os.path.join(OUT_MEDIA if MODE == 'full' else HERE, f'render-{name}.png' if MODE == 'full' else f'test-{name}.png')
    scene.render.filepath = path
    bpy.ops.render.render(write_still=True)
    print('RENDER', path)

# Match the vertical field of the browser camera
shots['hero'].data.sensor_fit = 'VERTICAL'; shots['hero'].data.sensor_height = 27.0

def export_glb():
    bpy.ops.object.select_all(action='DESELECT')
    for o in (card, stone, shots['hero']):
        o.select_set(True)
    bpy.context.view_layer.objects.active = card
    bpy.ops.export_scene.gltf(filepath=os.path.join(OUT_MEDIA, 'cardo-card.glb'),
                              export_format='GLB', use_selection=True, export_cameras=True,
                              export_apply=True, export_image_format='AUTO', export_yup=True)
    print('GLB ok')

if MODE == 'clip':
    # 4-second loop with one full orbit around the engraving
    key = bpy.data.objects['Key']
    c = Vector(tgt); r0 = (key.location - c)
    scene.render.film_transparent = False
    scene.camera = shots['macro']; scene.view_settings.exposure = EXPOSURE['macro']
    scene.render.resolution_x = 1280; scene.render.resolution_y = 960; scene.cycles.samples = 40
    scene.render.image_settings.color_mode = 'RGB'
    os.makedirs(os.path.join(HERE, 'clip'), exist_ok=True)
    N = 96
    for f in range(N):
        a = 2 * math.pi * f / N
        x = r0.x * math.cos(a) - r0.y * math.sin(a); y = r0.x * math.sin(a) + r0.y * math.cos(a)
        key.location = c + Vector((x, y, r0.z))
        key.rotation_euler = (c - key.location).to_track_quat('-Z', 'Y').to_euler()
        scene.render.filepath = os.path.join(HERE, 'clip', f'{f:04d}.png')
        if os.path.exists(scene.render.filepath): continue   # resume incomplete renders
        bpy.ops.render.render(write_still=True)
    print('CLIP ok')
elif MODE == 'hero':
    for name, (w, h) in {'hero-wide': (2400, 1200), 'hero-tall': (1200, 1000)}.items():
        scene.camera = shots['hero']; scene.view_settings.exposure = EXPOSURE['hero']
        # keep a constant width on a narrow display
        cd = shots['hero'].data
        if w / h < 2:
            cd.sensor_fit = 'HORIZONTAL'; cd.sensor_width = 54.0
        else:
            cd.sensor_fit = 'VERTICAL'; cd.sensor_height = 27.0
        scene.render.resolution_x = w; scene.render.resolution_y = h; scene.cycles.samples = 256
        scene.render.filepath = os.path.join(OUT_MEDIA, f'render-{name}.png')
        bpy.ops.render.render(write_still=True); print('RENDER', name)
    shots['hero'].data.sensor_fit = 'VERTICAL'; shots['hero'].data.sensor_height = 27.0
    bpy.ops.wm.save_as_mainfile(filepath=os.path.join(HERE, 'cardo-card.blend'))
    export_glb()
elif MODE == 'test':
    for n in ('hero', 'macro', 'top', 'edge'):
        render(n, 640, 480, 48)
else:
    for n in ('macro', 'top', 'edge'):
        render(n, 2000, 1500, 256)
    bpy.ops.wm.save_as_mainfile(filepath=os.path.join(HERE, 'cardo-card.blend'))
    export_glb()
