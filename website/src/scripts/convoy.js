// Runs the CSS loop of the road at the end of the page only while it is on screen, and never for
// people who ask for less motion or less data.
export function start(section) {
  if (!matchMedia('(prefers-reduced-motion: no-preference)').matches || navigator.connection?.saveData) return;
  const convoy = section.querySelector('.convoy-road');
  convoy.classList.add('is-ready');
  new IntersectionObserver(([entry]) => convoy.classList.toggle('is-moving', entry.isIntersecting)).observe(convoy);
}
