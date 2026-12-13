# From 96 studio frames, encode a silent loop and its matching poster.
import os, subprocess

HERE = os.path.dirname(os.path.abspath(__file__))
FRAMES = os.path.join(HERE, 'clip', '%04d.png')
MEDIA = os.path.join(HERE, 'renders')
os.makedirs(MEDIA, exist_ok=True)
LIFT = "lutrgb=r='13+val*242/255':g='13+val*242/255':b='14+val*241/255'"

subprocess.run(['ffmpeg', '-y', '-loglevel', 'error', '-framerate', '24', '-i', FRAMES,
                '-vf', LIFT + ',format=yuv420p', '-c:v', 'libx264', '-crf', '24', '-preset', 'slow',
                '-movflags', '+faststart', '-an', os.path.join(MEDIA, 'macro-loop.mp4')], check=True)
subprocess.run(['ffmpeg', '-y', '-loglevel', 'error', '-i', FRAMES.replace('%04d', '0000'),
                '-vf', LIFT, '-q:v', '3', os.path.join(MEDIA, 'macro-loop-poster.jpg')], check=True)
print('Wrote macro-loop.mp4 and macro-loop-poster.jpg')
