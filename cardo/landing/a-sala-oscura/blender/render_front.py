import bpy, math, sys
from pathlib import Path


# Render the front in memory. Preserve the original card and studio.
output = Path(sys.argv[sys.argv.index('--') + 1]).resolve()
if output.suffix.lower() != '.webp':
    raise ValueError('Pass an output path ending in .webp')
width = 1280
s=bpy.context.scene
c=bpy.data.objects['Card']
for obj in s.objects:
    obj.hide_render=obj!=c
c.location=(0,0,0)
c.rotation_euler=(0,0,0)
cam=bpy.data.objects['TopCam']
s.camera=cam
cam.location=(0,0,2)
cam.rotation_euler=(0,0,0)
cam.data.type='ORTHO'
cam.data.ortho_scale=.856
cam.data.dof.use_dof=False
m=c.data.materials[0]
nodes=m.node_tree.nodes
link=m.node_tree.links.new

def node(kind,*args):
    n=nodes.new('ShaderNode'+kind)
    for i,v in enumerate(args):
        if isinstance(v,bpy.types.NodeSocket): link(v,n.inputs[i])
        else: n.inputs[i].default_value=v
    return n

def fn(op,*args):
    n=node('Math',*args)
    n.operation=op
    return n.outputs[0]
uv=node('TexCoord').outputs['UV']
x,y,_=node('SeparateXYZ',uv).outputs

# Sample only the unmarked titanium for the variable portion of the card.
v=fn('ADD',.31,fn('ABSOLUTE',fn('SUBTRACT',y,.31)))

# Align the wordmark with the brand mark.
t=fn('MINIMUM',1,fn('MAXIMUM',0,fn('MULTIPLY',fn('SUBTRACT',x,.51),4.7)))
f=fn('MULTIPLY',fn('MULTIPLY',t,t),fn('SUBTRACT',3,fn('MULTIPLY',2,t)))
u=fn('ADD',x,fn('MULTIPLY',f,-.025))
v=fn('ADD',v,fn('MULTIPLY',fn('MULTIPLY',f,fn('MINIMUM',1,fn('MAXIMUM',0,fn('MULTIPLY',fn('SUBTRACT',y,.49),5)))),.055))
coord=node('CombineXYZ',u,fn('SUBTRACT',v,.033),0).outputs[0]
for n in nodes:
    if n.type=='TEX_IMAGE': link(coord,n.inputs['Vector'])
sh=nodes['Principled BSDF']
nm=next(n for n in nodes if n.type=='NORMAL_MAP')
nm.inputs['Strength'].default_value=.42

# Richer contrast for the engraved symbols.
ink=sh.inputs['Base Color'].links[0].from_socket
falloff=node('RGBToBW',ink).outputs[0]
paint=node('ValToRGB',falloff)
ramp=paint.color_ramp
ramp.elements[0].position=.30
ramp.elements[0].color=(.026,.027,.025,1)
ramp.elements[1].position=.66
ramp.elements[1].color=(.64,.63,.60,1)
link(paint.outputs[0],sh.inputs['Base Color'])

# Lathe cuts on the lower corner catch the key light at a different angle.
dx=fn('SUBTRACT',x,1.06)
dy=fn('MULTIPLY',fn('ADD',y,.16),.6306)
r=fn('SQRT',fn('ADD',fn('MULTIPLY',dx,dx),fn('MULTIPLY',dy,dy)))
mask=fn('SMOOTH_MIN',fn('MAXIMUM',0,fn('MULTIPLY',fn('SUBTRACT',.65,r),5.0)),1,.03)
lines=fn('SINE',fn('MULTIPLY',fn('POWER',r,1.45),450))
height=fn('MULTIPLY',fn('POWER',fn('MAXIMUM',0,lines),2.3),mask)
bump=node('Bump')
bump.inputs['Strength'].default_value=.29
bump.inputs['Distance'].default_value=.00020
link(nm.outputs[0],bump.inputs['Normal'])
link(height,bump.inputs['Height'])
link(bump.outputs[0],sh.inputs['Normal'])
rough=sh.inputs['Roughness'].links[0].from_socket
link(fn('ADD',rough,fn('MULTIPLY',height,.16)),sh.inputs['Roughness'])

# Softbox studio

def strip(name,x,y,z,width,height,angle,power,color):
    ob=s.objects[name]
    ob.hide_render=False
    ob.location=(x,y,z)
    ob.rotation_euler=(0,0,math.radians(angle))
    ob.data.shape='RECTANGLE'
    ob.data.size=width
    ob.data.size_y=height
    ob.data.energy=power
    ob.data.color=color
    ob.data.spread=math.pi
strip("Key",-.205,.045,.45,.225,1.42,-32,2.9,(1,.98,.91))
strip("Rim",.34,-.03,.43,.16,1.45,-32,1.86,(.86,.91,1))
strip("Strip",.13,.60,.49,.41,1.5,65,1.05,(1,.93,.85))
s.world.node_tree.nodes['Background'].inputs['Color'].default_value=(.05,.06,.068,1)
s.view_settings.view_transform='AgX'
s.view_settings.look='AgX - Medium High Contrast'
s.view_settings.exposure=0
s.render.engine='CYCLES'
s.cycles.device='CPU'
s.cycles.use_denoising=True
s.cycles.max_bounces=3
s.cycles.samples=60
s.render.resolution_x=width
s.render.resolution_y=round(width*.5398/.856)
s.render.resolution_percentage=100
s.render.film_transparent=True
s.render.image_settings.file_format='WEBP'
s.render.image_settings.quality=95
s.render.image_settings.color_mode='RGBA'
s.render.filepath=str(output)
bpy.ops.render.render(write_still=True)
