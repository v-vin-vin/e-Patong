// ============================================================
// e-Patong — Admin panel: the "Scan Photos" tab
// Loaded AFTER admin.js, so it can use its helpers:
//   $  esc  num  peso  badge  adminApi  loadingHtml  emptyHtml  errorHtml
//   loaders  showTab  conditionColor  formatDate  formatDateTime
//
// WHAT IS SHOWN (the SERVER decides — see routes/adminPhotos.js):
//   only REGISTERED users' scans that EARNED POINTS and have a photo.
//   Guest scans and 0-point scans are never saved, so they can never appear.
//   An Accurate scan shows all its photos: Front, Back (older 3-angle scans also have Side).
//
// The "does multi-angle help?" card (Quick vs Accurate scans, from the "Was this right?"
// answers users already give) is shown in the ACCURACY tab, next to the other accuracy numbers.
//
// SAFETY: names, emails and item names come from users, so they go through
// esc(). The photos are loaded through an admin-only URL.
// ============================================================
(function () {
  'use strict';

  const photos = { q: '', page: 1, userId: null, userName: '' };
  const rowsById = new Map();

  const levelText = (r) => (
    r.confidence_level === 'medium'
      ? (r.user_confirmed ? 'Medium — user picked the answer' : 'Medium')
      : 'High confidence'
  );
  const pct = (x) => (x === null || x === undefined ? '—' : Math.floor(Math.round(Number(x) * 10000) / 100) + '%');
  const SLOT_NAMES = { 1: 'Front', 2: 'Back', 3: 'Side' };
const imageUrl = (id, slot) => `/api/admin/photos/${Number(id)}/image` + (Number(slot) > 1 ? `?slot=${Number(slot)}` : '');

  function card(r) {
    return `
      <button type="button" class="photo-card" data-action="open-photo" data-id="${Number(r.id)}">
        <img class="photo-thumb" loading="lazy" src="${imageUrl(r.id)}" alt="Photo of ${esc(r.item_name)}">
        <div class="photo-card-body">
          <div class="photo-card-title">${esc(r.item_name)}</div>
          <div class="text-sm cell-muted">${esc(r.user_name)}</div>
          <div class="photo-card-row">
            ${badge(conditionColor[r.condition_status] || 'gray', r.condition_label || 'Condition not checked')}
            <span class="text-sm">+${num(r.points_earned)} pts</span>
          </div>
          ${r.slots.length > 1 ? `<div class="text-sm cell-muted">📷 ${r.slots.length} angles</div>` : ''}
          <div class="text-sm cell-muted">${esc(formatDateTime(r.created_at))}</div>
        </div>
      </button>`;
  }

  function renderFilterChip() {
    const box = $('photos-filter');
    if (!photos.userId) { box.innerHTML = ''; return; }
    box.innerHTML = `
      <span class="review-chip">Showing photos of <strong>${esc(photos.userName || 'this user')}</strong>
        <button type="button" class="chip-x" data-action="clear-photo-user" aria-label="Show everyone's photos">✕</button>
      </span>`;
  }

  // "Does multi-angle help?" — right/wrong answers grouped by the number of photos
  async function loadPhotoCountAccuracy() {
    const box = $('photos-accuracy');
    try {
      const data = await adminApi('/photos/accuracy');
      const label = (g) => (g.views === 1 ? '⚡ Quick scans (1 photo)' : `🎯 Accurate scans (${g.views} angles)`);
      const lines = data.groups.map((g) => `
        <div class="accuracy-row">
          <span>${label(g)}</span>
          <strong>${g.percent_right}% right</strong>
          <span class="cell-muted">${num(g.right)} of ${num(g.total)} rated</span>
        </div>`).join('');
      const small = data.groups.some((g) => g.total < 20);
      box.innerHTML = `
        <div class="accuracy-card">
          <div class="accuracy-title">📊 Does multi-angle help?</div>
          ${lines || '<div class="text-sm cell-muted">No ratings yet. Users answer “Was this right?” after a scan; compare Quick and Accurate scans here once enough are rated.</div>'}
          ${small && lines ? '<div class="text-sm cell-muted mt-1">Small numbers are not proof yet — more rated scans give a fairer comparison.</div>' : ''}
        </div>`;
    } catch (e) {
      box.innerHTML = '';                      // this card is only a bonus; the gallery still works
    }
  }

  async function loadPhotos() {
    const grid = $('photos-grid');
    grid.innerHTML = loadingHtml();
    renderFilterChip();
    try {
      const params = new URLSearchParams({ page: photos.page });
      if (photos.q) params.set('q', photos.q);
      if (photos.userId) params.set('user_id', photos.userId);
      const data = await adminApi(`/photos?${params}`);

      rowsById.clear();
      data.rows.forEach((r) => rowsById.set(Number(r.id), r));

      grid.innerHTML = data.rows.length
        ? `<div class="photo-grid">${data.rows.map(card).join('')}</div>`
        : emptyHtml(photos.q || photos.userId
            ? 'No photos match.'
            : 'No photos yet. A photo appears here after a registered user earns points from a scan.');

      const pages = Math.max(1, Math.ceil(data.total / data.pageSize));
      $('photos-pager').innerHTML = `
        <button class="btn btn-ghost btn-sm" data-action="photos-page" data-page="${data.page - 1}" ${data.page <= 1 ? 'disabled' : ''}>← Prev</button>
        <span>Page ${num(data.page)} of ${num(pages)} · ${num(data.total)} total</span>
        <button class="btn btn-ghost btn-sm" data-action="photos-page" data-page="${data.page + 1}" ${data.page >= pages ? 'disabled' : ''}>Next →</button>`;
    } catch (e) {
      grid.innerHTML = errorHtml(e.message);
      $('photos-pager').innerHTML = '';
    }
  }

  // ── the big viewer ───────────────────────────────────────────
  function fact(label, valueHtml) {
    return `<div><dt>${esc(label)}</dt><dd>${valueHtml}</dd></div>`;
  }

  // Show one of the scan's photos in the big viewer
  function showSlot(r, slot) {
    const img = $('photo-modal-img');
    img.src = imageUrl(r.id, slot);
    img.alt = `${SLOT_NAMES[slot] || 'Photo'} photo of ${r.item_name} scanned by ${r.user_name}`;
    document.querySelectorAll('#photo-modal-thumbs [data-slot]').forEach((b) =>
      b.classList.toggle('active', Number(b.dataset.slot) === slot));
  }

  // Front / Back (and, on older scans, Side) buttons — only for an Accurate scan
  function renderThumbs(r) {
    const box = $('photo-modal-thumbs');
    box.classList.toggle('hidden', r.slots.length < 2);
    box.innerHTML = r.slots.length < 2 ? '' : r.slots.map((slot) => `
      <button type="button" class="photo-thumb-btn${slot === 1 ? ' active' : ''}" data-action="photo-slot" data-id="${Number(r.id)}" data-slot="${slot}"
              aria-label="Show the ${SLOT_NAMES[slot]} photo">
        <img src="${imageUrl(r.id, slot)}" alt="">
        <span>${SLOT_NAMES[slot]}</span>
      </button>`).join('');
  }

  function openPhoto(id) {
    const r = rowsById.get(id);
    if (!r) return;
    $('photo-modal-title').textContent = `${r.item_name} — ${r.user_name}`;
    showSlot(r, 1);
    renderThumbs(r);

    $('photo-modal-facts').innerHTML = [
      fact('User',          `${esc(r.user_name)}<div class="text-sm cell-muted">${esc(r.user_email)}</div>`),
      fact('Item',          esc(r.item_name)),
      fact('Condition',     badge(conditionColor[r.condition_status] || 'gray', r.condition_label || 'Condition not checked')),
      fact('Peso value',    `${peso(r.scrap_value_min)} – ${peso(r.scrap_value_max)}`),
      fact('Points given',  '⭐ +' + num(r.points_earned)),
      fact('AI confidence', `${esc(levelText(r))} · ${esc(pct(r.top1_confidence))}`),
      fact('AI 2nd guess',  r.top2_category ? `${esc(r.top2_category)} · ${esc(pct(r.top2_confidence))}` : '—'),
      fact('Photos used',   r.views_count > 1
        ? `${num(r.views_count)} angles (${r.views_count > 2 ? 'front, back, side' : 'front, back'})${r.views_agree != null ? ` · ${num(r.views_agree)} of ${num(r.views_count)} agreed` : ''}`
        : '1 photo (Quick scan)'),
      fact('Scanned',       esc(formatDateTime(r.created_at))),
    ].join('');
    $('photo-modal').classList.remove('hidden');
  }

  function closePhoto() {
    $('photo-modal').classList.add('hidden');
    $('photo-modal-img').removeAttribute('src');      // stop holding the picture in the page
    $('photo-modal-thumbs').innerHTML = '';
  }

  // ── wiring ───────────────────────────────────────────────────
  loaders.photos = () => loadPhotos();
  // The Accuracy tab shows our card under its own numbers
  const originalAccuracy = loaders.accuracy;
  loaders.accuracy = () => { originalAccuracy(); loadPhotoCountAccuracy(); };

  document.addEventListener('DOMContentLoaded', () => {
    $('photos-search').addEventListener('submit', (e) => {
      e.preventDefault();
      photos.q = e.target.querySelector('input').value.trim();
      photos.page = 1;
      loadPhotos();
    });

    document.addEventListener('click', (e) => {
      // click on the dark area around the viewer closes it
      if (e.target === $('photo-modal')) { closePhoto(); return; }

      const el = e.target.closest('[data-action]');
      if (!el) return;
      switch (el.dataset.action) {
        case 'open-photo':       openPhoto(Number(el.dataset.id)); break;
        case 'photo-slot': {                              // Front / Back / Side button in the viewer (Side: older scans only)
          const r = rowsById.get(Number(el.dataset.id));
          if (r) showSlot(r, Number(el.dataset.slot));
          break;
        }
        case 'close-photo':      closePhoto(); break;
        case 'photos-page':      photos.page = Math.max(1, Number(el.dataset.page) || 1); loadPhotos(); break;
        case 'clear-photo-user': photos.userId = null; photos.userName = ''; photos.page = 1; loadPhotos(); break;
        case 'user-photos':      // the "🖼️ Photos" button in the Users tab
          photos.userId   = Number(el.dataset.id);
          photos.userName = el.dataset.name || '';
          photos.q = '';
          photos.page = 1;
          $('photos-search').querySelector('input').value = '';
          showTab('photos');
          break;
      }
    });

    document.addEventListener('keydown', (e) => { if (e.key === 'Escape') closePhoto(); });
  });
})();
