// Keeps the example ride going: the road, the vehicles and the markers on the phone.
import { LOOP, ROAD, rideAt } from '../data/ride.mjs';

export function start(ride) {
  const find = (name) => Object.fromEntries([...ride.querySelectorAll(`[data-${name}]`)].map((n) => [n.dataset[name], n]));
  const view = ride.querySelector('.ride-window');
  const cam = ride.querySelector('.ride-cam');
  const ground = ride.querySelectorAll('.ride-road, .ride-over');
  const caption = ride.querySelector('.ride-caption');
  const vehicles = find('vehicle');
  const lights = find('lights');
  const pins = find('pin');
  const tags = find('tag');
  const details = find('detail');
  const setText = (node, text) => { if (node.textContent !== text) node.textContent = text; };

  let time = 0;
  let last = 0;
  let shown = -1; // the second the words were last updated for
  let request = 0;
  let visible = false;
  let scale = 0;

  function draw() {
    const now = rideAt(time);
    // The road slides down by up to one picture length, then starts over on an identical one.
    const slide = `translate3d(0, ${(now.travelled * scale).toFixed(2)}px, 0)`;
    ground.forEach((n) => { n.style.transform = slide; });
    for (const r of now.riders) {
      const at = `translate(${r.x.toFixed(2)} ${r.y.toFixed(2)}) rotate(${r.angle.toFixed(2)})`;
      vehicles[r.id].setAttribute('transform', at);
      lights[r.id].setAttribute('transform', at);
      const pin = `translate(${r.pin.x.toFixed(2)} ${r.pin.y.toFixed(2)})`;
      pins[r.id].setAttribute('transform', pin);
      tags[r.id].setAttribute('transform', pin);
    }
    if (Math.floor(time) === shown) return;
    shown = Math.floor(time);
    now.riders.forEach((r) => setText(details[r.id], r.detail));
    setText(caption, now.caption);
  }

  function frame(now) {
    // A frame can be stamped slightly before `last`, and a long gap must not make the ride jump.
    time = (time + Math.min(Math.max(now - last, 0) / 1000, 0.05)) % LOOP;
    last = now;
    draw();
    request = requestAnimationFrame(frame);
  }

  // Runs only on screen (hidden tabs stop requestAnimationFrame themselves), and only when motion is
  // welcome and data is not being saved. Otherwise the still picture stays.
  const calm = matchMedia('(prefers-reduced-motion: reduce)');
  function sync() {
    cancelAnimationFrame(request);
    request = 0;
    if (!visible || calm.matches || navigator.connection?.saveData) return;
    last = performance.now();
    request = requestAnimationFrame(frame);
  }
  calm.addEventListener('change', sync);
  new ResizeObserver(() => { scale = cam.clientWidth / ROAD.width; draw(); }).observe(cam);
  new IntersectionObserver(([entry]) => { visible = entry.isIntersecting; sync(); }).observe(view);
}
