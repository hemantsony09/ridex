// The RIDEX mark as a real place: road B bridges road A, a car drives one and a
// motorcycle the other, and scrolling flies the camera until it reads as the logo.
import {
  WebGLRenderer, Scene, PerspectiveCamera, Group, Mesh, MeshStandardMaterial, MeshBasicMaterial,
  BufferGeometry, Float32BufferAttribute, BoxGeometry, CylinderGeometry, TorusGeometry, SphereGeometry,
  CircleGeometry, ExtrudeGeometry, Shape, HemisphereLight, DirectionalLight, Fog, Color, CubicBezierCurve3,
  Vector3, DoubleSide,
} from 'three';

const BG = new Color('#0F2E27');
const GOLD = '#C9A96A';
const IVORY = '#F3EEE2';

const materials = new Map();
function mat(color) {
  if (!materials.has(color)) materials.set(color, new MeshStandardMaterial({ color, roughness: 0.45, metalness: 0.15 }));
  return materials.get(color);
}
function add(parent, geometry, color, x = 0, y = 0, z = 0) {
  const mesh = new Mesh(geometry, typeof color === 'string' ? mat(color) : color);
  mesh.position.set(x, y, z);
  parent.add(mesh);
  return mesh;
}

// Logo units / 10. SVG y becomes world z. `side` is 1 for road A, -1 for road B.
// The path runs far past the logo so vehicles come from and leave into the haze.
function roadPath(side, lift) {
  const curve = new CubicBezierCurve3(
    new Vector3(4.2 * side, 0, -5.2), new Vector3(4.2 * side, 0, -1),
    new Vector3(-4.2 * side, 0, 1), new Vector3(-4.2 * side, 0, 5.2),
  );
  const points = [];
  for (let z = -26; z < -5.2; z += 0.5) points.push(new Vector3(4.2 * side, 0, z));
  for (let i = 0; i <= 120; i++) {
    const p = curve.getPoint(i / 120);
    // Only road B bridges: a smooth hump over the crossing.
    p.y = lift * Math.exp(-((p.x * p.x + p.z * p.z) / 5));
    points.push(p);
  }
  for (let z = 5.7; z <= 26; z += 0.5) points.push(new Vector3(-4.2 * side, 0, z));

  const lengths = [0];
  for (let i = 1; i < points.length; i++) lengths.push(lengths[i - 1] + points[i].distanceTo(points[i - 1]));
  const total = lengths[lengths.length - 1];
  // Position and heading at distance d along the road.
  const at = (d, position, ahead) => {
    let i = 1;
    while (i < points.length - 1 && lengths[i] < d) i++;
    const t = (d - lengths[i - 1]) / (lengths[i] - lengths[i - 1]);
    position.lerpVectors(points[i - 1], points[i], t);
    ahead.subVectors(points[i], points[i - 1]).normalize();
  };
  return { points, lengths, total, at };
}

// A flat ribbon along the path, fading into the background beyond the logo.
function ribbon(scene, path, width, color, y, { from = 0, dashed = false, offset = 0 } = {}) {
  const positions = [];
  const colors = [];
  const base = new Color(color);
  const c = new Color();
  const side = new Vector3();
  const edge = (i) => {
    const prev = path.points[Math.max(i - 1, 0)];
    const next = path.points[Math.min(i + 1, path.points.length - 1)];
    side.set(next.z - prev.z, 0, prev.x - next.x).normalize();
    const p = path.points[i];
    const fade = Math.min(Math.max((Math.abs(p.z) - 5.2) / 11, from), 1);
    c.copy(base).lerp(BG, fade);
    return [
      [p.x + side.x * (offset - width / 2), p.y + y, p.z + side.z * (offset - width / 2)],
      [p.x + side.x * (offset + width / 2), p.y + y, p.z + side.z * (offset + width / 2)],
      c.toArray(),
    ];
  };
  for (let i = 1; i < path.points.length; i++) {
    if (dashed && Math.floor(path.lengths[i] / 0.7) % 2) continue;
    const [a, b, c0] = edge(i - 1);
    const [d, e, c1] = edge(i);
    positions.push(...a, ...b, ...d, ...b, ...e, ...d);
    colors.push(...c0, ...c0, ...c1, ...c0, ...c1, ...c1);
  }
  const geometry = new BufferGeometry();
  geometry.setAttribute('position', new Float32BufferAttribute(positions, 3));
  geometry.setAttribute('color', new Float32BufferAttribute(colors, 3));
  scene.add(new Mesh(geometry, new MeshBasicMaterial({ vertexColors: true, side: DoubleSide })));
}

function shadow(parent, rx, rz) {
  const disc = add(parent, new CircleGeometry(1, 24), new MeshBasicMaterial({ color: '#06130F', transparent: true, opacity: 0.45 }), 0, 0.02, 0);
  disc.rotation.x = -Math.PI / 2;
  disc.scale.set(rx, rz, 1);
}

// Side profile extruded across the width. Vehicles face +z.
function profile(parent, points, width, color) {
  const shape = new Shape();
  shape.moveTo(...points[0]);
  for (const p of points.slice(1)) {
    if (p.length === 4) shape.quadraticCurveTo(...p);
    else shape.lineTo(...p);
  }
  const bevel = Math.min(0.07, width / 4);
  const geometry = new ExtrudeGeometry(shape, { depth: width - bevel * 2, bevelThickness: bevel, bevelSize: bevel, bevelSegments: 3, curveSegments: 10 });
  geometry.translate(0, 0, -(width - bevel * 2) / 2);
  geometry.rotateY(-Math.PI / 2);
  return add(parent, geometry, color);
}

function car() {
  const g = new Group();
  const wheels = [];
  shadow(g, 0.8, 1.5);
  // A long-bonnet coupe.
  profile(g, [[-1.3, 0.25], [1.3, 0.25], [1.42, 0.3, 1.38, 0.5], [1.2, 0.68, 0.45, 0.72], [-0.9, 0.74], [-1.38, 0.72, -1.36, 0.45], [-1.3, 0.25]], 1.1, IVORY);
  profile(g, [[-0.95, 0.72], [0.38, 0.7], [0.05, 1.14, -0.22, 1.15], [-0.55, 1.14, -0.95, 0.72]], 0.88, '#0A211C');
  profile(g, [[-0.62, 1.11], [-0.12, 1.11], [-0.35, 1.19, -0.62, 1.11]], 0.8, IVORY);
  for (const x of [-0.36, 0.36]) {
    add(g, new BoxGeometry(0.22, 0.09, 0.06), new MeshBasicMaterial({ color: '#FFF3C4' }), x, 0.5, 1.45);
    add(g, new BoxGeometry(0.3, 0.07, 0.06), new MeshBasicMaterial({ color: '#D9453B' }), x, 0.56, -1.44);
  }
  for (const x of [-0.56, 0.56]) {
    for (const z of [-0.85, 0.88]) {
      const wheel = new Group();
      wheel.position.set(x, 0.3, z);
      const tyre = add(wheel, new CylinderGeometry(0.3, 0.3, 0.2, 24), '#06130F');
      tyre.rotation.z = Math.PI / 2;
      add(wheel, new BoxGeometry(0.22, 0.34, 0.06), GOLD);
      add(wheel, new BoxGeometry(0.22, 0.06, 0.34), GOLD);
      g.add(wheel);
      wheels.push(wheel);
    }
  }
  return { group: g, wheels };
}

function motorcycle() {
  const g = new Group();
  const wheels = [];
  shadow(g, 0.4, 1.15);
  for (const z of [-0.72, 0.72]) {
    const wheel = new Group();
    wheel.position.set(0, 0.42, z);
    const tyre = add(wheel, new TorusGeometry(0.31, 0.11, 10, 24), '#06130F');
    tyre.rotation.y = Math.PI / 2;
    add(wheel, new BoxGeometry(0.06, 0.5, 0.05), GOLD);
    add(wheel, new BoxGeometry(0.06, 0.05, 0.5), GOLD);
    g.add(wheel);
    wheels.push(wheel);
  }
  // Frame, tank and seat of a classic roadster.
  profile(g, [[-0.85, 0.82], [-0.2, 0.78], [0.05, 1.08, 0.4, 0.98], [0.62, 0.86], [0.3, 0.5], [-0.3, 0.5], [-0.85, 0.82]], 0.3, GOLD);
  profile(g, [[-0.8, 0.85], [-0.12, 0.83], [-0.16, 0.92], [-0.72, 0.95]], 0.26, '#06130F');
  add(g, new BoxGeometry(0.34, 0.3, 0.4), '#A9B8B1', 0, 0.5, 0.02);
  add(g, new BoxGeometry(0.72, 0.06, 0.06), '#A9B8B1', 0, 1.2, 0.5);
  add(g, new SphereGeometry(0.12, 16, 10), new MeshBasicMaterial({ color: '#FFF3C4' }), 0, 0.98, 0.72);
  // Rider.
  const torso = add(g, new CylinderGeometry(0.17, 0.13, 0.66, 14), IVORY, 0, 1.3, -0.1);
  torso.rotation.x = 0.5;
  add(g, new SphereGeometry(0.22, 20, 14), GOLD, 0, 1.77, 0.12);
  for (const x of [-0.2, 0.2]) {
    add(g, new BoxGeometry(0.13, 0.14, 0.55), '#0A211C', x, 0.96, -0.02).rotation.x = -0.15;
    add(g, new BoxGeometry(0.12, 0.45, 0.13), '#0A211C', x, 0.72, 0.28).rotation.x = -0.35;
    add(g, new BoxGeometry(0.08, 0.08, 0.6), IVORY, x * 1.25, 1.36, 0.22).rotation.x = 0.4;
  }
  return { group: g, wheels };
}

// still: reduced motion gets one composed frame, no loop and no scroll camera.
export function start(drive, still = false) {
  const stage = drive.querySelector('.drive-art');
  // Throws when WebGL is unavailable; the caller keeps the SVG.
  const renderer = new WebGLRenderer({ antialias: true, alpha: true, powerPreference: 'low-power' });
  renderer.setPixelRatio(Math.min(devicePixelRatio, 1.75));
  const canvas = renderer.domElement;
  canvas.setAttribute('aria-hidden', 'true');

  const scene = new Scene();
  scene.fog = new Fog(BG, 34, 62);
  const camera = new PerspectiveCamera(38, 1, 0.1, 140);
  scene.add(new HemisphereLight('#F3EEE2', '#0A211C', 2.3));
  const sun = new DirectionalLight('#FFE2AE', 2.6);
  sun.position.set(-6, 9, 4);
  scene.add(sun);

  const roadA = roadPath(1, 0);
  const roadB = roadPath(-1, 1.15);
  ribbon(scene, roadA, 2.2, GOLD, 0.01);
  ribbon(scene, roadA, 0.16, '#0F2E27', 0.02, { dashed: true });
  // Road B: a dark kerb wider than the road reads as the logo's gap over road A.
  ribbon(scene, roadB, 3.2, '#0F2E27', 0.03);
  ribbon(scene, roadB, 2.2, IVORY, 0.05);
  ribbon(scene, roadB, 0.16, '#0F2E27', 0.06, { dashed: true });
  // Bridge parapets and piers.
  for (const offset of [-1.16, 1.16]) ribbon(scene, roadB, 0.09, GOLD, 0.2, { offset });
  const point = new Vector3();
  const ahead = new Vector3();
  for (const d of [-2.6, 2.6]) {
    roadB.at(roadB.total / 2 + d, point, ahead);
    add(scene, new CylinderGeometry(0.22, 0.28, point.y - 0.2, 12), '#174036', point.x, (point.y - 0.2) / 2, point.z);
  }
  // Milestones, gold capped like the ones beside Indian highways.
  for (const [x, z] of [[6.4, -3], [7.2, 4.5], [0.8, 8.5], [0.4, -8], [7, 9], [7.6, -10]]) {
    add(scene, new BoxGeometry(0.42, 0.55, 0.26), IVORY, x, 0.27, z);
    const cap = add(scene, new CylinderGeometry(0.21, 0.21, 0.26, 20, 1, false, -Math.PI / 2, Math.PI), GOLD, x, 0.55, z);
    cap.rotation.x = -Math.PI / 2;
  }

  const vehicles = [
    { ...car(), path: roadA, d: roadA.total * 0.56, speed: 2.6, spin: 0.3 },
    { ...motorcycle(), path: roadB, d: roadB.total * 0.42, speed: 3, spin: 0.42 },
  ];
  vehicles.forEach((v) => scene.add(v.group));

  // Camera keyframes, one per panel: [position, target].
  const keys = [
    [new Vector3(3, 13, 17), new Vector3(0, 0, 0)],
    [new Vector3(-9, 6, 11), new Vector3(0, 0.6, 0)],
    [new Vector3(10, 7.5, 8), new Vector3(0, 0.6, -0.5)],
    [new Vector3(0, 24, 0.1), new Vector3(0, 0, 0)],
  ];
  const position = new Vector3();
  const target = new Vector3();
  const wanted = () => {
    if (still) return 0;
    const rect = drive.getBoundingClientRect();
    const span = rect.height - innerHeight;
    return span > 0 ? Math.min(Math.max(-rect.top / span, 0), 1) * (keys.length - 1) : 0;
  };

  let progress = wanted();
  let last = 0;
  let distance = 0; // zoom factor so the whole mark fits narrow screens
  function frame(now) {
    const dt = Math.min((now - last) / 1000 || 0, 0.05);
    last = now;
    progress += (wanted() - progress) * Math.min(dt * 5, 1);
    for (const v of vehicles) {
      v.d += dt * v.speed;
      // Wrap inside the hazy stretch of road.
      if (v.d > v.path.total - 19) v.d = 19;
      v.path.at(v.d, point, ahead);
      v.group.position.copy(point);
      v.group.position.y += 0.05;
      v.group.lookAt(point.x + ahead.x, v.group.position.y + ahead.y, point.z + ahead.z);
      v.wheels.forEach((w) => w.rotateX((dt * v.speed) / v.spin));
    }
    const i = Math.min(Math.floor(progress), keys.length - 2);
    let t = progress - i;
    t = t * t * (3 - 2 * t);
    position.lerpVectors(keys[i][0], keys[i + 1][0], t);
    target.lerpVectors(keys[i][1], keys[i + 1][1], t);
    camera.position.copy(target).addScaledVector(position.sub(target), distance);
    camera.lookAt(target);
    renderer.render(scene, camera);
  }

  function resize() {
    const { clientWidth: w, clientHeight: h } = stage;
    if (!w || !h) return;
    renderer.setSize(w, h, false);
    camera.aspect = w / h;
    // Wide screens: copy sits left, so push the roads right. Narrow: copy sits low, so push them up.
    const wide = w >= 900;
    const tight = wide && w < 1300; // laptop and landscape tablet: push further from the copy
    camera.setViewOffset(w, h, wide ? -w * (tight ? 0.28 : 0.21) : 0, wide ? 0 : h * 0.19, w, h);
    distance = wide ? Math.max(tight ? 1.2 : 1, 1.45 / camera.aspect) : Math.max(1.05, 0.8 / camera.aspect);
    camera.updateProjectionMatrix();
    frame(last);
  }

  stage.append(canvas);
  new ResizeObserver(resize).observe(stage);
  drive.classList.add('is-3d');
  canvas.addEventListener('webglcontextlost', () => {
    renderer.setAnimationLoop(null);
    drive.classList.remove('is-3d');
    canvas.remove();
    drive.querySelector('.motion-toggle').hidden = true;
  });
  if (still) return;

  // Animate only while on screen and not paused (hidden tabs stop requestAnimationFrame themselves).
  const button = drive.querySelector('.motion-toggle');
  let paused = false;
  let visible = true;
  const sync = () => {
    last = 0;
    renderer.setAnimationLoop(!paused && visible ? frame : null);
  };
  new IntersectionObserver(([entry]) => { visible = entry.isIntersecting; sync(); }).observe(drive);
  button.hidden = false;
  button.addEventListener('click', () => {
    paused = !paused;
    button.setAttribute('aria-pressed', String(paused));
    button.textContent = paused ? 'Play animation' : 'Pause animation';
    sync();
  });
  sync();
}
