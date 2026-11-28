import { mountBonsai } from './bonsai.js';
import { mountImages } from './images.js';
import { mountSectionScroll } from './section-scroll.js';

document.documentElement.classList.add('js');
mountBonsai(document.querySelector('.bonsai'));
mountImages();
mountSectionScroll();

if ('IntersectionObserver' in window) {
  const reveal = new IntersectionObserver(entries => {
    for (const entry of entries) if (entry.isIntersecting) { entry.target.classList.add('is-visible'); reveal.unobserve(entry.target); }
  }, { threshold: .5 });
  document.querySelectorAll('.section-link').forEach(link => reveal.observe(link));
} else document.querySelectorAll('.section-link').forEach(link => link.classList.add('is-visible'));

async function configurePolyring() {
  const response = await fetch('/polyring-members.json');
  if (!response.ok) return;
  const members = await response.json();
  if (!members.length) return;
  const host = location.hostname.replace(/^www\./, '');
  const index = members.findIndex(member => new URL(member.url).hostname.replace(/^www\./, '') === host);
  // Match the official banner's default neighbors for a site not yet registered in the ring.
  document.getElementById('polyring-previous').href = members[index < 1 ? members.length - 1 : index - 1].url;
  document.getElementById('polyring-next').href = members[index >= members.length - 1 ? 0 : index + 1].url;
}
configurePolyring().catch(() => { /* Static links remain usable offline. */ });
