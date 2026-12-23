// Fills the line beside "How a ride works" down to the reader, stage by stage.
export function start(list) {
  if (matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  const steps = [...list.children];
  let request = 0;
  const draw = () => {
    request = 0;
    const reader = innerHeight * 0.62;
    const tops = steps.map((li) => li.getBoundingClientRect().top);
    steps.forEach((li, i) => {
      const length = (tops[i + 1] ?? tops[i] + 1) - tops[i];
      li.style.setProperty('--p', Math.min(Math.max((reader - tops[i]) / length, 0), 1).toFixed(3));
      li.classList.toggle('is-reached', reader >= tops[i]);
    });
  };
  const wake = () => { request ||= requestAnimationFrame(draw); };
  list.classList.add('is-live');
  draw();
  addEventListener('resize', wake);
  new IntersectionObserver(([entry]) => {
    if (entry.isIntersecting) addEventListener('scroll', wake, { passive: true }); else removeEventListener('scroll', wake);
    wake();
  }).observe(list);
}
