// Optional studio overlay. The baked hero provides the basalt and shadow.
// Match the GLB camera and use screen blending for the moving specular light.
import {
  WebGLRenderer, Scene, PerspectiveCamera, SpotLight, Vector3, Color,
  MeshPhysicalMaterial, MeshBasicMaterial, AgXToneMapping, SRGBColorSpace, MathUtils,
} from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';

const LENS = 60;                                // mm, matching HeroCam in blender/build_scene.py
const VFOV = 2 * Math.atan(13.5 / LENS);        // 27 mm vertical sensor
const TAN_H = Math.tan(VFOV / 2) * 2;           // constant width on narrow screens

export async function startHero(stage, modelURL) {
  const canvas = stage.querySelector('canvas');
  const renderer = new WebGLRenderer({ canvas, antialias: true, alpha: true, premultipliedAlpha: true });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
  renderer.setClearColor(0x000000, 1);
  renderer.toneMapping = AgXToneMapping;
  renderer.toneMappingExposure = 1.05;
  renderer.outputColorSpace = SRGBColorSpace;

  const scene = new Scene();
  scene.background = new Color(0x000000);

  const gltf = await new GLTFLoader().loadAsync(modelURL);
  const root = gltf.scene;
  scene.add(root);

  root.traverse((o) => {
    if (!o.isMesh) return;
    const m = o.material;
    if (m.name?.includes('Basalt')) {
      o.visible = false;                         // stone is baked into the image
    } else if (m.name?.includes('brushed')) {
      // Specular layer only. The roughness map supplies the grain.
      o.material = new MeshPhysicalMaterial({
        color: 0xf3e7d6, normalMap: m.normalMap, roughnessMap: m.roughnessMap,
        metalness: 1, roughness: 0.85, anisotropy: 0.75, anisotropyRotation: 0,
      });
      o.material.normalScale.set(0.6, 0.6);
    } else {
      o.material = new MeshBasicMaterial({ color: 0x000000 });   // keep the original edge
    }
  });

  const camNode = root.getObjectByProperty('isCamera', true);
  const camera = new PerspectiveCamera(MathUtils.radToDeg(VFOV), 2, 0.05, 50);
  camNode.getWorldPosition(camera.position);
  camNode.getWorldQuaternion(camera.quaternion);

  // Map Blender Z up to Three Y up
  const target = new Vector3(0.06, 0.45, -0.02);
  const key = new SpotLight(0xffd8a8, 16, 8, MathUtils.degToRad(16), 0.9, 1.6);
  key.position.set(-0.7, 2.2, -0.45);
  key.target.position.copy(target);
  scene.add(key, key.target);
  const strip = new SpotLight(0xfff1e0, 2.5, 6, MathUtils.degToRad(24), 0.9, 1.6);
  strip.position.set(0.1, 1.9, 1.4);
  strip.target.position.copy(target);
  scene.add(strip, strip.target);

  const keyBase = key.position.clone();
  const stripBase = strip.position.clone();
  const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  const pointer = { x: 0, tx: 0 };

  function size() {
    const w = stage.clientWidth, h = stage.clientHeight;
    if (!w || !h) return;
    renderer.setSize(w, h, false);
    const a = w / h;
    camera.aspect = a;
    camera.fov = a >= 2 ? MathUtils.radToDeg(VFOV) : MathUtils.radToDeg(2 * Math.atan(TAN_H / a));
    camera.updateProjectionMatrix();
    if (reduce) renderer.render(scene, camera);
  }
  size();
  new ResizeObserver(size).observe(stage);

  // Keep the camera aligned as the pointer moves the lamp
  stage.addEventListener('pointermove', (e) => {
    const r = stage.getBoundingClientRect();
    pointer.tx = ((e.clientX - r.left) / r.width - 0.5) * 2;
  });
  stage.addEventListener('pointerleave', () => { pointer.tx = 0; });

  let visible = true;
  new IntersectionObserver(([e]) => { visible = e.isIntersecting; if (visible) loop(); }).observe(stage);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) loop(); });

  const t0 = performance.now();
  let running = false;
  const rot = (v, ang) => [v.x * Math.cos(ang) - v.z * Math.sin(ang), v.y, v.x * Math.sin(ang) + v.z * Math.cos(ang)];
  function frame(now) {
    const t = (now - t0) / 1000;
    pointer.x += (pointer.tx - pointer.x) * 0.04;
    const a = reduce ? 0 : Math.sin(t * 0.18) * 0.5 + pointer.x * 0.35;
    key.position.set(...rot(keyBase, a));
    strip.position.set(...rot(stripBase, -a * 0.6));
    renderer.render(scene, camera);
  }
  function loop() {
    if (running || reduce) return;
    running = true;
    const tick = (now) => {
      if (!visible || document.hidden) { running = false; return; }
      frame(now);
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  }
  frame(performance.now());
  stage.classList.add('is-live');
  loop();
}
