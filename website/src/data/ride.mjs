// The example ride behind the hero, as one closed loop: after LOOP seconds every vehicle, marker and
// figure is back at the same place and speed, so it can run for ever without a cut. Pure functions,
// shared by the build (still frame, t = 0) and the browser.
import lake from './lake-loop.json' with { type: 'json' };

export const LOOP = 72; // seconds

// ---------- the road, in units of 5 cm; `h` is the distance up it ----------
// The photograph (src/images/scene/road*.webp) is ROAD.width x ROAD.repeat units and was bent along
// this same curve, so change neither without making the picture again.
export const ROAD = { width: 2000, repeat: 1800, view: 1080 };
const LANE = 29; // India drives on the left
const VERGE = 45; // half off the tarmac, under the edge of the trees
const turn = (2 * Math.PI) / ROAD.repeat;
const roadX = (h) => 1040 - 44 * Math.sin(turn * h - 0.6) - 14 * Math.sin(2 * turn * h - 2.1);

// Position and heading `h` up the road, `side` to the left of its centre.
function onRoad(h, side) {
  const slope = (roadX(h + 1) - roadX(h - 1)) / 2;
  const norm = Math.hypot(slope, 1);
  return { x: roadX(h) - side / norm, h: h + (side * slope) / norm, angle: (Math.atan(slope) * 180) / Math.PI };
}

// ---------- who is where, when ----------
const REPEATS = 7; // pictures of road per loop: a whole number, or the loop would show
const DISTANCE = REPEATS * ROAD.repeat;
const LEAD = 770; // the host's place in the picture, from its bottom edge

const bump = (t, from, to) => (t > from && t < to ? 0.5 - 0.5 * Math.cos((2 * Math.PI * (t - from)) / (to - from)) : 0);
const ramp = (t, from, to) => { const v = Math.min(Math.max((t - from) / (to - from), 0), 1); return v * v * (3 - 2 * v); };
const STOP = [13, 15.5];
const GO = [20, 22.5];
const REJOIN = [22, 58];
const halt = (t) => ramp(t, ...STOP) - ramp(t, ...GO);

// The group rides at a steady pace and eases off while Dev, who has stopped, comes back to it.
const N = LOOP * 20;
const total = (speed) => { // distance covered by each step, from a speed that repeats every LOOP
  const sum = [0];
  for (let i = 0; i < N; i++) sum.push(sum[i] + ((speed((i * LOOP) / N) + 4 * speed(((i + 0.5) * LOOP) / N) + speed(((i + 1) * LOOP) / N)) * LOOP) / N / 6);
  return sum;
};
const easing = (t) => 1 - 0.3 * bump(t, ...REJOIN);
const cruise = DISTANCE / total(easing)[N];
const pace = (t) => cruise * easing(t);
const host = total(pace);
const lost = total((t) => pace(t) * halt(t));
const back = total((t) => bump(t, ...REJOIN));
const read = (table, t) => { const i = Math.min(Math.floor((t / LOOP) * N), N - 1); return table[i] + (table[i + 1] - table[i]) * ((t / LOOP) * N - i); };
const behind = (t) => read(lost, t) - (lost[N] / back[N]) * read(back, t);

// gap: behind the host on the road. trail: behind the host on the phone's map, which covers kilometres.
export const riders = [
  { id: 'kabir', name: 'Kabir', kind: 'car', host: true, gap: 0, trail: 0 },
  { id: 'you', name: 'You', kind: 'bike', gap: 176, trail: 33 },
  { id: 'meera', name: 'Meera', kind: 'car', gap: 344, trail: 66 },
  { id: 'dev', name: 'Dev', kind: 'bike', gap: 508, trail: 99 },
];
// Nobody holds a perfect distance or line. Whole numbers of waves, so that it repeats too.
const drift = (t, i, waves) => Math.sin(((2 * Math.PI) / LOOP) * waves * t + i * 2.1) - Math.sin(i * 2.1);

const captions = [
  [0, 'Two cars, two motorcycles, one live map.'],
  [STOP[1] - 0.5, 'Dev has stopped. Out of sight, still on the map.'],
  [GO[0] + 0.8, 'Dev sets off again. The group eases off.'],
  [REJOIN[1] - 6, 'Dev is back with the group.'],
  [LOOP - 7, 'Two cars, two motorcycles, one live map.'],
];

// ---------- the same ride on the phone: laps of the road around Kodaikanal lake ----------
const lap = [0];
lake.points.forEach(([x, y], i, all) => { const [a, b] = all[(i + 1) % all.length]; lap.push(lap[i] + Math.hypot(a - x, b - y)); });
const LAP = lap.at(-1);
function onMap(u) {
  const s = (((u % LAP) + LAP) % LAP);
  let i = 0;
  while (lap[i + 1] <= s) i++;
  const [x, y] = lake.points[i];
  const [a, b] = lake.points[(i + 1) % lake.points.length];
  const f = (s - lap[i]) / (lap[i + 1] - lap[i]);
  return { x: x + (a - x) * f, y: y + (b - y) * f };
}
const START = 230; // where on the lap the picture begins
const metres = (m) => (m < 1000 ? `${Math.max(10, Math.round(m / 10) * 10)} m` : `${(m / 1000).toFixed(1)} km`);

export function rideAt(time) {
  const t = ((time % LOOP) + LOOP) % LOOP;
  const s = read(host, t);
  const late = behind(t);
  const pins = riders.map((r) => onMap(START + ((s - (r.id === 'dev' ? late : 0)) / DISTANCE) * LAP - r.trail));
  const list = riders.map((r, i) => {
    const stopped = r.id === 'dev' ? halt(t) : 0;
    const gap = r.gap + (i ? 9 * drift(t, i, 3 + i) : 0) + (r.id === 'dev' ? late : 0);
    const place = onRoad(s + LEAD - gap, LANE + (r.kind === 'bike' ? 4 : 1.5) * drift(t, i + 1, 7 + i) * (1 - stopped) + (VERGE - LANE) * stopped);
    // Straight-line distance, as the app measures it. No destination is set, so there is no "to go".
    const away = Math.hypot(pins[i].x - pins[0].x, pins[i].y - pins[0].y) * lake.metresPerUnit;
    const status = stopped > 0.95 ? 'Stopped' : 'Driving';
    return { ...r, x: place.x, y: ROAD.view - (place.h - s), angle: place.angle, status, pin: pins[i], detail: [status, !r.host && `${metres(away)} from host`, 'just now'].filter(Boolean).join(' · ') };
  });
  return { riders: list, travelled: s % ROAD.repeat, caption: captions.findLast(([from]) => t >= from)[1] };
}
