// Keep the outgoing fade and die roll on the same clock; decoding can finish later.
const fadeOutDuration = 320;
const fadeInDuration = 480;
const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');
const introSeenKey = 'personal-site:intro-image-seen:v1';

export function mountImages() {
  const element = document.getElementById('wikipedia-image');
  const link = document.getElementById('wikipedia-image-link');
  const button = document.getElementById('reroll-image');
  const status = document.getElementById('image-status');
  const stage = document.querySelector('.opening-image');
  const defaultImage = {
    id: element.dataset.defaultId,
    src: element.getAttribute('src'),
    href: link.href,
    title: element.dataset.title,
  };
  let introSeen = false;
  try { introSeen = localStorage.getItem(introSeenKey) === '1'; } catch { /* Treat unavailable storage as a fresh visit. */ }
  let dimensions;
  let current;
  let busy = false;
  let catalog;
  try { current = sessionStorage.getItem('last-wikipedia-image'); } catch { /* Storage is optional. */ }

  function fit() {
    if (!dimensions) return;
    const scale = Math.min(stage.clientWidth / dimensions.width, stage.clientHeight / dimensions.height);
    element.style.width = `${dimensions.width * scale}px`;
    element.style.height = `${dimensions.height * scale}px`;
  }
  new ResizeObserver(fit).observe(stage);

  async function animate(target, frames, duration, easing = 'ease') {
    if (reducedMotion.matches) return;
    const animation = target.animate(frames, { duration, easing, fill: 'forwards' });
    try { await animation.finished; } finally { animation.cancel(); }
  }

  async function fade(from, to, duration) {
    element.style.opacity = from;
    await animate(element, [{ opacity: from }, { opacity: to }], duration);
    element.style.opacity = to;
  }

  async function decode(image) {
    const loaded = new Image();
    loaded.src = image.src;
    await loaded.decode();
    return { ...image, width: loaded.naturalWidth, height: loaded.naturalHeight };
  }

  async function loadNext(initial) {
    if (initial && !introSeen) {
      try { return await decode(defaultImage); } catch { /* Keep the first visit available for a later retry. */ }
    }
    if (!catalog) {
      const response = await fetch('/images.json');
      if (!response.ok) throw new Error('Image catalog unavailable');
      catalog = (await response.json()).filter(image => {
        try {
          const url = new URL(image.href);
          return url.protocol === 'https:' && (url.hostname === 'commons.wikimedia.org' || url.hostname.endsWith('.wikipedia.org'));
        } catch { return false; }
      });
    }
    const candidates = catalog.filter(image => catalog.length === 1 || image.id !== current);
    for (let i = candidates.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [candidates[i], candidates[j]] = [candidates[j], candidates[i]];
    }
    for (const image of candidates) {
      try { return await decode(image); } catch { /* Try the next candidate. */ }
    }
    throw new Error('No image could be loaded');
  }

  async function choose(initial = false) {
    if (busy) return;
    busy = true;
    button.disabled = true;
    stage.setAttribute('aria-busy', 'true');
    status.textContent = '';
    // Attach the rejection handler immediately, even if the old image is still fading.
    const next = loadNext(initial).then(image => ({ image }), error => ({ error }));
    if (!initial) {
      await Promise.all([
        fade(1, 0, fadeOutDuration),
        animate(button.querySelector('.die'), [
          { transform: 'translateY(0) rotate(0deg)' },
          { transform: 'translateY(-5px) rotate(150deg)', offset: .4 },
          { transform: 'translateY(1px) rotate(285deg)', offset: .8 },
          { transform: 'translateY(0) rotate(360deg)' },
        ], fadeOutDuration, 'ease-in-out'),
      ]);
    }
    const result = await next;
    if (result.image) {
      const image = result.image;
      dimensions = image;
      element.src = image.src;
      element.alt = `${image.title}. Original image and any embedded Wikipedia caption.`;
      element.width = image.width;
      element.height = image.height;
      element.dataset.id = image.id;
      link.href = image.href;
      link.setAttribute('aria-label', `Open the source page for ${image.title}`);
      current = image.id;
      fit();
      try { sessionStorage.setItem('last-wikipedia-image', current); } catch { /* Optional repeat avoidance. */ }
      status.className = 'visually-hidden';
      if (!initial) status.textContent = 'A new Wikipedia image is ready.';
    } else {
      // Keep the current image and its source together when loading fails.
      if (!dimensions && element.complete && element.naturalWidth) {
        dimensions = { width: element.naturalWidth, height: element.naturalHeight };
        fit();
      }
      status.className = 'image-error';
      status.textContent = 'The next image could not load. Please try again.';
    }
    await fade(0, 1, fadeInDuration);
    if (initial && result.image?.id === defaultImage.id) {
      introSeen = true;
      try { localStorage.setItem(introSeenKey, '1'); } catch { /* Rerolls still work without persistent storage. */ }
    }
    stage.setAttribute('aria-busy', 'false');
    button.disabled = false;
    busy = false;
  }

  button.hidden = false;
  button.addEventListener('click', () => choose());
  choose(true);
}
