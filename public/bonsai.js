export function mountBonsai(element) {
  if (!element || !('EventSource' in window)) return;
  const motion = matchMedia('(prefers-reduced-motion: reduce)');
  let source = null, started = false, complete = false;
  const seed = String(crypto.getRandomValues(new Uint32Array(1))[0] % 2147483646 + 1);
  const stop = () => { source?.close(); source = null; };
  const start = () => {
    if (source || complete || !started) return;
    element.dataset.state = 'growing';
    const current = new EventSource(`/api/bonsai?mode=${motion.matches ? 'still' : 'live'}&seed=${seed}`);
    source = current;
    current.addEventListener('frame', event => {
      if (source !== current || motion.matches) return;
      element.textContent = JSON.parse(event.data).text;
      element.classList.add('bonsai-live');
    });
    current.addEventListener('done', event => {
      if (source !== current) return;
      element.textContent = JSON.parse(event.data).text;
      element.classList.add('bonsai-live');
      element.dataset.state = 'complete';
      complete = true; stop();
    });
    current.addEventListener('fault', () => { if (source === current) { element.dataset.state = 'unavailable'; stop(); } });
    current.onerror = () => { if (source === current) { element.dataset.state = 'unavailable'; stop(); } };
  };
  if ('IntersectionObserver' in window) {
    const observer = new IntersectionObserver(entries => {
      if (!entries.some(entry => entry.isIntersecting)) return;
      // Visibility triggers generation once; scrolling away must not interrupt it.
      started = true;
      observer.disconnect();
      start();
    }, { threshold: .05 });
    observer.observe(element);
  } else { started = true; start(); }
  motion.addEventListener('change', () => {
    // Honor a new reduced-motion preference without replacing a finished tree.
    if (motion.matches && started && !complete) { stop(); start(); }
  });
  addEventListener('pagehide', stop);
  addEventListener('pageshow', event => { if (event.persisted) start(); });
}
