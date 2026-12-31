// ============================================================
// e-Patong — Multi-angle logic (Accurate scan = 2 photos of ONE item)
//
// The user takes 2 photos of the same item: front and back. The model looks
// at each photo, and THIS file combines the two answers into ONE answer:
//
//   1) For every category, take the AVERAGE of the 2 probabilities.
//      (Photos that agree add up. A photo that disagrees pulls the average down.)
//   2) The highest average is the final guess (top 1), the next one is top 2.
//   3) Count how many photos agree with the final guess.
//   4) Safety rule: if fewer than the MAJORITY of photos agree (for 2 photos: unless
//      BOTH agree), the final confidence is kept BELOW the HIGH cutoff. So photos that
//      disagree can never produce a HIGH ("we're sure") result — the user is asked
//      to confirm instead.
//
// Why AVERAGE and not multiply? Multiplying would make the system look MORE sure
// than it really is (2 mild "yes" answers would become one huge "yes"). Averaging
// keeps the numbers on the same scale as a single photo, so the HIGH / LOW cutoffs
// the admin chose still mean the same thing.
//
// The combined result is sent to the server exactly like a single photo's result
// (2 categories + 2 confidence numbers). The server rules do not change.
//
// This file also has a "same photo twice?" check, and the text for the 2 steps.
// No browser code inside, so the same file is tested in Node.
// ============================================================
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.MultiAngle = factory();
}(typeof self !== 'undefined' ? self : this, function () {

  // The 2 photos, in the order the user takes them.
  // (We cannot SEE which side the user photographed; the guide is a request.)
  const ANGLES = [
    { key: 'front', label: 'Front', hint: 'Show the main face of the item: the screen, label or front side.' },
    { key: 'back',  label: 'Back',  hint: 'Turn it over and show the back.' },
  ];

  const CONFIG = {
    // Two photos whose tiny gray copies differ by LESS than this (0–255 scale) count as "the same photo".
    // Re-uploading one file, or not moving the camera at all, gives about 0–3. Real different angles are far above.
    duplicateDistance: 4,
    signatureSize: 16,       // the tiny copy is 16 x 16 pixels
  };

  const round4 = (x) => Math.round(x * 10000) / 10000;

  // ── 1) Combine the photos' answers ───────────────────────────
  // views: [{ all: { 'Laptop': 0.91, 'Mouse': 0.02, ... }, top1: { name, confidence } }, ...]
  // opts : { cutoffs: { low, high } }   (optional; used only by the safety rule)
  // Returns { top1, top2, agree, total, perView, capped }
  function combineViews(views, opts) {
    const options = opts || {};
    const total = Array.isArray(views) ? views.length : 0;
    if (total < 1) throw new Error('There are no photos to combine.');

    // average per category
    const sums = {};
    for (const v of views) {
      if (!v || !v.all || !v.top1) throw new Error('A photo has no result to combine.');
      for (const [name, p] of Object.entries(v.all)) sums[name] = (sums[name] || 0) + (Number(p) || 0);
    }
    const ranked = Object.entries(sums)
      .map(([name, sum]) => ({ name, p: sum / total }))
      .sort((a, b) => (b.p - a.p) || (a.name < b.name ? -1 : 1));      // ties: the same winner every time
    if (ranked.length < 2) throw new Error('The model must have at least two categories.');

    const top1 = { name: ranked[0].name, confidence: round4(ranked[0].p) };
    const top2 = { name: ranked[1].name, confidence: round4(ranked[1].p) };

    // how many photos agree with the final guess?
    const agree = views.filter((v) => v.top1.name === top1.name).length;
    const perView = views.map((v) => ({ name: v.top1.name, confidence: v.top1.confidence }));

    // Safety rule: no majority -> never HIGH.
    let capped = false;
    const need = Math.floor(total / 2) + 1;                  // 2 photos -> 2 (both)
    const high = options.cutoffs && options.cutoffs.high;
    if (total > 1 && agree < need && typeof high === 'number' && top1.confidence >= high) {
      // Just under the HIGH cutoff (but never below the 2nd guess, which the server also checks).
      top1.confidence = round4(Math.max(top2.confidence, high - 0.0001));
      capped = true;
    }

    return { top1, top2, agree, total, perView, capped };
  }

  // The sentence shown with the result.
  function agreementText(combined, displayName) {
    const show = displayName || ((n) => n);
    if (!combined || combined.total < 2) return '';
    const name = show(combined.top1.name);
    if (combined.agree === combined.total) return `${combined.total === 2 ? 'Both' : `All ${combined.total}`} photos agree on ${name}.`;
    const need = Math.floor(combined.total / 2) + 1;
    if (combined.agree >= need) return `${combined.agree} of ${combined.total} photos agree on ${name}.`;
    return "The photos don't agree with each other, so please confirm what it is.";
  }

  // ── 2) "Is this the same photo again?" ───────────────────────
  // signatureFromRGBA: turns the pixels of a tiny (16x16) copy into a list of gray values.
  function signatureFromRGBA(rgba) {
    const n = Math.floor(rgba.length / 4);
    const gray = new Uint8Array(n);
    for (let i = 0; i < n; i++) {
      const o = i * 4;
      gray[i] = Math.round(0.299 * rgba[o] + 0.587 * rgba[o + 1] + 0.114 * rgba[o + 2]);
    }
    return gray;
  }

  // The average difference between two signatures (0 = identical, 255 = black vs white).
  function imageDistance(a, b) {
    if (!a || !b || a.length !== b.length || a.length === 0) return Infinity;
    let sum = 0;
    for (let i = 0; i < a.length; i++) sum += Math.abs(a[i] - b[i]);
    return sum / a.length;
  }

  // Which already-taken photo is this one a copy of? Returns its index, or -1.
  // slots: [{ signature } | null, ...]   skip: the slot being replaced (it does not count)
  function findDuplicate(signature, slots, skip) {
    if (!signature) return -1;
    for (let i = 0; i < slots.length; i++) {
      if (i === skip || !slots[i] || !slots[i].signature) continue;
      if (imageDistance(signature, slots[i].signature) < CONFIG.duplicateDistance) return i;
    }
    return -1;
  }

  // ── 3) Which step is next? ───────────────────────────────────
  // filled: [true, false]   preferred: the slot the user chose (or -1)
  // Returns the slot to fill next: the preferred one if it is empty, otherwise the first empty one after it,
  // then the first empty one overall. -1 when everything is filled.
  function nextEmpty(filled, preferred) {
    const n = filled.length;
    const start = Number.isInteger(preferred) && preferred >= 0 && preferred < n ? preferred : 0;
    for (let k = 0; k < n; k++) {
      const i = (start + k) % n;
      if (!filled[i]) return i;
    }
    return -1;
  }

  // The names of the photos that are still missing, e.g. ['Back'].
  function stillNeeded(filled) {
    return ANGLES.filter((_, i) => !filled[i]).map((a) => a.label);
  }

  return { ANGLES, CONFIG, combineViews, agreementText, signatureFromRGBA, imageDistance, findDuplicate, nextEmpty, stillNeeded };
}));
