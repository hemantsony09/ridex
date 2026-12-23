// Retraces the recorded route the way the app's replay screen does: the line grows over a grey copy of
// itself behind an arrow, which moves faster where the line shows a higher speed.
const SECONDS = 4.2;
const FAST = [0.5, 0.9]; // the yellow, 40-80 km/h part of the line
const pace = (p) => (p > FAST[0] && p < FAST[1] ? 1.7 : 1);
const clock = (s) => `${Math.floor(s / 3600)}:${String(Math.floor(s / 60) % 60).padStart(2, '0')}:${String(Math.floor(s) % 60).padStart(2, '0')}`;

export function start(demo) {
  const button = demo.querySelector('.route-button');
  const lines = demo.querySelectorAll('[data-route-line]');
  const marker = demo.querySelector('[data-route-marker]');
  const [km, time] = ['km', 'time'].map((n) => demo.querySelector(`[data-route-${n}]`));
  const path = lines[0];
  const length = path.getTotalLength();
  const total = { km: Number(km.textContent), s: Number(time.dataset.routeTime) };
  const calm = matchMedia('(prefers-reduced-motion: reduce)');

  // Share of the time -> share of the route.
  const table = [0];
  for (let i = 1; i <= 200; i++) table.push(table[i - 1] + 1 / pace(i / 200));
  const along = (t) => {
    const at = t * table[200];
    let i = 1;
    while (i < 200 && table[i] < at) i++;
    return (i - (table[i] - at) / (table[i] - table[i - 1])) / 200;
  };

  let request = 0;
  function draw(t) {
    const p = Math.min(along(t), 1);
    const here = path.getPointAtLength(p * length);
    const back = path.getPointAtLength(Math.max(p * length - 2, 0));
    const next = path.getPointAtLength(Math.min(p * length + 2, length));
    lines.forEach((l) => l.setAttribute('stroke-dasharray', `${p * length} ${length}`));
    marker.setAttribute('transform', `translate(${here.x.toFixed(1)} ${here.y.toFixed(1)}) rotate(${((Math.atan2(next.y - back.y, next.x - back.x) * 180) / Math.PI + 90).toFixed(0)})`);
    marker.setAttribute('opacity', Math.min(1, t * 12, (1 - t) * 12).toFixed(2));
    km.textContent = (total.km * p).toFixed(2);
    time.textContent = clock(total.s * t);
  }
  function play() {
    if (request) return;
    const from = performance.now();
    const frame = (now) => {
      const t = Math.min(Math.max(now - from, 0) / 1000 / SECONDS, 1);
      draw(t);
      request = t < 1 ? requestAnimationFrame(frame) : 0;
      if (t === 1) lines.forEach((l) => l.removeAttribute('stroke-dasharray'));
    };
    draw(0);
    request = requestAnimationFrame(frame);
  }

  button.hidden = false;
  button.addEventListener('click', play);
  // Once by itself, when the map first comes into view; after that only when asked.
  new IntersectionObserver(([entry], seen) => {
    if (entry.intersectionRatio < 0.7) return;
    seen.disconnect();
    if (!calm.matches) play();
  }, { threshold: 0.7 }).observe(demo.querySelector('[data-route-map]'));
}
