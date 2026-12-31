// ── e-Patong Scan Logic ────────────────────────────────────────

// E-waste categories with metadata
const EWASTE_DATA = {
  'Mobile Phone':    { key:'mobile_phone',  icon:'📱', scrapMin:50,  scrapMax:200, points:50,  hazardous:['Lead','Mercury','Cadmium'],      disposal:'Remove battery before drop-off. Wipe personal data first.', usabilityNote:'Check screen, battery health, and charging port.' },
  'Laptop':          { key:'laptop',        icon:'💻', scrapMin:200, scrapMax:800, points:150, hazardous:['Lead','Cadmium','Chromium'],      disposal:'Backup and wipe HDD. Drop at authorized e-waste facility.', usabilityNote:'Check screen, keyboard, battery, and boot capability.' },
  'Tablet':          { key:'tablet',        icon:'📱', scrapMin:100, scrapMax:400, points:80,  hazardous:['Lithium','Lead'],                 disposal:'Remove SIM and memory card. Factory reset before drop-off.', usabilityNote:'Check screen, battery life, and charging port.' },
  'Battery':         { key:'battery',       icon:'🔋', scrapMin:15,  scrapMax:50,  points:30,  hazardous:['Lithium','Lead','Acid'],           disposal:'Never puncture or throw in trash. Drop at battery collection point.', usabilityNote:'Check for swelling, leakage, or corrosion.' },
  'Charger/Adapter': { key:'charger',       icon:'🔌', scrapMin:10,  scrapMax:40,  points:20,  hazardous:['Lead','PVC'],                     disposal:'Bundle cables neatly. Drop at any e-waste bin or electronics store.', usabilityNote:'Inspect for frayed cables, bent pins, or burn marks.' },
  'Circuit Board':   { key:'pcb',           icon:'🖥️', scrapMin:100, scrapMax:400, points:100, hazardous:['Lead','Arsenic','Beryllium'],     disposal:'Place in anti-static bag. Handle with gloves to avoid skin contact.', usabilityNote:'Check for burned components, corrosion, or physical damage.' },
  'Monitor/Display': { key:'monitor',       icon:'🖥️', scrapMin:150, scrapMax:500, points:120, hazardous:['Lead','Mercury','Cadmium'],      disposal:'Do not crack or break. CRTs contain toxic lead — handle carefully.', usabilityNote:'Check screen for dead pixels, burn-in, or cracks.' },
  'Keyboard':        { key:'keyboard',      icon:'⌨️', scrapMin:20,  scrapMax:80,  points:25,  hazardous:['PVC','BFRs'],                     disposal:'Can be disassembled for plastic and metal recovery.', usabilityNote:'Check keys for sticking, missing caps, or connectivity issues.' },
  'Mouse':           { key:'mouse',         icon:'🖱️', scrapMin:10,  scrapMax:40,  points:15,  hazardous:['PVC','BFRs'],                     disposal:'Remove batteries if any. Drop at e-waste collection points.', usabilityNote:'Check buttons, scroll wheel, and connectivity.' },
  'Television':      { key:'television',    icon:'📺', scrapMin:200, scrapMax:600, points:130, hazardous:['Lead','Mercury','Cadmium'],       disposal:'TVs are bulky — contact the Barangay Hall of Brgy. 49 Youngfield for scheduled e-waste collection days.', usabilityNote:'Check screen, remote, and AV ports for functionality.' },
};

// ── The "Other" class (the model's 11th class) ─────────────────
// "Other" = NOT one of the 10 categories above. It covers things that are not
// e-waste at all AND e-waste we do not list (rice cooker, speaker, fan...).
// It is kept OUT of EWASTE_DATA on purpose: it has no peso value, no points,
// no hazard list and no condition questions. In Teachable Machine the class
// must be named exactly:  Other
const OTHER_LABEL = 'Other';
const OTHER_INFO  = { icon: '🔎', label: 'Other (not in the list)' };

const infoFor     = (name) => (name === OTHER_LABEL ? OTHER_INFO : (EWASTE_DATA[name] || {}));
const displayName = (name) => (name === OTHER_LABEL ? OTHER_INFO.label : name);

// Turn a Teachable Machine class name into OUR exact name, or null if we don't know it.
// ("other", " Other " -> "Other".  "Class 11" -> null)
function canonicalLabel(raw) {
  const key = String(raw ?? '').trim().toLowerCase();
  return [...Object.keys(EWASTE_DATA), OTHER_LABEL].find(n => n.toLowerCase() === key) || null;
}

// ─────────────────────────────────────────────────────────────
let tmModel      = null;  // Teachable Machine model
let stream       = null;  // Camera stream
let cameraMode   = false;
let currentImage = null;  // Current image element for inference
let modelLoaded  = false;
let modelFailed  = false; // the scanner could not load (library or model) -> scanning is switched OFF
let demoMode     = false;
let lastGuesses  = null;  // the model's top 2 guesses for the current photo
let pendingHigh  = null;  // HIGH result waiting for the "Save" click
let mediumRef    = null;  // claim ticket from the server for a MEDIUM scan
let feedbackRef  = null;  // claim ticket for "Was this right?" (HIGH after saving, or LOW)
let lastMeta     = null;  // Accurate scan only: { count, agree, text, perView } for the result on screen (null = one photo)

// Demo mode is ONLY for testing: open the scan page as  scan.html?demo=1
// Results are made up, NOTHING is saved and NO points are given.
// (Before, demo mode switched on by itself whenever the model failed to load —
//  which could give real points for random answers.)
const DEMO_REQUESTED = new URLSearchParams(window.location.search).has('demo');

// ── Load the latest peso values & points (set by the admin) ────
// EWASTE_DATA above is the built-in backup. If the server has newer
// numbers, copy them in. If the request fails, we simply keep the backup,
// so scanning never breaks.
async function loadCategoryValues() {
  try {
    const res  = await fetchWithTimeout('/api/scan/categories', { credentials: 'include' });
    const data = await res.json();
    (data.categories || []).forEach(c => {
      const item = EWASTE_DATA[c.item_name];
      if (!item) return;
      item.scrapMin = Number(c.scrap_value_min);
      item.scrapMax = Number(c.scrap_value_max);
      item.points   = Number(c.points);
    });
  } catch (e) {
    console.warn('[e-Patong] Using built-in e-waste values:', e.message);
  }
}

// ── Load Teachable Machine Model ──────────────────────────────
async function loadModel() {
  const statusEl = document.getElementById('model-status');
  const MODEL_URL = '../assets/model/model.json';

  // Test mode (?demo=1): no model at all, simulated answers, nothing is saved
  if (DEMO_REQUESTED) {
    demoMode = true;
    modelLoaded = true;
    if (statusEl) { statusEl.textContent = '⚡ Demo mode (nothing is saved)'; statusEl.style.color = 'var(--orange)'; }
    showDemoBanner();
    return;
  }

  try {
    if (typeof tmImage === 'undefined') throw new Error('The AI library did not load');
    // Check if model files exist
    const testRes = await fetch(MODEL_URL, { method: 'HEAD' });
    if (!testRes.ok) throw new Error('Model not found');

    if (statusEl) { statusEl.textContent = 'Loading AI model...'; statusEl.classList.remove('is-ok'); }
    tmModel = await tmImage.load(MODEL_URL, '../assets/model/metadata.json');

    // The class names in the model must be OUR names (10 categories, and "Other").
    // A wrong name (for example the default "Class 11") would make the server
    // refuse every scan, so we stop here and say exactly what is wrong.
    const labels  = tmModel.getClassLabels ? tmModel.getClassLabels() : ((tmModel._metadata && tmModel._metadata.labels) || []);
    const unknown = labels.filter(l => !canonicalLabel(l));
    if (unknown.length) {
      const err = new Error('Unknown class name(s) in the model: ' + unknown.join(', '));
      err.userMessage = '❌ The AI model has class names the app does not know (' + unknown.join(', ') + '). Rename them in Teachable Machine, export again, and replace the model files.';
      throw err;
    }
    if (!labels.some(l => canonicalLabel(l) === OTHER_LABEL)) {
      // Not fatal: an older 10-class model still works. It just can't say "Other".
      console.warn('[e-Patong] This model has no "Other" class yet, so every photo will be forced into one of the 10 categories.');
    }

    modelLoaded = true;
    demoMode = false;
    if (statusEl) { statusEl.textContent = '✅ AI Model loaded'; statusEl.style.color = 'var(--accent)'; statusEl.classList.add('is-ok'); }   // hidden by css: good news needs no space
    console.log('✅ Teachable Machine model loaded');

  } catch (e) {
    // The scanner can not work. Say so clearly. Do NOT make up answers.
    modelFailed = true;
    console.error('❌ Scanner could not load:', e);
    const failText = e.userMessage || "❌ The scanner couldn't load. Check your internet and refresh the page.";
    if (statusEl) { statusEl.textContent = failText; statusEl.style.color = 'var(--red)'; }
    ['scan-btn', 'camera-scan-btn'].forEach((id) => {
      const btn = document.getElementById(id);
      if (btn) { btn.disabled = true; btn.textContent = '⚠️ Scanner unavailable'; }
    });
    showToast(e.userMessage ? failText.replace('❌ ', '') : "The scanner couldn't load. Check your internet and refresh the page.", 'error');
  }
}

function showDemoBanner() {
  const banner = document.getElementById('demo-banner');
  if (banner) banner.classList.remove('hidden');
}

// ── Check the photo BEFORE the model sees it ───────────────────
// Looks at a small copy of the photo (see js/photo-quality.js).
// If anything goes wrong while checking, we do NOT block the user.
function checkPhotoQuality(imgEl) {
  try {
    if (typeof PhotoQuality === 'undefined') return { ok: true, blocked: false, issues: [] };
    // (a live <video> has videoWidth / videoHeight instead of naturalWidth / naturalHeight)
    const nw = imgEl.naturalWidth || imgEl.videoWidth || imgEl.width, nh = imgEl.naturalHeight || imgEl.videoHeight || imgEl.height;
    if (!nw || !nh) return { ok: true, blocked: false, issues: [] };
    const scale = Math.min(1, 256 / Math.max(nw, nh));
    const w = Math.max(3, Math.round(nw * scale)), h = Math.max(3, Math.round(nh * scale));
    const canvas = document.createElement('canvas');
    canvas.width = w; canvas.height = h;
    const ctx = canvas.getContext('2d');
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(imgEl, 0, 0, w, h);
    return PhotoQuality.assessPhotoQuality(ctx.getImageData(0, 0, w, h).data, w, h, nw, nh);
  } catch (e) {
    console.warn('[e-Patong] Photo check skipped:', e.message);
    return { ok: true, blocked: false, issues: [] };
  }
}

// ── Small helpers ──────────────────────────────────────────────
// Names come from the model, so they are never put into the page as raw HTML.
function escapeHtml(text) {
  return String(text ?? '').replace(/[&<>"']/g, ch => (
    { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]
  ));
}
const round4 = (n) => Math.round(n * 10000) / 10000;           // 4 decimals, same as the database
// Whole percent, rounded DOWN — so "85%" is never shown for a scan that is not HIGH.
const pctOf  = (c) => Math.floor(Math.round(c * 10000) / 100);

// ── Run model inference ────────────────────────────────────────
// Returns the model's TOP 2 guesses (name + confidence 0–1).
// Only these numbers go to the server when the scan is checked.
// The photo itself is sent ONLY for a registered user, ONLY after the scan earned
// points (see sendPhotosForAdmin below). Guests' photos never leave the phone.
async function classify(imgEl) {
  const categories = [...Object.keys(EWASTE_DATA), OTHER_LABEL];   // the 10 + "Other"

  if (demoMode) {
    // Demo: make up two guesses so you can try all three levels
    const shuffled = [...categories].sort(() => Math.random() - 0.5);
    const c1 = 0.30 + Math.random() * 0.69;               // 30% – 99%
    const c2 = (1 - c1) * (0.2 + Math.random() * 0.7);    // part of what is left
    const share = (1 - c1 - c2) / (shuffled.length - 2);  // the rest is spread over the other categories
    const all = {};
    shuffled.forEach((n, i) => { all[n] = i === 0 ? c1 : i === 1 ? c2 : share; });
    return {
      top1: { name: shuffled[0], confidence: round4(c1) },
      top2: { name: shuffled[1], confidence: round4(c2) },
      all,                                                // every category's probability (used to combine 2 photos)
    };
  }

  // Real Teachable Machine inference
  const raw = await tmModel.predict(imgEl);
  // Use OUR exact names (the server compares plain text). Names were already checked in loadModel().
  const predictions = raw.map(p => ({ name: canonicalLabel(p.className), probability: p.probability }));
  if (predictions.some(p => !p.name)) throw new Error('The model returned a class name the app does not know.');
  predictions.sort((a, b) => b.probability - a.probability);
  const all = {};                                         // every category's probability (used to combine 2 photos)
  predictions.forEach((p) => { all[p.name] = p.probability; });
  return {
    top1: { name: predictions[0].name, confidence: round4(predictions[0].probability) },
    top2: { name: predictions[1].name, confidence: round4(predictions[1].probability) },
    all,
  };
}

// ── Pieces used by more than one level ─────────────────────────
// Every level has an ICON and TEXT (never colour alone).
const LEVEL_ICONS = { high: '✅', medium: '⚠️', low: '❌', other: '🔎' };

function levelBanner(level, title, text, icon) {
  return `
    <div class="level-banner level-${level}" role="status">
      <span class="level-icon" aria-hidden="true">${icon || LEVEL_ICONS[level]}</span>
      <div>
        <div class="level-title">${title}</div>
        ${text ? `<div class="level-text">${text}</div>` : ''}
      </div>
    </div>`;
}

function photoTipsHtml(open = false) {
  return `
    <details class="tips-details"${open ? ' open' : ''}>
      <summary>📸 Tips for a better photo</summary>
      <div class="tips-body">
        <div class="photo-tips-box">
          <ul class="photo-tips">
            <li>🖼️ Plain background</li>
            <li>💡 Good light</li>
            <li>1️⃣ One item only</li>
            <li>🔍 Fill the frame</li>
          </ul>
        </div>
      </div>
    </details>`;
}

function retakeButtonHtml() {
  const accurate = typeof AngleScan !== 'undefined' && AngleScan.isActive();
  return `<button class="btn btn-ghost btn-full retake-btn" data-action="retake">${accurate ? '📷 Start over (3 new photos)' : '📷 Retake photo'}</button>`;
}

// Accurate scan only: the 2 photos with what the model saw in each, and whether they agree.
function viewsSummaryHtml() {
  if (!lastMeta || lastMeta.count < 2) return '';
  const items = (lastMeta.perView || []).map((v) => `
    <div class="views-item">
      ${v.thumb ? `<img class="views-thumb" src="${escapeHtml(v.thumb)}" alt="${escapeHtml(v.label)} photo">` : ''}
      <div class="views-label">${escapeHtml(v.label)}</div>
      <div class="views-guess">${escapeHtml(displayName(v.name))} · ${pctOf(v.confidence)}%</div>
    </div>`).join('');
  return `
    <div class="views-summary">
      <div class="views-title">🎯 Checked from ${lastMeta.count} photos</div>
      <div class="views-row">${items}</div>
      <div class="views-text">${escapeHtml(lastMeta.text || '')}</div>
    </div>`;
}

function hazardAndDisposalHtml(data) {
  const hazards = (data.hazardous || []).map(h => escapeHtml(String(h)));
  return `
    <details class="safety-details">
      <summary>
        <span>⚠️ Hazards &amp; safe disposal</span>
        <span class="hazard-mini">${hazards.join(' · ')}</span>
      </summary>
      <div class="safety-body">
        <p style="font-size:0.88rem;color:var(--gray)">${data.disposal}</p>
        <div class="tsd-links mt-1">
          <a href="https://www.denr.gov.ph" target="_blank">🔗 DENR Website</a>
          <a href="https://emb.gov.ph/hazardouswaste/" target="_blank">🔗 EMB Hazardous Waste</a>
        </div>
      </div>
    </details>`;
}

// Put HTML into the result panel (and hide the "Results will appear here" card).
function showPanel(html) {
  const panel = document.getElementById('result-panel');
  document.getElementById('result-placeholder')?.classList.add('hidden');
  panel.innerHTML = html;
  panel.classList.remove('hidden');
  // On a phone the result is below the photo, so bring it into view.
  if (panel.scrollIntoView && window.matchMedia && window.matchMedia('(max-width: 800px)').matches) {
    panel.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }
}

// Forget the current result (new photo chosen, or "Retake photo").
function clearResult() {
  lastGuesses = null; pendingHigh = null; mediumRef = null; feedbackRef = null; lastMeta = null;
  const panel = document.getElementById('result-panel');
  panel.classList.add('hidden');
  panel.innerHTML = '';
  document.getElementById('result-placeholder')?.classList.remove('hidden');
}

// ── Photo is not good enough: say what is wrong, BEFORE scanning ──
// Hard problems (dark, washed out, blank): nothing to identify -> Retake only.
// Soft problems (blurry, small): the user may still choose "Scan anyway".
function renderQualityProblem(quality) {
  const reasons = quality.issues.map(i => escapeHtml(i.message)).join(' ');
  showPanel(`
    ${levelBanner('medium', "Let's try a better photo", reasons, '📷')}
    ${photoTipsHtml(true)}
    ${quality.blocked ? '' : '<button class="btn btn-ghost btn-full mt-2" data-action="scan-anyway">Scan anyway</button>'}
    ${retakeButtonHtml()}
  `);
}

// ── HIGH: the 3 condition questions (replace the old brightness guess) ──
function conditionFormHtml() {
  return `
    <div class="condition-form">
      <div class="cf-title">🔎 How is it right now?</div>
      <div class="cf-sub">3 quick questions. They decide the usability label and the peso range.</div>
      ${ConditionRules.QUESTIONS.map(q => `
        <fieldset class="q-block">
          <legend class="q-title">${escapeHtml(q.title)}</legend>
          <div class="choices">
            ${q.choices.map(c => `
              <label class="choice">
                <input type="radio" name="q-${q.key}" value="${c.value}">
                <span>${escapeHtml(c.text)}</span>
              </label>`).join('')}
          </div>
        </fieldset>`).join('')}
    </div>
    <div id="condition-result"></div>`;
}

// The user answered (or changed) a question
function onAnswerChange() {
  if (!pendingHigh) return;
  const answers = {};
  ConditionRules.QUESTIONS.forEach(q => {
    const picked = document.querySelector(`input[name="q-${q.key}"]:checked`);
    if (picked) answers[q.key] = picked.value;
  });

  const data      = pendingHigh.data;
  const condition = ConditionRules.decideCondition(answers);   // null until all 3 are answered
  pendingHigh.answers   = answers;
  pendingHigh.condition = condition;

  const resultBox = document.getElementById('condition-result');
  const valueEl   = document.getElementById('scrap-value');
  const saveBtn   = document.getElementById('save-btn');
  const hintEl    = document.getElementById('save-hint');

  if (!condition) {                       // not finished yet
    resultBox.innerHTML = '';
    valueEl.textContent = `₱${data.scrapMin} – ₱${data.scrapMax}`;
    if (saveBtn) saveBtn.disabled = true;
    if (hintEl)  hintEl.classList.remove('hidden');
    return;
  }

  resultBox.innerHTML = `
    <div class="condition-banner ${condition.status}">
      <div class="condition-banner-icon">${condition.icon}</div>
      <div>
        <div class="condition-title">${condition.label}</div>
        <div class="condition-desc">${condition.description}</div>
        <div class="condition-desc mt-1"><strong>Tip:</strong> ${data.usabilityNote}</div>
      </div>
    </div>`;
  const band = ConditionRules.bandFor(condition.status, data.scrapMin, data.scrapMax);
  valueEl.textContent = `₱${band.min} – ₱${band.max}`;
  if (saveBtn) saveBtn.disabled = false;
  if (hintEl)  hintEl.classList.add('hidden');
}

// ── "Other": not one of our 10 categories ──────────────────────
// Shared by the HIGH screen (the model said "Other") and the MEDIUM screen
// (the user picked "Other"). No peso value, no points, no condition questions.
function otherGuidanceHtml() {
  return `
    <div class="other-box">
      <div class="other-title">🗑️ What to do with it</div>
      <ul class="other-list">
        <li><strong>Not electronic</strong> (no plug, battery, or circuit)? It's probably not e-waste. Throw it away or recycle it the usual way.</li>
        <li><strong>Electronic, but not on our list</strong> (like a rice cooker, speaker, or electric fan)? It can still be e-waste. Don't throw it in the trash — take it to an e-waste collection point, or ask the Barangay Hall of Brgy. 49 Youngfield about collection days.</li>
      </ul>
      <div class="tsd-links mt-1">
        <a href="https://r8.emb.gov.ph" target="_blank" rel="noopener">📍 EMB Region 8 – Eastern Visayas</a>
        <a href="https://www.denr.gov.ph" target="_blank" rel="noopener">🔗 DENR Website</a>
      </div>
    </div>
    <div class="condition-banner not-checked mt-2">
      <div class="condition-banner-icon">ℹ️</div>
      <div><div class="condition-desc">No peso value or points for this one. Only the 10 listed categories earn points.</div></div>
    </div>`;
}

// HIGH + the model says "Other" (the server already recorded it: nothing to save)
function renderOther(guesses) {
  const pct = pctOf(guesses.top1.confidence);
  showPanel(`
    ${levelBanner('other', "This isn't one of our 10 categories",
      "It doesn't look like a phone, laptop, tablet, battery, charger, circuit board, monitor, keyboard, mouse, or TV.", '🔎')}
    ${viewsSummaryHtml()}
    <div class="result-item-name">${OTHER_INFO.icon} ${escapeHtml(OTHER_INFO.label)}</div>
    <div class="result-confidence">Confidence: <strong>${pct}%</strong>
      <div class="progress-bar mt-1" style="width:200px">
        <div class="progress-fill" style="width:${pct}%"></div>
      </div>
    </div>
    ${otherGuidanceHtml()}
    ${retakeButtonHtml()}
    ${feedbackBoxHtml('high', OTHER_LABEL)}
  `);
}

// ── "Was this right?" ──────────────────────────────────────────
// modelSaid = what the model answered. It is left out of the list (you can't
// "correct" the model with the same answer). For "Other", "Not e-waste" is left
// out too, because "Other" already covers it.
function feedbackOptionsHtml(modelSaid) {
  const skip = new Set([modelSaid]);
  if (modelSaid === OTHER_LABEL) skip.add('Not e-waste');
  const choices = Object.keys(EWASTE_DATA).map(n => [n, n])
    .concat([[OTHER_LABEL, 'Other e-waste (not in this list)'], ['Not e-waste', 'Not e-waste']])
    .filter(([value]) => !skip.has(value));
  return ['<option value="">What is it?</option>']
    .concat(choices.map(([value, text]) => `<option value="${escapeHtml(value)}">${escapeHtml(text)}</option>`))
    .join('');
}

function feedbackBoxHtml(kind, modelSaid) {
  if (!feedbackRef || demoMode) return '';
  if (kind === 'low') {
    return `
      <div class="feedback-box" id="feedback-box">
        <div class="fb-title">Do you know what it is? <span class="fb-optional">(optional)</span></div>
        <div class="fb-row">
          <select class="form-input" id="fb-actual" aria-label="What is it?">${feedbackOptionsHtml(modelSaid)}</select>
          <button class="btn btn-ghost btn-sm" data-action="fb-send">Send</button>
        </div>
      </div>`;
  }
  return `
    <div class="feedback-box" id="feedback-box">
      <div class="fb-title">Was this result right?</div>
      <div class="fb-row">
        <button class="btn btn-ghost btn-sm" data-action="fb-yes">👍 Yes</button>
        <button class="btn btn-ghost btn-sm" data-action="fb-no">👎 No</button>
      </div>
      <div class="fb-more hidden" id="fb-more">
        <div class="fb-row">
          <select class="form-input" id="fb-actual" aria-label="What is it really?">${feedbackOptionsHtml(modelSaid)}</select>
          <button class="btn btn-ghost btn-sm" data-action="fb-send">Send</button>
        </div>
      </div>
    </div>`;
}

async function sendFeedback(correct) {
  if (!feedbackRef) return;
  const box    = document.getElementById('feedback-box');
  const actual = document.getElementById('fb-actual')?.value || '';
  const isLow  = box && !box.querySelector('[data-action="fb-yes"]');
  if (isLow && !actual) { showToast('Pick what it is, or just skip this.', 'info'); return; }

  box?.querySelectorAll('button').forEach(b => { b.disabled = true; });
  try {
    const payload = { scan_ref: feedbackRef, correct };
    if (!correct && actual) payload.actual_category = actual;
    const result = await api.sendScanFeedback(payload);
    if (result.error) {
      showToast(result.error, 'error');
      box?.querySelectorAll('button').forEach(b => { b.disabled = false; });
      return;
    }
    feedbackRef = null;
    if (box) box.innerHTML = '<div class="fb-title">🙏 Thanks! This helps us improve the scanner.</div>';
  } catch (e) {
    showToast('Could not send your answer. Please try again.', 'error');
    box?.querySelectorAll('button').forEach(b => { b.disabled = false; });
  }
}

// ── HIGH: the normal result + the 3 condition questions ────────
function renderResult(guesses) {
  const { top1, top2 } = guesses;
  const data = EWASTE_DATA[top1.name] || EWASTE_DATA['Mobile Phone'];
  const pct  = pctOf(top1.confidence);

  // Remember what the Save button will send (the condition answers are filled in by the user)
  pendingHigh = { top1, top2, data, answers: {}, condition: null };

  showPanel(`
    ${levelBanner('high', 'High confidence', "We're sure about this one.")}
    ${viewsSummaryHtml()}
    <div class="result-item-name">${data.icon} ${escapeHtml(top1.name)}</div>
    <div class="result-confidence">Confidence: <strong>${pct}%</strong>
      <div class="progress-bar mt-1" style="width:200px">
        <div class="progress-fill" style="width:${pct}%"></div>
      </div>
    </div>

    ${conditionFormHtml()}

    <div class="result-stats">
      <div class="result-row">
        <span class="result-label">💰 Estimated scrap value</span>
        <span class="result-value accent" id="scrap-value">₱${data.scrapMin} – ₱${data.scrapMax}</span>
      </div>
      <div class="result-row">
        <span class="result-label">⭐ Points</span>
        <span class="result-value accent" id="pts-earned">+${data.points} pts (log in to earn)</span>
      </div>
    </div>
    ${hazardAndDisposalHtml(data)}

    <div class="mt-3" id="save-area">
      ${demoMode
        ? '<div class="alert alert-info">⚡ Demo mode — this scan is not saved and gives no points.</div>'
        : `<button class="btn btn-primary btn-full" id="save-btn" data-action="save" disabled>
             💾 Save Scan & Earn Points
           </button>
           <div class="text-sm mt-1" id="save-hint" style="color:var(--gray)">Answer the 3 questions above to save.</div>
           ${photoNoticeHtml()}`}
    </div>
  `);
}

// ── MEDIUM: "not fully sure" — user picks one of the 2 guesses ──
function renderMedium(guesses) {
  const { top1, top2 } = guesses;
  const d1 = infoFor(top1.name);
  const d2 = infoFor(top2.name);
  const p1 = pctOf(top1.confidence);
  const p2 = pctOf(top2.confidence);

  showPanel(`
    ${levelBanner('medium', "We're not fully sure about this one.", '')}
    ${viewsSummaryHtml()}
    <p class="guess-question">
      <strong>${escapeHtml(displayName(top1.name))} (${p1}%)</strong> or
      <strong>${escapeHtml(displayName(top2.name))} (${p2}%)</strong>. Which is it?
    </p>
    <div class="guess-buttons">
      <button class="guess-btn" data-action="pick" data-which="top1">
        <span class="guess-icon" aria-hidden="true">${d1.icon || '❔'}</span>
        <span class="guess-name">${escapeHtml(displayName(top1.name))}</span>
        <span class="guess-pct">${p1}%</span>
      </button>
      <button class="guess-btn" data-action="pick" data-which="top2">
        <span class="guess-icon" aria-hidden="true">${d2.icon || '❔'}</span>
        <span class="guess-name">${escapeHtml(displayName(top2.name))}</span>
        <span class="guess-pct">${p2}%</span>
      </button>
    </div>

    <div class="condition-banner not-checked mt-2">
      <div class="condition-banner-icon">ℹ️</div>
      <div><div class="condition-desc">Condition not checked. Try a clearer photo.</div></div>
    </div>

    ${photoTipsHtml()}
    ${photoNoticeHtml()}
    ${retakeButtonHtml()}
  `);
}

// ── MEDIUM, after the user picked: now show value and points ───
function renderPicked(name, result) {
  // "Other" has no peso value, points, or hazard list. (Without this check it would
  // fall through to the Mobile Phone numbers below.)
  if (name === OTHER_LABEL) {
    showPanel(`
      ${levelBanner('medium', 'You picked this one.', "We weren't fully sure, so we used your answer.")}
      <div class="result-item-name">${OTHER_INFO.icon} ${escapeHtml(OTHER_INFO.label)}</div>
      ${otherGuidanceHtml()}
      ${retakeButtonHtml()}
    `);
    return;
  }
  const data   = EWASTE_DATA[name] || EWASTE_DATA['Mobile Phone'];
  const scan   = result.scan || {};
  const min    = scan.scrap_value_min != null ? Number(scan.scrap_value_min) : data.scrapMin;
  const max    = scan.scrap_value_max != null ? Number(scan.scrap_value_max) : data.scrapMax;
  const points = result.pointsEarned;
  const note   = result.demo ? '<small style="color:var(--gray)">(demo — nothing saved)</small>'
               : result.isGuest ? '<small style="color:var(--gray)">(log in to earn)</small>' : '✅';

  showPanel(`
    ${levelBanner('medium', 'You picked this one.', "We weren't fully sure, so we used your answer.")}
    <div class="result-item-name">${data.icon} ${escapeHtml(name)}</div>

    <div class="condition-banner not-checked">
      <div class="condition-banner-icon">ℹ️</div>
      <div><div class="condition-desc">Condition not checked. Try a clearer photo.</div></div>
    </div>

    <div class="result-stats">
      <div class="result-row">
        <span class="result-label">💰 Estimated scrap value</span>
        <span class="result-value accent">₱${min} – ₱${max}</span>
      </div>
      <div class="result-row">
        <span class="result-label">⭐ Points</span>
        <span class="result-value accent" id="pts-earned">
          +${points} pts ${note}
        </span>
      </div>
    </div>
    ${hazardAndDisposalHtml(data)}
    ${retakeButtonHtml()}
  `);
}

// ── LOW: we could not identify it. No category, value, or points ──
function renderLow() {
  showPanel(`
    ${levelBanner('low', "We couldn't identify this item.", '')}
    ${viewsSummaryHtml()}
    ${photoTipsHtml(true)}
    ${retakeButtonHtml()}

    <div class="result-row mt-2" style="display:block">
      <div class="result-label mb-1">🗑️ What to do with it</div>
      <p style="font-size:0.88rem;color:var(--gray)">
        Don't throw electronics in the trash — they can contain harmful materials
        like lead and mercury. Take them to an e-waste collection point, or ask
        the Barangay Hall of Brgy. 49 Youngfield about collection days.
      </p>
      <div class="tsd-links mt-1">
        <a href="https://r8.emb.gov.ph" target="_blank" rel="noopener">📍 EMB Region 8 – Eastern Visayas</a>
        <a href="https://ncr.emb.gov.ph" target="_blank" rel="noopener">📍 EMB NCR – TSD Facilities Directory</a>
      </div>
    </div>
    ${feedbackBoxHtml('low')}
  `);
}

// ── Ask the SERVER for the level, then show the right screen ───
// The browser does NOT decide the level. It only draws what the server says.
// meta (Accurate scan only): { count, agree, text, perView } = how many photos were combined.
async function evaluateAndRender(guesses, meta = null) {
  const payload = {
    top1_category:   guesses.top1.name,
    top1_confidence: guesses.top1.confidence,
    top2_category:   guesses.top2.name,
    top2_confidence: guesses.top2.confidence,
  };
  if (meta) { payload.views_count = meta.count; payload.views_agree = meta.agree; }   // statistics only
  if (demoMode) payload.demo = true;       // demo: the server answers but saves nothing

  const verdict = await api.evaluateScan(payload);
  if (verdict.error) throw new Error(verdict.error);

  clearResult();
  lastGuesses = guesses;
  lastMeta    = meta;
  mediumRef   = verdict.level === 'medium' ? (verdict.scan_ref || null) : null;
  // LOW and HIGH-"Other" can both be rated ("Was this right?"). The server decides is_other.
  feedbackRef = (verdict.level === 'low' || verdict.is_other) ? (verdict.scan_ref || null) : null;

  if (verdict.level === 'high')   return verdict.is_other ? renderOther(guesses) : renderResult(guesses);
  if (verdict.level === 'medium') return renderMedium(guesses);
  return renderLow();
}

// ── Photo for the admin (registered users, scans that earned points) ──
// The admin can look at the photo of a scan that earned points, to verify it.
//   - Guests: NOTHING is sent.   - Demo mode: NOTHING is sent.
//   - The photo is shrunk (max 1024 px) and re-drawn as a JPEG. Re-drawing also
//     removes hidden data inside the file (like the GPS location of a phone photo).
//   - The server decides again whether the photo is allowed (routes/scanPhoto.js).
const PHOTO_MAX_SIDE = 1024;

function makePhotoBlob(imgEl) {
  return new Promise((resolve) => {
    try {
      const nw = imgEl.naturalWidth || imgEl.width, nh = imgEl.naturalHeight || imgEl.height;
      if (!nw || !nh) return resolve(null);
      const scale  = Math.min(1, PHOTO_MAX_SIDE / Math.max(nw, nh));
      const canvas = document.createElement('canvas');
      canvas.width  = Math.max(1, Math.round(nw * scale));
      canvas.height = Math.max(1, Math.round(nh * scale));
      const ctx = canvas.getContext('2d');
      ctx.imageSmoothingQuality = 'high';
      ctx.drawImage(imgEl, 0, 0, canvas.width, canvas.height);
      canvas.toBlob((blob) => resolve(blob), 'image/jpeg', 0.8);
    } catch (e) {
      console.warn('[e-Patong] Could not prepare the photo:', e.message);
      resolve(null);
    }
  });
}

// Prepare the photo(s) NOW (before the Save/pick click is sent), because the user could
// choose other photos while the request is still running.
// Returns a list of Promises of a Blob (or null): 1 for a Quick scan, 2 for an Accurate scan (front, back).
function preparePhotosForAdmin() {
  if (demoMode || !currentUser) return [];
  if (typeof AngleScan !== 'undefined' && AngleScan.isActive()) return AngleScan.blobPromises();
  return currentImage ? [makePhotoBlob(currentImage)] : [];
}

// Send ONE photo (slot 1 = front, 2 = back). Gives up quietly. Returns true when it was saved.
async function uploadOnePhoto(scanRef, blob, slot) {
  for (let attempt = 1; attempt <= 2; attempt++) {
    try {
      const result = await api.uploadScanPhoto(scanRef, blob, slot);
      if (result && result.success) return true;
      if (result && result.error) { console.warn('[e-Patong] Photo not saved:', result.error); return false; }
    } catch (e) {
      if (attempt === 2) console.warn('[e-Patong] Photo upload failed:', e.message);
      else await new Promise((r) => setTimeout(r, 1500));       // one quick retry (weak connection)
    }
  }
  return false;
}

// Send them after the server confirmed the points. Never blocks or breaks the scan:
// if it fails, the user is not told off — the admin just won't have that photo.
// The front photo goes first (the server wants it first); if it can't be saved, the others are skipped.
async function sendPhotosForAdmin(scanRef, photoPromises, pointsEarned) {
  if (!scanRef || !(pointsEarned > 0) || !currentUser) return;
  try {
    for (let i = 0; i < photoPromises.length; i++) {
      const blob = await photoPromises[i];
      if (!blob) { if (i === 0) return; continue; }
      const saved = await uploadOnePhoto(scanRef, blob, i + 1);
      if (!saved && i === 0) return;
    }
  } catch (e) {
    console.warn('[e-Patong] Photo upload skipped:', e.message);
  }
}

// A short, honest notice shown to REGISTERED users before they earn points.
function photoNoticeHtml() {
  if (demoMode || !currentUser) return '';
  const many = typeof AngleScan !== 'undefined' && AngleScan.isActive();
  return `<div class="text-sm mt-1 photo-notice" style="color:var(--gray)">🔒 When this scan earns points, your ${many ? '2 photos are' : 'photo is'} saved so the admin can check ${many ? 'them' : 'it'}. Guests' photos are never saved.</div>`;
}

// ── HIGH: save the scan and earn points ────────────────────────
async function saveScan() {
  if (!pendingHigh || !pendingHigh.condition) return;      // the 3 questions must be answered
  const btn = document.getElementById('save-btn');
  if (btn) { btn.disabled = true; btn.textContent = 'Saving...'; }

  const savedName    = pendingHigh.top1.name;      // pendingHigh is cleared below
  const photoPromises = preparePhotosForAdmin();   // registered users only (guests/demo -> none)
  try {
    const result = await api.saveScan({
      top1_category:   pendingHigh.top1.name,
      top1_confidence: pendingHigh.top1.confidence,
      top2_category:   pendingHigh.top2.name,
      top2_confidence: pendingHigh.top2.confidence,
      condition:       pendingHigh.answers,        // the server works out the label itself
      ...(lastMeta ? { views_count: lastMeta.count, views_agree: lastMeta.agree } : {}),   // Accurate scan: how many photos (statistics)
    });

    if (result.error) {
      showToast(result.error, 'error');
      if (result.level && result.level !== 'high' && lastGuesses) {
        // The admin changed the rules while this page was open: show the right screen.
        await evaluateAndRender(lastGuesses, lastMeta);
      } else if (btn) {
        btn.disabled = false; btn.textContent = '💾 Save Scan & Earn Points';
      }
      return;
    }

    pendingHigh = null;
    document.querySelectorAll('.condition-form input').forEach(i => { i.disabled = true; });
    document.getElementById('save-hint')?.classList.add('hidden');

    // Show exactly the peso range that was saved
    const saved = result.scan || {};
    if (saved.scrap_value_min != null) {
      const valueEl = document.getElementById('scrap-value');
      if (valueEl) valueEl.textContent = `₱${Number(saved.scrap_value_min)} – ₱${Number(saved.scrap_value_max)}`;
    }

    const saveArea = document.getElementById('save-area');
    if (saveArea) {
      saveArea.innerHTML = `<div class="alert alert-success">✅ Scan saved! You earned <strong>${result.pointsEarned} points</strong>. ${result.isGuest ? '<a href="/api/auth/google">Log in</a> to track your points.' : ''}</div>`;
      feedbackRef = result.scan_ref || null;
      saveArea.insertAdjacentHTML('afterend', feedbackBoxHtml('high', savedName));
    }
    // The server confirmed the points -> now send the photo for the admin (registered users only)
    sendPhotosForAdmin(result.scan_ref, photoPromises, result.pointsEarned);
    // Refresh points display if logged in
    if (result.pointsEarned > 0) {
      const ptsEl = document.getElementById('pts-earned');
      if (ptsEl) ptsEl.innerHTML = `<span style="color:var(--accent)">+${result.pointsEarned} pts ✅</span>`;
      showToast(`+${result.pointsEarned} points earned!`, 'success');
    } else {
      showToast('Scan saved! Log in to earn points.', 'info');
    }
  } catch (e) {
    showToast('Could not save scan. Is the server running?', 'error');
    if (btn) { btn.disabled = false; btn.textContent = '💾 Save Scan & Earn Points'; }
  }
}

// ── MEDIUM: the user tapped one of the two guesses ─────────────
async function pickGuess(which) {
  const guess = lastGuesses && lastGuesses[which];
  if (!guess) return;

  if (demoMode) {          // demo: show the screen, but nothing is saved and no points
    renderPicked(guess.name, { scan: {}, pointsEarned: 0, isGuest: true, demo: true });
    return;
  }
  if (!mediumRef) return;

  const buttons = document.querySelectorAll('.guess-btn');
  buttons.forEach(b => { b.disabled = true; });

  const ref          = mediumRef;                  // mediumRef is cleared below
  const photoPromises = preparePhotosForAdmin();   // registered users only (guests/demo -> none)
  try {
    const result = await api.confirmScan({ scan_ref: ref, chosen_category: guess.name });
    if (result.error) {
      showToast(result.error, 'error');
      buttons.forEach(b => { b.disabled = false; });
      return;
    }
    mediumRef = null;
    renderPicked(guess.name, result);
    // The server confirmed the points -> now send the photo for the admin (registered users only)
    sendPhotosForAdmin(ref, photoPromises, result.pointsEarned);
    if (result.is_other)              showToast('Thanks! "Other" items do not earn points.', 'info');
    else if (result.pointsEarned > 0) showToast(`+${result.pointsEarned} points earned!`, 'success');
    else                              showToast('Thanks! Log in to earn points.', 'info');
  } catch (e) {
    showToast('Could not save your answer. Is the server running?', 'error');
    buttons.forEach(b => { b.disabled = false; });
  }
}

// ── "Retake photo": clear everything so a new photo can be taken ─
function resetScan() {
  currentImage = null;
  clearResult();
  if (typeof AngleScan !== 'undefined') AngleScan.onReset();      // Accurate scan: back to photo 1 of 2

  const preview = document.getElementById('preview-img');
  preview.classList.add('hidden');
  preview.removeAttribute('src');
  document.getElementById('scan-box').classList.remove('has-image');
  if (!cameraMode) document.getElementById('scan-placeholder').classList.remove('hidden');

  const fileInput = document.getElementById('file-input');
  if (fileInput) fileInput.value = '';          // so choosing the same file again still works

  const box = document.getElementById('scan-box');
  if (box.scrollIntoView) box.scrollIntoView({ behavior: 'smooth', block: 'center' });
}

// One click handler for all buttons inside the result panel
function onResultClick(e) {
  const el = e.target.closest('[data-action]');
  if (!el) return;
  switch (el.dataset.action) {
    case 'pick':        pickGuess(el.dataset.which === 'top2' ? 'top2' : 'top1'); break;
    case 'retake':      resetScan(); break;
    case 'save':        saveScan(); break;
    case 'scan-anyway': runScan({ skipQuality: true }); break;
    case 'fb-yes':      sendFeedback(true); break;
    case 'fb-no':       document.getElementById('fb-more')?.classList.remove('hidden'); break;
    case 'fb-send':     sendFeedback(false); break;
  }
}

// ── LIVE GUIDE: the red / green light while the camera is on ──
// While the user moves the camera, we check the live picture a few times a
// second (see js/live-guide.js for the rules):
//     🔴 red    still unsure (or too dark / blurry / empty) -> keep adjusting
//     🟢 green  confident about a listed item -> ready to capture
//     🔵 blue   confident it is "Other" (not on our list)
// Green means a capture NOW would be HIGH confidence, because it uses the
// same photo check and the same cutoffs (asked from the server) as the real scan.
//
// Safe by design:
//   - one check at a time (the next one is planned only after the last finished)
//   - nothing runs while the browser tab is hidden or the camera is off
//   - nothing is sent to the server except the one read-only cutoffs request
//   - if anything fails, the camera and "Capture & Scan" still work as before
const LIVE_STATES = ['wait', 'red', 'green', 'other'];
let liveActive   = false;                        // is the guide running?
let liveRun      = 0;                            // counts starts, so an old start can never begin a second loop
let liveTimer    = null;
let liveStab     = null;                         // steadies the light (see live-guide.js)
let liveCutoffs  = { low: 0.60, high: 0.85 };    // replaced by the server's numbers
let liveLastText = '';                           // what the panel says now (rewritten only when it changes)

async function loadLiveCutoffs() {
  try {
    const res = await fetchWithTimeout('/api/scan/cutoffs', { credentials: 'include' }, 3000);
    liveCutoffs = LiveGuide.readCutoffs(await res.json());
  } catch (e) {
    liveCutoffs = LiveGuide.readCutoffs(null);   // the same safety-net numbers the server uses
    console.warn('[e-Patong] Live guide is using the default cutoffs:', e.message);
  }
}

async function startLiveGuide() {
  if (typeof LiveGuide === 'undefined') return;      // script missing: the camera works as before
  if (demoMode || modelFailed) return;               // demo = made-up answers; failed = scanner is off
  stopLiveGuide();                                   // never two loops at once
  const myRun  = ++liveRun;
  liveActive   = true;
  liveStab     = LiveGuide.createStabilizer();
  liveLastText = '';
  renderLive(LiveGuide.describeWaiting('Starting the camera…'));
  await loadLiveCutoffs();                           // the light must use the server's numbers
  if (!liveActive || myRun !== liveRun) return;      // the camera was stopped (or restarted) while we waited
  liveTimer = setTimeout(liveTick, LiveGuide.CONFIG.intervalMs);
}

function stopLiveGuide() {
  liveActive = false;
  if (liveTimer) { clearTimeout(liveTimer); liveTimer = null; }
  liveStab = null;
  liveLastText = '';
  const box = document.getElementById('scan-box');
  LIVE_STATES.forEach((st) => box?.classList.remove('live-' + st));
  document.getElementById('live-panel')?.classList.add('hidden');
  document.getElementById('live-badge')?.classList.add('hidden');
  document.getElementById('camera-scan-btn')?.classList.remove('is-ready');
}

// One round: check the live picture, then plan the next round.
async function liveTick() {
  if (!liveActive) return;
  let rest = LiveGuide.CONFIG.intervalMs;
  try {
    if (!document.hidden) await liveCheckFrame();    // tab in the background: skip, save battery
  } catch (e) {
    rest = LiveGuide.CONFIG.errorDelayMs;
    console.warn('[e-Patong] Live guide skipped one check:', e.message);
  }
  if (liveActive) liveTimer = setTimeout(liveTick, rest);
}

async function liveCheckFrame() {
  const video = document.getElementById('camera-video');
  if (modelFailed) { stopLiveGuide(); return; }
  if (!video || video.readyState < 2 || !video.videoWidth) {
    renderLive(LiveGuide.describeWaiting('Starting the camera…')); return;
  }
  if (!modelLoaded) { renderLive(LiveGuide.describeWaiting('Loading the AI model…')); return; }

  // 1) the same photo check the real scan uses (dark / washed out / blank / blurry)
  const quality = checkPhotoQuality(video);

  // 2) the model — skipped when the picture is already hopeless (saves battery)
  let top1 = null;
  if (!quality.blocked) {
    const guesses = await classify(video);
    if (!liveActive || !liveStab) return;            // the camera was stopped while the model was thinking
    top1 = guesses.top1;
  }

  // 3) decide, steady the light, show it
  const frame = LiveGuide.judgeFrame({ quality, top1, cutoffs: liveCutoffs, otherLabel: OTHER_LABEL });
  const shown = liveStab.push(frame);
  renderLive(LiveGuide.describe(shown, frame, liveCutoffs, { displayName, pctOf }));
}

function renderLive(view) {
  const box   = document.getElementById('scan-box');
  const panel = document.getElementById('live-panel');
  const badge = document.getElementById('live-badge');
  if (!box || !panel || !badge) return;

  // colors, on the frame, the panel and the badge
  LIVE_STATES.forEach((st) => {
    const on = view.state === st;
    box.classList.toggle('live-' + st, on);
    panel.classList.toggle('live-' + st, on);
    badge.classList.toggle('live-' + st, on);
  });
  panel.classList.remove('hidden');
  badge.classList.remove('hidden');

  // the words: rewritten ONLY when they change (a screen reader would read every refresh otherwise)
  const textKey = view.state + '|' + view.title + '|' + view.text;
  if (textKey !== liveLastText) {
    liveLastText = textKey;
    document.getElementById('live-title').textContent      = view.title;
    document.getElementById('live-text').textContent       = view.text;
    document.getElementById('live-badge-text').textContent = view.badge;
  }

  // the numbers: change on every check
  document.getElementById('live-meter-fill').style.width = view.meterPct + '%';
  document.getElementById('live-meter-cut').style.left   = (liveCutoffs.high * 100) + '%';
  document.getElementById('live-best').textContent       = view.bestText;

  // the Capture button glows when the picture is ready
  document.getElementById('camera-scan-btn')?.classList.toggle('is-ready', !!view.ready);
}

// ── Camera handling ────────────────────────────────────────────
async function startCamera() {
  try {
    stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' } });
    const video = document.getElementById('camera-video');
    video.srcObject = stream;
    video.classList.remove('hidden');
    document.getElementById('preview-img').classList.add('hidden');
    document.getElementById('scan-placeholder').classList.add('hidden');
    document.getElementById('camera-scan-btn').classList.remove('hidden');
    document.getElementById('stop-camera-btn').classList.remove('hidden');
    document.getElementById('start-camera-btn').classList.add('hidden');
    cameraMode = true;
    document.body.classList.add('cam-on');
    startLiveGuide().catch((e) => console.warn('[e-Patong] Live guide could not start:', e.message));   // red / green light (does nothing in demo mode)
  } catch (e) {
    showToast('Camera access denied or unavailable. Use image upload instead.', 'error');
  }
}

function stopCamera() {
  stopLiveGuide();                          // the light goes off with the camera
  if (stream) { stream.getTracks().forEach(t => t.stop()); stream = null; }
  document.getElementById('camera-video').classList.add('hidden');
  document.getElementById('scan-placeholder').classList.remove('hidden');
  document.getElementById('camera-scan-btn').classList.add('hidden');
  document.getElementById('stop-camera-btn').classList.add('hidden');
  document.getElementById('start-camera-btn').classList.remove('hidden');
  cameraMode = false;
  document.body.classList.remove('cam-on');
}

function captureFromCamera() {
  const video  = document.getElementById('camera-video');
  const canvas = document.createElement('canvas');
  canvas.width = video.videoWidth; canvas.height = video.videoHeight;
  canvas.getContext('2d').drawImage(video, 0, 0);
  const img = new Image();
  img.onload = async () => {
    // Accurate scan: the frame goes into the next free slot and the camera STAYS ON for the next angle
    if (typeof AngleScan !== 'undefined' && AngleScan.isActive()) { AngleScan.onCapturedImage(img); return; }
    currentImage = img;
    document.getElementById('preview-img').src = canvas.toDataURL();
    document.getElementById('preview-img').classList.remove('hidden');
    stopCamera();
    await runScan();
  };
  img.src = canvas.toDataURL();
}

// ── File upload handling ───────────────────────────────────────
function handleFileUpload(e) {
  // Accurate scan: one or several files fill the free slots (front, back)
  if (typeof AngleScan !== 'undefined' && AngleScan.isActive()) {
    AngleScan.onFiles(e.target.files).finally(() => { e.target.value = ''; });
    return;
  }
  const file = e.target.files[0];
  if (!file) return;
  const reader = new FileReader();
  reader.onload = (ev) => {
    const img = new Image();
    img.onload = () => {
      currentImage = img;
      document.getElementById('preview-img').src = ev.target.result;
      document.getElementById('preview-img').classList.remove('hidden');
      document.getElementById('scan-placeholder').classList.add('hidden');
      document.getElementById('scan-box').classList.add('has-image');
      clearResult();
    };
    img.src = ev.target.result;
  };
  reader.readAsDataURL(file);
}

// ── Run full scan pipeline ─────────────────────────────────────
async function runScan(options = {}) {
  if (modelFailed) { showToast("The scanner isn't available. Check your internet and refresh the page.", 'error'); return; }
  if (!currentImage) { showToast('Please upload or capture an image first.', 'info'); return; }
  if (!modelLoaded)  { showToast('Model is still loading...', 'info'); return; }

  // 1) Is the photo good enough? (dark / blank / blurry photos never reach the model)
  if (!options.skipQuality) {
    const quality = checkPhotoQuality(currentImage);
    if (!quality.ok) { renderQualityProblem(quality); return; }
  }

  const scanBtn = document.getElementById('scan-btn');
  const origText = scanBtn?.textContent;
  if (scanBtn) { scanBtn.disabled = true; scanBtn.textContent = '🔍 Scanning...'; }

  try {
    const guesses = await classify(currentImage);   // 2) the model (in the browser)
    await evaluateAndRender(guesses);               // 3) the server decides the level
  } catch (e) {
    showToast('We could not check this scan. Please try again.', 'error');
    console.error(e);
  } finally {
    if (scanBtn) { scanBtn.disabled = false; scanBtn.textContent = origText; }
  }
}

// ── Init page ──────────────────────────────────────────────────
document.addEventListener('DOMContentLoaded', async () => {
  // Buttons first, so they already react while the model is still loading
  // (runScan then shows "Model is still loading..." instead of doing nothing).
  document.getElementById('file-input')?.addEventListener('change', handleFileUpload);
  document.getElementById('scan-btn')?.addEventListener('click', () => {
    if (typeof AngleScan !== 'undefined' && AngleScan.isActive()) AngleScan.analyze();   // Accurate scan: analyze the 2 photos together
    else runScan();                                                                       // Quick scan: exactly as before
  });
  document.getElementById('start-camera-btn')?.addEventListener('click', startCamera);
  document.getElementById('stop-camera-btn')?.addEventListener('click', stopCamera);
  document.getElementById('camera-scan-btn')?.addEventListener('click', captureFromCamera);

  const panel = document.getElementById('result-panel');
  panel?.addEventListener('click', onResultClick);
  // A condition question was answered
  panel?.addEventListener('change', (e) => {
    if (e.target.matches('input[type="radio"][name^="q-"]')) onAnswerChange();
  });

  await initAuth();
  await Promise.all([loadModel(), loadCategoryValues()]);
});
