const $ = id => document.getElementById(id);
const state = { images: [], removed: new Set(), view: 'selected', batch: null, focus: 'balanced', history: [], busy: false, loaded: false, detailId: null };
const gallery = $('gallery');
let layoutFrame;
function scheduleLayout() {
  cancelAnimationFrame(layoutFrame);
  layoutFrame = requestAnimationFrame(() => {
    for (const tile of gallery.children) {
      tile.style.gridRowEnd = `span ${Math.ceil(tile.querySelector('.image-button').getBoundingClientRect().height + 8)}`;
    }
  });
}
let lastWidth = 0;
new ResizeObserver(entries => {
  const width = entries[0].contentRect.width;
  if (width !== lastWidth) { lastWidth = width; scheduleLayout(); }
}).observe(gallery);

function titleFor(image) {
  const source = image.wikipediaUrl || image.commonsUrl;
  if (source) {
    try { return decodeURIComponent(new URL(source).pathname.split('/wiki/')[1] || image.title).replaceAll('_', ' '); }
    catch { /* Fall through to the preserved title. */ }
  }
  return image.title && !/^screenshot|^screen shot|^image\d/i.test(image.title) ? image.title : 'A connection to explore';
}
function visibleImages() {
  return state.images.filter(image => state.view === 'new' ? image.batchId === state.batch && !state.removed.has(image.id) : state.removed.has(image.id) === (state.view === 'removed'));
}
function viewDescription() {
  if (state.view === 'new') return state.focus === 'art-landscape' ? 'Art, landscapes, and weather — with a little room for chance.' : 'A fresh selection, leaning toward history, nature, and art.';
  return state.view === 'selected' ? 'Open an image to look closer. Remove anything that doesn’t belong.' : 'A place for second thoughts. Restore any image to your selection.';
}
function showError(message) { $('error').textContent = message; $('error').hidden = !message; }
function updateControls() {
  $('selected-count').textContent = state.images.length - state.removed.size;
  $('removed-count').textContent = state.removed.size;
  $('new-count').textContent = state.images.filter(image => image.batchId === state.batch && !state.removed.has(image.id)).length;
  $('new-tab').hidden = !state.batch;
  $('new-tab').setAttribute('aria-pressed', String(state.view === 'new'));
  $('selected-tab').setAttribute('aria-pressed', String(state.view === 'selected'));
  $('removed-tab').setAttribute('aria-pressed', String(state.view === 'removed'));
  $('undo').disabled = state.busy || !state.history.length;
  $('detail-toggle').disabled = state.busy;
  for (const button of gallery.querySelectorAll('.tile-action')) button.disabled = state.busy;
}
function render(focusIndex) {
  const visible = visibleImages();
  const fragment = document.createDocumentFragment();
  for (const image of visible) {
    const tile = document.createElement('article');
    tile.className = 'tile'; tile.dataset.id = image.id;
    const open = document.createElement('button');
    open.type = 'button'; open.className = 'image-button';
    open.setAttribute('aria-label', `Open ${titleFor(image)}${image.unresolvedSource ? '; source unresolved' : ''}`);
    open.addEventListener('click', () => openDetail(image.id));
    const img = document.createElement('img');
    img.src = image.previewPath; img.alt = titleFor(image); img.loading = 'lazy'; img.decoding = 'async';
    if (image.width && image.height) { img.width = image.width; img.height = image.height; }
    img.addEventListener('load', scheduleLayout);
    img.addEventListener('error', () => { open.classList.add('broken'); scheduleLayout(); });
    open.append(img);
    const action = document.createElement('button');
    action.type = 'button'; action.className = 'tile-action';
    action.textContent = state.view === 'removed' ? 'Restore' : 'Remove';
    action.setAttribute('aria-label', `${action.textContent} ${titleFor(image)}`);
    action.addEventListener('click', () => changeSelection(image.id, state.view === 'removed'));
    tile.append(open, action);
    if (image.unresolvedSource) {
      const note = document.createElement('span');
      note.className = 'source-note'; note.textContent = '?'; note.title = 'Source unresolved'; note.setAttribute('aria-hidden', 'true');
      tile.append(note);
    }
    fragment.append(tile);
  }
  gallery.replaceChildren(fragment);
  gallery.setAttribute('aria-label', state.view === 'new' ? 'New images' : state.view === 'removed' ? 'Removed images' : 'Selected images');
  $('empty').hidden = visible.length > 0;
  $('empty-title').textContent = state.images.length ? (state.view === 'removed' ? 'Nothing removed.' : state.view === 'new' ? 'No new images remain.' : 'A clean slate.') : 'Your collection starts here.';
  $('empty-description').textContent = state.images.length ? (state.view === 'removed' ? 'Images you remove will be kept here for another look.' : 'You can restore images from the Removed view.') : 'Run the import command in the project, then reload this page.';
  updateControls(); scheduleLayout();
  if (focusIndex !== undefined && !visible.length) $(state.view === 'selected' ? 'removed-tab' : 'selected-tab').focus({ preventScroll: true });
  else if (focusIndex !== undefined) gallery.children[Math.min(focusIndex, visible.length - 1)]?.querySelector('.tile-action').focus({ preventScroll: true });
}

async function changeSelection(id, selected, undo = false) {
  if (state.busy) return;
  const previousRemoved = new Set(state.removed);
  const index = visibleImages().findIndex(image => image.id === id);
  const needsFocus = gallery.contains(document.activeElement);
  state.busy = true;
  if (selected) state.removed.delete(id); else state.removed.add(id);
  showError(''); $('save-state').textContent = 'Saving…';
  render(needsFocus ? index : undefined);
  try {
    const response = await fetch(`/curator/api/selection/${id}`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ selected }) });
    if (!response.ok) throw new Error('Save failed');
    const result = await response.json();
    state.removed = new Set(result.removed);
    if (undo) state.history.pop(); else state.history.push({ id, selected: !selected });
    $('save-state').textContent = 'Saved to project';
  } catch {
    // Re-read after ambiguous network errors: the server might have committed the write.
    let reconciled = false;
    try {
      const response = await fetch('/curator/api/catalog');
      if (response.ok) { const result = await response.json(); state.removed = new Set(result.selection.removed); reconciled = true; }
    } catch { /* Restore the last confirmed state while offline. */ }
    if (!reconciled) state.removed = previousRemoved;
    const actuallySaved = reconciled && state.removed.has(id) === !selected;
    if (actuallySaved) {
      if (undo) state.history.pop(); else state.history.push({ id, selected: !selected });
      $('save-state').textContent = 'Saved to project';
    } else {
      showError('Your change could not be saved and has been reverted. Check that the local server is running, then try again.');
      $('save-state').textContent = 'Change not saved';
    }
  } finally {
    state.busy = false;
    render(needsFocus ? index : undefined);
    if ($('detail').open) refreshDetailActions();
  }
}

function refreshDetailActions() {
  const removed = state.removed.has(state.detailId);
  $('detail-toggle').textContent = removed ? 'Restore image' : 'Remove image';
  $('detail-toggle').disabled = state.busy;
  const visible = visibleImages();
  const index = visible.findIndex(image => image.id === state.detailId);
  $('previous').disabled = index <= 0;
  $('next').disabled = index < 0 || index >= visible.length - 1;
  $('detail-position').textContent = index < 0 ? (removed ? 'In Removed' : 'In Selected') : `${index + 1} of ${visible.length}`;
}
function openDetail(id) {
  const image = state.images.find(image => image.id === id);
  state.detailId = id;
  $('detail-image').src = image.imagePath;
  $('detail-image').alt = `${titleFor(image)}. Original screenshot with any embedded caption.`;
  $('detail-title').textContent = titleFor(image);
  $('detail-caption').textContent = image.captionText || 'Caption preserved in the original screenshot, where present.';
  const topics = Object.keys(image.topicScores || {});
  $('detail-topics').textContent = [image.selectionMethod === 'random' ? 'A random pick for this round.' : '', topics.length ? `Suggested subjects: ${topics.join(', ')}.` : ''].filter(Boolean).join(' ');
  $('detail-topics').hidden = !topics.length && image.selectionMethod !== 'random';
  $('detail-source-state').textContent = image.unresolvedSource ? 'Article link unresolved. The original screenshot is kept for review.' : '';
  $('detail-source-state').hidden = !image.unresolvedSource;
  $('detail-links').replaceChildren();
  for (const [label, url] of [['Wikipedia article', image.wikipediaUrl], ['Wikimedia Commons', image.commonsUrl], ['View on Are.na', image.arenaUrl]]) {
    if (!url) continue;
    const link = document.createElement('a');
    link.textContent = label; link.href = url; link.target = '_blank'; link.rel = 'noopener noreferrer';
    $('detail-links').append(link);
  }
  refreshDetailActions();
  if (!$('detail').open) $('detail').showModal();
}
function moveDetail(direction) {
  const visible = visibleImages();
  const index = visible.findIndex(image => image.id === state.detailId);
  if (index >= 0 && visible[index + direction]) openDetail(visible[index + direction].id);
}
for (const view of ['new', 'selected', 'removed']) $(view + '-tab').addEventListener('click', () => {
  state.view = view; render();
  $('view-description').textContent = viewDescription();
});
$('undo').addEventListener('click', () => { const action = state.history.at(-1); if (action) changeSelection(action.id, action.selected, true); });
$('detail-toggle').addEventListener('click', () => changeSelection(state.detailId, state.removed.has(state.detailId)));
$('previous').addEventListener('click', () => moveDetail(-1));
$('next').addEventListener('click', () => moveDetail(1));
$('close-detail').addEventListener('click', () => $('detail').close());
$('detail').addEventListener('close', () => {
  const opener = gallery.querySelector(`[data-id="${CSS.escape(state.detailId)}"] .image-button`);
  (opener || $(state.view + '-tab')).focus({ preventScroll: true });
});
$('detail').addEventListener('click', event => { if (event.target === $('detail')) { const bounds = $('detail').getBoundingClientRect(); if (event.clientX < bounds.left || event.clientX > bounds.right || event.clientY < bounds.top || event.clientY > bounds.bottom) $('detail').close(); } });
$('detail').addEventListener('keydown', event => { if (event.key === 'ArrowLeft') moveDetail(-1); if (event.key === 'ArrowRight') moveDetail(1); });

async function load() {
  $('retry').hidden = true; gallery.setAttribute('aria-busy', 'true'); showError('');
  try {
    const response = await fetch('/curator/api/catalog');
    if (!response.ok) throw new Error('Catalog unavailable');
    const catalog = await response.json();
    state.images = catalog.images;
    state.batch = catalog.currentBatch || null;
    state.focus = catalog.batchFocus || 'balanced';
    if (!state.loaded && state.batch) state.view = 'new';
    const ids = new Set(state.images.map(image => image.id));
    state.removed = new Set(catalog.selection.removed.filter(id => ids.has(id)));
    state.loaded = true; render();
    $('view-description').textContent = viewDescription();
    $('save-state').textContent = 'Saved to project';
    if (catalog.importReport?.shortfall) showError(`The import saved ${catalog.importReport.saved} images (${catalog.importReport.shortfall} short of the target). You can curate these while the remaining downloads are retried.`);
  } catch {
    $('empty').hidden = false; $('empty-title').textContent = 'The collection couldn’t be loaded.';
    $('empty-description').textContent = 'Check that the local server is running, then try again.';
    $('retry').hidden = false; $('save-state').textContent = 'Unable to load';
  } finally { gallery.setAttribute('aria-busy', 'false'); }
}
$('retry').addEventListener('click', load);
load();
