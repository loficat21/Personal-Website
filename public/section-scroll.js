export function mountSectionScroll() {
  const sections = [...document.querySelectorAll('main > section')];
  const navigation = [...document.querySelectorAll('.section-nav a')];
  const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');
  const quietTime = 180;
  const threshold = 80;
  let lastInput = -Infinity;
  let remainder = 0;
  let locked = false;
  let moving = false;
  let animationFrame;

  const maxScroll = () => Math.max(0, document.documentElement.scrollHeight - innerHeight);
  const top = index => Math.min(maxScroll(), sections[index].getBoundingClientRect().top + scrollY);
  const currentIndex = () => Math.max(0, sections.findLastIndex(section => section.getBoundingClientRect().top <= innerHeight * .38));
  const bottom = index => index === sections.length - 1 ? maxScroll() : Math.max(top(index), top(index + 1) - innerHeight);
  const setScroll = y => scrollTo({ top: y, behavior: 'instant' });

  function updateNavigation() {
    const id = sections[currentIndex()].id;
    for (const link of navigation) {
      if (link.hash === `#${id}`) link.setAttribute('aria-current', 'location');
      else link.removeAttribute('aria-current');
    }
  }
  let navigationFrame;
  addEventListener('scroll', () => {
    if (!navigationFrame) navigationFrame = requestAnimationFrame(() => {
      updateNavigation();
      navigationFrame = null;
    });
  }, { passive: true });
  addEventListener('resize', updateNavigation);
  updateNavigation();

  function go(index, fromBelow = false) {
    cancelAnimationFrame(animationFrame);
    const destination = fromBelow ? bottom(index) : top(index);
    const start = scrollY;
    const started = performance.now();
    remainder = 0;
    locked = true;
    moving = !reducedMotion.matches;
    if (!moving) { setScroll(destination); return; }
    const step = now => {
      const progress = Math.min(1, (now - started) / 560);
      setScroll(start + (destination - start) * (1 - (1 - progress) ** 3));
      if (progress < 1) animationFrame = requestAnimationFrame(step);
      else moving = false;
    };
    animationFrame = requestAnimationFrame(step);
  }

  function scrollByIntent(delta) {
    const now = performance.now();
    const quiet = now - lastInput > quietTime;
    lastInput = now;
    // A trackpad's momentum belongs to one transition, even after it has settled.
    if (locked) {
      if (moving || !quiet) return;
      locked = false;
    }
    if (quiet || Math.sign(delta) !== Math.sign(remainder)) remainder = 0;
    const index = currentIndex();
    const wiggle = Math.min(64, innerHeight * .07);
    const min = Math.max(0, top(index) - wiggle);
    const max = Math.min(maxScroll(), bottom(index) + wiggle);
    const proposed = scrollY + delta;
    const position = Math.max(min, Math.min(max, proposed));
    setScroll(position);
    const overflow = proposed - position;
    if (!overflow) { remainder = 0; return; }
    remainder += overflow;
    if (Math.abs(remainder) < threshold) return;
    if (remainder > 0 && index < sections.length - 1) go(index + 1);
    else if (remainder < 0 && index > 0) go(index - 1, true);
    else remainder = 0;
  }

  function hasOwnScroll(target) {
    // Leave controls and any independently scrollable content to the browser.
    for (let element = target instanceof Element ? target : null; element && element !== document.body; element = element.parentElement) {
      if (element.matches('input, textarea, select, [contenteditable="true"], dialog')) return true;
      if (element.scrollHeight > element.clientHeight + 1 && /auto|scroll/.test(getComputedStyle(element).overflowY)) return true;
    }
    return false;
  }

  addEventListener('wheel', event => {
    if (event.ctrlKey || event.metaKey || Math.abs(event.deltaX) > Math.abs(event.deltaY) || hasOwnScroll(event.target)) return;
    event.preventDefault();
    const unit = event.deltaMode === 1 ? 24 : event.deltaMode === 2 ? innerHeight : 1;
    scrollByIntent(event.deltaY * unit);
  }, { passive: false });

  // Touch uses the same section boundaries, while pinch zoom remains native.
  let touch;
  addEventListener('touchstart', event => {
    touch = event.touches.length === 1 && !hasOwnScroll(event.target) ? { y: event.touches[0].clientY, started: event.touches[0].clientY, scrolling: false } : null;
  }, { passive: true });
  addEventListener('touchmove', event => {
    if (!touch || event.touches.length !== 1) { touch = null; return; }
    const y = event.touches[0].clientY;
    if (!touch.scrolling && Math.abs(touch.started - y) < 8) return;
    touch.scrolling = true;
    event.preventDefault();
    scrollByIntent(touch.y - y);
    touch.y = y;
  }, { passive: false });
  addEventListener('touchend', () => { touch = null; }, { passive: true });
  addEventListener('touchcancel', () => { touch = null; }, { passive: true });

  addEventListener('keydown', event => {
    if (event.ctrlKey || event.metaKey || event.altKey || hasOwnScroll(event.target) || event.target.closest?.('a, button')) return;
    if (event.key === 'Home' || event.key === 'End') {
      cancelAnimationFrame(animationFrame);
      moving = locked = false;
      remainder = 0;
      return;
    }
    let delta;
    if (event.key === 'ArrowDown') delta = 40;
    else if (event.key === 'ArrowUp') delta = -40;
    else if (event.key === 'PageDown' || event.key === ' ') delta = innerHeight * .85 * (event.shiftKey ? -1 : 1);
    else if (event.key === 'PageUp') delta = -innerHeight * .85;
    else return;
    event.preventDefault();
    scrollByIntent(delta);
  });

  document.querySelectorAll('a[href^="#"]').forEach(link => {
    const index = sections.findIndex(section => `#${section.id}` === link.hash);
    if (index < 0) return;
    link.addEventListener('click', event => {
      if (event.button || event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return;
      event.preventDefault();
      history.pushState(null, '', link.hash);
      go(index);
      sections[index].tabIndex = -1;
      sections[index].focus({ preventScroll: true });
    });
  });
}
