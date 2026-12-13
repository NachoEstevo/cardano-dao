# Cardo landing

Use Node.js 22.13 or later in this folder. Run `npm ci --ignore-scripts` and then run

    npm run build
    npm run preview

The standalone site serves its fonts, valley artwork and interactive titanium card locally.
The standalone build uses relative assets and links to the repository for setup.
Run `node --test test/site.test.js` after the build to check the site under a URL prefix.
The local presenter connects to the card app on your computer. The [VPS image](../../deploy/README.md)
runs `npm run build:hosted` for a dedicated origin with the app at `/app` and the read-only cost preview at `/preview/`.
The secondary subscription example uses fictitious merchants. Choose two months and advance twice to see the second renewal declined.

The team created the three valley illustrations with ImageGen. The card uses a canvas texture and CSS transforms.
Use the arrow keys to rotate the card. Reduced motion keeps it still.
The [Chivo](public/fonts/OFL-Chivo.txt) and [Newsreader](public/fonts/OFL-Newsreader.txt) font licenses and the [Phosphor butterfly notice](public/brand/PHOSPHOR-LICENSE.txt) accompany the files.

## Illustration sources

[Palak’s landscape](https://x.com/Palakonweb/status/2131306647515730258) inspired the print texture, butterflies and type behind the ridge. [The earlier mountain study](https://x.com/maanuhsea/status/2131501719515480475) informed the camera move. The team created the illustrated Andean valley for Cardo. The UI, typography and moving card are separate layers.

| Frame | Design source | Browser asset |
| --- | --- | --- |
| Wide | [Landscape](assets/gen/valle.png) | [Wide valley](public/media/valle.webp) |
| Square or tablet | [Tablet](assets/gen/valle-tablet.png) | [Tablet valley](public/media/valle-tablet.webp) |
| Narrow | [Portrait](assets/gen/valle-portrait.png) | [Portrait valley](public/media/valle-portrait.webp) |

The [ascent](assets/gen/ascent.png), [basalt](assets/gen/basalt-texture.png) and [raking light](assets/gen/stone-raking-light.png) are additional generated studies. The [symbol](public/brand/cardo-symbol.svg) follows the team's card-outline motif. The [four-second close-up](public/media/macro-loop.mp4) shows that symbol. None of these studies is required to render the valley.

The foreground cutout in [ascent.js](public/ascent.js) samples the flowers. After changing an illustration inspect all three screen shapes, the skyline mask and the transition back up the page. Check keyboard navigation, skip, slow loads and reduced motion.

## Optional studio sources

The earlier Cycles scene is a separate design study. Use Pillow with FreeType support and `ImageFont.load_default(size=…)`, NumPy, Blender 5.2 and FFmpeg. The procedural engraving uses Pillow's bundled typeface. No external font or saved Blender scene is required. Run these commands from this directory, in order, for a full rebuild of the study.

```sh
python blender/make_textures.py
blender -b --factory-startup --python-exit-code 1 -P blender/build_scene.py -- test
blender -b --factory-startup --python-exit-code 1 -P blender/build_scene.py -- full
blender -b --factory-startup --python-exit-code 1 -P blender/build_scene.py -- hero
python blender/finish_media.py blender/renders blender/renders
blender -b -Y blender/cardo-card.blend --python-exit-code 1 -P blender/render_front.py -- blender/renders/titanium.webp
blender -b --factory-startup --python-exit-code 1 -P blender/build_scene.py -- clip
python blender/finish_clip.py
```

[The optional light overlay](src/hero3d.js) accepts a stage with a canvas and the URL of a generated `cardo-card.glb`. It uses the same camera as the studio. The outputs stay in `blender/`. Review the lettering, paths and material names before sharing any render. The live site builds with none of these tools.
