// ============================================================
// e-Patong — Accurate scan (front and back): the screen and the steps
//
// The scan page has two modes (the user picks, and the page remembers):
//     ⚡ Quick scan      1 photo      (exactly the way the page always worked)
//     🎯 Accurate scan   2 photos     front and back of the SAME item
//
// In Accurate mode:
//   1. The page shows 2 slots (Front, Back) and says which are still needed.
//   2. Each photo (camera or upload) is checked ON ITS OWN:
//        - too dark / washed out / empty  -> rejected, the user retakes that one
//        - blurry / small                 -> accepted, with a ⚠️ warning on its slot
//        - the same picture as another slot -> rejected ("show a different angle")
//   3. When both are in, "Analyze 2 photos" unlocks. The model scores each photo,
//      js/multi-angle.js combines the 2 answers into ONE answer, and that answer
//      goes through the SAME server check as a single photo (scan.js: evaluateAndRender).
//      Points, levels, "Was this right?" and the admin pages all work as before.
//
// This file only handles the steps and the screen. The combining rules are in
// js/multi-angle.js. It uses these things from scan.js (they exist by the time
// anything here runs): checkPhotoQuality, classify, evaluateAndRender, clearResult,
// makePhotoBlob, loadLiveCutoffs, liveCutoffs, displayName, showToast, stopCamera,
// cameraMode, modelLoaded, modelFailed.
//
// SAFETY: the only texts put on the page are fixed words from this file, plus
// file names via textContent. Photos are shown through img.src, never as HTML.
// ============================================================
const AngleScan = (function () {
  'use strict';

  const MODE_KEY   = 'epatong_scan_mode';
  const THUMB_SIDE = 120;                       // small preview shown in the slot (px)

  const state = {
    mode:   'quick',                            // 'quick' | 'accurate'
    slots:  MultiAngle.ANGLES.map(() => null),  // one per angle: { img, thumb, signature, warning } | null
    active: 0,                                  // the slot we are asking for now (-1 = all filled)
    busy:   false,                              // analysing right now
  };

  const $ = (id) => document.getElementById(id);
  const ANGLES = () => MultiAngle.ANGLES;
  const filledFlags = () => state.slots.map(Boolean);
  const filledCount = () => state.slots.filter(Boolean).length;

  function isActive() { return state.mode === 'accurate'; }

  // ── small helpers ────────────────────────────────────────────
  function readSavedMode() {
    try { return localStorage.getItem(MODE_KEY) === 'accurate' ? 'accurate' : 'quick'; } catch (e) { return 'quick'; }
  }
  function saveMode(mode) {
    try { localStorage.setItem(MODE_KEY, mode); } catch (e) { /* private mode: it just won't be remembered */ }
  }

  function makeCanvasCopy(imgEl, maxSide) {
    const nw = imgEl.naturalWidth || imgEl.width, nh = imgEl.naturalHeight || imgEl.height;
    if (!nw || !nh) return null;
    const scale = Math.min(1, maxSide / Math.max(nw, nh));
    const canvas = document.createElement('canvas');
    canvas.width  = Math.max(1, Math.round(nw * scale));
    canvas.height = Math.max(1, Math.round(nh * scale));
    canvas.getContext('2d').drawImage(imgEl, 0, 0, canvas.width, canvas.height);
    return canvas;
  }

  // A tiny picture for the slot and for the result summary (the full photo can be several MB).
  function makeThumb(imgEl) {
    try {
      const canvas = makeCanvasCopy(imgEl, THUMB_SIDE);
      return canvas ? canvas.toDataURL('image/jpeg', 0.7) : '';
    } catch (e) { return ''; }
  }

  // 16 x 16 gray copy, used only to notice "this is the same photo again".
  function makeSignature(imgEl) {
    try {
      const size = MultiAngle.CONFIG.signatureSize;
      const canvas = document.createElement('canvas');
      canvas.width = size; canvas.height = size;
      const ctx = canvas.getContext('2d');
      ctx.drawImage(imgEl, 0, 0, size, size);
      return MultiAngle.signatureFromRGBA(ctx.getImageData(0, 0, size, size).data);
    } catch (e) { return null; }                    // can't check -> don't block the user
  }

  // ── the words ────────────────────────────────────────────────
  function setMessage(text) {
    const box = $('angle-msg');
    if (!box) return;
    box.textContent = text || '';
    box.classList.toggle('hidden', !text);
  }

  function qualityText(quality, label) {
    const issue = (quality.issues || []).find((i) => i.level === 'hard') || (quality.issues || [])[0] || {};
    const live  = (typeof LiveGuide !== 'undefined' && LiveGuide.QUALITY_TEXT) ? LiveGuide.QUALITY_TEXT[issue.code] : '';
    return `${label} photo not accepted. ${live || issue.message || 'The picture is not clear enough.'} Please retake it.`;
  }

  // ── the screen ───────────────────────────────────────────────
  function renderSlots() {
    const wrap = $('angle-slots');
    if (!wrap) return;
    wrap.textContent = '';

    ANGLES().forEach((angle, i) => {
      const slot = state.slots[i];
      const isNext = i === state.active && !slot;

      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'angle-slot' + (slot ? ' filled' : '') + (isNext ? ' active' : '') + (slot && slot.warning ? ' warn' : '');
      btn.dataset.angleSlot = String(i);
      btn.setAttribute('aria-label', slot
        ? `${angle.label} photo: done. Tap to retake it.`
        : `${angle.label} photo: ${isNext ? 'take this one next' : 'not taken yet'}.`);

      const pic = document.createElement('span');
      pic.className = 'angle-pic';
      if (slot && slot.thumb) {
        const img = document.createElement('img');
        img.src = slot.thumb; img.alt = '';
        pic.appendChild(img);
      } else {
        pic.textContent = String(i + 1);
      }

      const name = document.createElement('span');
      name.className = 'angle-name';
      name.textContent = angle.label;

      const status = document.createElement('span');
      status.className = 'angle-status';
      status.textContent = slot
        ? (slot.warning ? `⚠️ ${slot.warning}` : '✓ Done')
        : (isNext ? 'Take this next' : 'To do');

      const retake = document.createElement('span');
      retake.className = 'angle-retake';
      retake.textContent = slot ? '↺ Retake' : '';

      btn.append(pic, name, status, retake);
      wrap.appendChild(btn);
    });

    // headline, hint, and "still needed"
    const done = filledCount();
    const total = ANGLES().length;
    const title = $('angle-title'), hint = $('angle-hint'), needed = $('angle-needed');
    if (done === total) {
      title.textContent  = '✅ Both photos are ready';
      hint.textContent   = 'Tap “Analyze 2 photos” to check them together. Tap a photo above to retake it.';
      needed.textContent = '';
    } else {
      const cur = state.active >= 0 ? state.active : MultiAngle.nextEmpty(filledFlags(), 0);
      title.textContent  = `Photo ${cur + 1} of ${total} — ${ANGLES()[cur].label}`;      // the photo we are asking for now
      hint.textContent   = ANGLES()[cur].hint;
      needed.textContent = 'Still needed: ' + MultiAngle.stillNeeded(filledFlags()).join(', ');
    }
  }

  // The scan button and the camera button say what they will do next.
  // (If the scanner failed to load, scan.js already switched them off: leave them alone.)
  function refreshButtons() {
    if (typeof modelFailed !== 'undefined' && modelFailed) return;
    const scanBtn = $('scan-btn'), camBtn = $('camera-scan-btn');
    if (!scanBtn || !camBtn) return;

    if (!isActive()) {
      scanBtn.disabled = false;
      scanBtn.textContent = '🔍 Scan Now';
      camBtn.textContent  = '📸 Capture & Scan';
      return;
    }
    const left = ANGLES().length - filledCount();
    if (state.busy) {
      scanBtn.disabled = true;
      scanBtn.textContent = '🔍 Analyzing 2 photos...';
    } else if (left === 0) {
      scanBtn.disabled = false;
      scanBtn.textContent = '🔍 Analyze 2 photos';
    } else {
      scanBtn.disabled = true;
      scanBtn.textContent = `📷 Add ${left} more photo${left > 1 ? 's' : ''} to analyze`;
    }
    scanBtn.classList.toggle('is-ready', left === 0 && !state.busy);
    camBtn.textContent = state.active >= 0 ? `📸 Capture ${ANGLES()[state.active].label}` : '📸 Capture';
  }

  function updateAll() {
    renderSlots();
    refreshButtons();
    // Once photos are in the slots, the thumbnails ARE the preview: the stylesheet hides the big picture box
    // (it comes back while the camera is on). See css/clean.css  body.angles-filled
    document.body.classList.toggle('angles-filled', isActive() && filledCount() > 0);
  }

  function applyModeUI() {
    const accurate = isActive();
    document.querySelectorAll('[data-scan-mode]').forEach((b) => {
      const on = b.dataset.scanMode === state.mode;
      b.classList.toggle('active', on);
      b.setAttribute('aria-pressed', on ? 'true' : 'false');
    });
    $('angle-panel')?.classList.toggle('hidden', !accurate);
    const fileInput = $('file-input');
    if (fileInput) fileInput.multiple = accurate;       // choose several photos at once
    $('scan-btn')?.classList.toggle('is-ready', false);
    updateAll();
  }

  // Forget the photos and the picture shown in the big box.
  function clearPhotos() {
    state.slots  = ANGLES().map(() => null);
    state.active = 0;
    setMessage('');
    const preview = $('preview-img');
    if (preview) { preview.classList.add('hidden'); preview.removeAttribute('src'); }
    $('scan-box')?.classList.remove('has-image');
    if (!cameraMode) $('scan-placeholder')?.classList.remove('hidden');
    const fileInput = $('file-input');
    if (fileInput) fileInput.value = '';
  }

  // ── choosing the mode ────────────────────────────────────────
  function setMode(mode, options) {
    if (mode !== 'quick' && mode !== 'accurate') return;
    if (state.busy) return;                                   // not while photos are being analysed
    const changed = mode !== state.mode;
    state.mode = mode;
    saveMode(mode);
    if (changed && !(options && options.silent)) {            // a clean start in the new mode
      if (cameraMode) stopCamera();
      clearPhotos();
      clearResult();
    }
    applyModeUI();
  }

  // ── taking the photos ────────────────────────────────────────
  // Checks one picture and, if it is fine, puts it in the slot we are asking for.
  // Returns { ok, message }.
  function acceptImage(img) {
    if (state.active < 0) {
      const message = 'You already have both photos. Tap a photo to retake it.';
      setMessage(message);
      return { ok: false, message };
    }
    const index = state.active;
    const label = ANGLES()[index].label;

    // 1) is this picture good enough? (the same check a single photo gets)
    const quality = checkPhotoQuality(img);
    if (quality.blocked) {
      const message = qualityText(quality, label);
      setMessage(message);
      return { ok: false, message };
    }

    // 2) is it just a copy of a photo we already have?
    const signature = makeSignature(img);
    const same = MultiAngle.findDuplicate(signature, state.slots, index);
    if (same >= 0) {
      const message = `This looks the same as your ${ANGLES()[same].label} photo. Show the item from a different angle.`;
      setMessage(message);
      return { ok: false, message };
    }

    // 3) accept it (a soft problem such as "blurry" only gets a ⚠️ on the slot)
    const soft = (quality.issues || []).find((i) => i.level === 'soft');
    state.slots[index] = {
      img,
      thumb: makeThumb(img),
      signature,
      warning: soft ? (soft.code === 'blurry' ? 'Blurry' : 'Small') : '',
    };
    state.active = MultiAngle.nextEmpty(filledFlags(), index);
    setMessage('');
    clearResult();                                            // the old result no longer matches these photos
    updateAll();

    if (filledCount() === ANGLES().length && cameraMode) stopCamera();   // all done: the camera is no longer needed
    return { ok: true };
  }

  // Camera: scan.js calls this with the captured frame. The camera STAYS ON for the next angle.
  function onCapturedImage(img) {
    return acceptImage(img);
  }

  function readImageFile(file) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onerror = () => reject(new Error('read'));
      reader.onload = () => {
        const img = new Image();
        img.onload  = () => resolve(img);
        img.onerror = () => reject(new Error('decode'));
        img.src = reader.result;
      };
      reader.readAsDataURL(file);
    });
  }

  // Upload: one or several files; they fill the empty slots in order.
  async function onFiles(fileList) {
    const files = Array.from(fileList || []);
    if (!files.length) return;
    if (state.active < 0) {
      setMessage('You already have both photos. Tap a photo to retake it.');
      return;
    }
    const messages = [];
    let used = 0;
    for (const file of files) {
      if (state.active < 0) break;                            // both slots are full: ignore the rest
      try {
        if (!/^image\//.test(file.type || '')) throw new Error('type');
        const img = await readImageFile(file);
        const result = acceptImage(img);
        if (result.ok) {
          used += 1;
          if (!cameraMode) {                                  // show the latest photo in the big box
            const preview = $('preview-img');
            preview.src = img.src;
            preview.classList.remove('hidden');
            $('scan-placeholder')?.classList.add('hidden');
            $('scan-box')?.classList.add('has-image');
          }
        } else {
          messages.push(result.message);
        }
      } catch (e) {
        messages.push(`"${file.name}" could not be read as a photo.`);
      }
    }
    if (files.length > used + messages.length && state.active < 0) {
      messages.push('Only the first 2 photos were used.');
    }
    setMessage(messages.length ? messages[messages.length - 1] : '');
  }

  // The user tapped a slot: pick it, or throw away its photo to retake it.
  function selectSlot(index) {
    if (state.busy || index < 0 || index >= ANGLES().length) return;
    if (state.slots[index]) {
      state.slots[index] = null;
      clearResult();
      if (!cameraMode) {                                      // the big box no longer shows the old photo
        const preview = $('preview-img');
        if (preview) { preview.classList.add('hidden'); preview.removeAttribute('src'); }
        $('scan-box')?.classList.remove('has-image');
        $('scan-placeholder')?.classList.remove('hidden');
      }
    }
    state.active = index;
    setMessage('');
    updateAll();
  }

  // ── analysing the 2 photos together ──────────────────────────
  async function analyze() {
    if (state.busy) return;
    if (modelFailed) { showToast("The scanner isn't available. Check your internet and refresh the page.", 'error'); return; }
    if (filledCount() < ANGLES().length) { showToast('Please take both photos first.', 'info'); return; }
    if (!modelLoaded) { showToast('Model is still loading...', 'info'); return; }

    state.busy = true;
    refreshButtons();
    try {
      // 1) the model looks at each photo (in the browser)
      const views = [];
      for (const slot of state.slots) views.push(await classify(slot.img));

      // 2) the admin's HIGH cutoff, for the safety rule (falls back to the server's own numbers if unreachable)
      await loadLiveCutoffs();

      // 3) combine the 2 answers into ONE
      const combined = MultiAngle.combineViews(views, { cutoffs: liveCutoffs });
      const meta = {
        count: ANGLES().length,
        agree: combined.agree,
        text:  MultiAngle.agreementText(combined, displayName),
        perView: combined.perView.map((v, i) => ({
          label: ANGLES()[i].label, name: v.name, confidence: v.confidence,
          thumb: state.slots[i].thumb, warning: state.slots[i].warning,
        })),
      };

      // 4) the SERVER decides the level, exactly like for one photo
      await evaluateAndRender({ top1: combined.top1, top2: combined.top2 }, meta);
    } catch (e) {
      showToast('We could not check these photos. Please try again.', 'error');
      console.error(e);
    } finally {
      state.busy = false;
      refreshButtons();
    }
  }

  // For the admin's copy of the photos (registered users, after points): one Promise per photo, in slot order.
  function blobPromises() {
    return state.slots.map((slot) => (slot ? makePhotoBlob(slot.img) : Promise.resolve(null)));
  }

  // "Retake" / "Scan another item": start over.
  function onReset() {
    if (!isActive()) return;
    clearPhotos();
    updateAll();
  }

  // ── start ────────────────────────────────────────────────────
  function init() {
    state.mode = readSavedMode();

    document.querySelectorAll('[data-scan-mode]').forEach((b) => {
      b.addEventListener('click', () => setMode(b.dataset.scanMode));
    });
    $('angle-slots')?.addEventListener('click', (e) => {
      const btn = e.target.closest('[data-angle-slot]');
      if (btn) selectSlot(Number(btn.dataset.angleSlot));
    });

    applyModeUI();
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();

  return { isActive, setMode, onCapturedImage, onFiles, analyze, blobPromises, onReset, refreshButtons };
})();
