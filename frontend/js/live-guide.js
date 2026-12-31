// ============================================================
// e-Patong — Live guide (the red / green light on the camera)
//
// While the camera is on, the scan page checks the live picture a few times
// a second and tells the user if it is READY to capture:
//
//     🔴 RED    the system is still unsure (or the picture is too dark,
//               blurry, empty...)  -> keep moving the camera
//     🟢 GREEN  the system is confident about a listed e-waste type
//               -> ready to capture
//     🔵 BLUE   the system is confident it is "Other" (not on our list)
//               (blue, not green: green means "you can earn points")
//
// GREEN means: if you capture NOW, the scan will be HIGH confidence. So it
// uses the SAME rules the real scan uses:
//     - the photo passes js/photo-quality.js (not dark / washed out / blank / blurry)
//     - the model's top guess is one of the 10 categories (not "Other")
//     - its confidence is at or above the HIGH cutoff the admin set
//       (the page asks the server: GET /api/scan/cutoffs)
//
// Live guesses jump around from one frame to the next, so the light does not
// follow every single frame. It changes only after several frames agree:
//     RED -> GREEN  : 3 frames in a row, all confident about the SAME item
//     GREEN -> RED  : 2 frames in a row that are not confident
//
// This file has no browser code inside, so the same file can be tested in Node.
// scan.js does the camera and the screen; this file only DECIDES and WRITES the words.
// ============================================================
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.LiveGuide = factory();
}(typeof self !== 'undefined' ? self : this, function () {

  // Numbers you may tune (scan.js reads them every time, so a test can change them).
  const CONFIG = {
    intervalMs:   400,    // rest between two checks of the camera picture
    errorDelayMs: 1500,   // rest after a check failed
    needRed:      2,      // frames in a row before the light turns RED
    needGreen:    3,      // frames in a row (same item) before the light turns GREEN
    needOther:    3,      // frames in a row (same "Other") before the light turns BLUE
  };

  // Used ONLY if the server's cutoffs cannot be read. Same numbers as the
  // server's own safety net (backend/config/confidence.js).
  const FALLBACK_CUTOFFS = { low: 0.60, high: 0.85 };

  // Accepts the server's answer { low, high }. Anything odd -> the fallback.
  function readCutoffs(data) {
    const low  = data && typeof data.low  === 'number' ? data.low  : NaN;
    const high = data && typeof data.high === 'number' ? data.high : NaN;
    if (Number.isFinite(low) && Number.isFinite(high) && low > 0 && high <= 1 && low < high) {
      return { low, high };
    }
    return { ...FALLBACK_CUTOFFS };
  }

  // What to tell the user when the PICTURE is the problem (live wording).
  const QUALITY_TEXT = {
    too_dark:   "It's too dark. Move to a brighter spot.",
    too_bright: 'Too much light or glare. Move away from direct light.',
    blank:      "We can't see an item yet. Put it in front of the camera.",
    blurry:     'The picture is blurry. Hold steady and let the camera focus.',
    small:      'The picture is too small. Move closer.',
  };

  // ── 1) Judge ONE camera frame ────────────────────────────────
  // quality   : result of PhotoQuality.assessPhotoQuality (or null)
  // top1      : { name, confidence } the model's best guess for this frame (null if the model was not run)
  // cutoffs   : { low, high }
  // otherLabel: the model's "Other" class name
  // Returns   : { state: 'red'|'green'|'other', reason, label, best }
  function judgeFrame({ quality, top1, cutoffs, otherLabel }) {
    const best = top1 ? { name: top1.name, confidence: top1.confidence } : null;
    const issues = (quality && quality.issues) || [];

    // A "hard" problem (dark, washed out, blank): there is nothing to identify.
    const hard = issues.find((i) => i.level === 'hard');
    if (hard) return { state: 'red', reason: hard.code, best };

    // A "soft" problem (blurry, small): a capture would stop at "Let's try a better photo".
    const soft = issues.find((i) => i.level === 'soft');
    if (soft) return { state: 'red', reason: soft.code, best };

    if (!best) return { state: 'red', reason: 'unsure', best: null };

    if (best.confidence >= cutoffs.high) {
      return best.name === otherLabel
        ? { state: 'other', reason: 'other', label: best.name, best }
        : { state: 'green', reason: 'ready', label: best.name, best };
    }
    return { state: 'red', reason: 'unsure', best };
  }

  // ── 2) Steady the light ──────────────────────────────────────
  // push(frame) returns what the light should show NOW: { state, label } or null (nothing decided yet).
  function createStabilizer(config) {
    const cfg = config || CONFIG;          // read live, so changes to CONFIG count
    let shown = null;
    let pendingKey = null;
    let pendingCount = 0;

    const keyOf = (state, label) => (state === 'red' ? 'red' : state + ':' + label);
    const need  = (state) => (state === 'green' ? cfg.needGreen : state === 'other' ? cfg.needOther : cfg.needRed);

    return {
      push(frame) {
        const key = keyOf(frame.state, frame.label);
        if (key === pendingKey) pendingCount += 1;
        else { pendingKey = key; pendingCount = 1; }

        const shownKey = shown ? keyOf(shown.state, shown.label) : null;
        if (key !== shownKey) {
          // The very first answer is shown as RED at once (nothing to protect from flicker yet).
          const required = (shown === null && frame.state === 'red') ? 1 : need(frame.state);
          if (pendingCount >= required) shown = { state: frame.state, label: frame.label };
        }
        return shown;
      },
      reset() { shown = null; pendingKey = null; pendingCount = 0; },
    };
  }

  // ── 3) The words and numbers for the screen ──────────────────
  // helpers: { displayName(name), pctOf(confidence) } come from scan.js
  function describeWaiting(text) {
    return {
      state: 'wait', ready: false,
      badge: 'Looking…',
      title: 'Looking for an item…',
      text:  text || 'Point the camera at one e-waste item.',
      meterPct: 0, bestText: '',
    };
  }

  function describe(shown, frame, cutoffs, helpers) {
    if (!shown) return describeWaiting();
    const best = frame && frame.best;
    const meterPct = best ? Math.max(0, Math.min(100, Math.floor(best.confidence * 100))) : 0;
    const bestText = best
      ? 'Best guess: ' + helpers.displayName(best.name) + ' · ' + helpers.pctOf(best.confidence) + '%'
      : '';

    if (shown.state === 'green') {
      return {
        state: 'green', ready: true,
        badge: 'Ready to capture',
        title: 'Ready to capture!',
        text:  'Looks like ' + helpers.displayName(shown.label) + '. Tap the 📸 button now.',
        meterPct, bestText,
      };
    }

    if (shown.state === 'other') {
      return {
        state: 'other', ready: false,
        badge: 'Not on our list',
        title: "Looks like something that isn't on our list",
        text:  'You can still scan it, but "Other" items earn no points.',
        meterPct, bestText,
      };
    }

    // RED: say WHY, so the user knows what to change
    const reason = frame ? frame.reason : 'unsure';
    let text;
    if (QUALITY_TEXT[reason]) {
      text = QUALITY_TEXT[reason];
    } else if (best && best.confidence >= cutoffs.low) {
      text = 'Getting closer! Hold steady and try a slightly different angle or distance.';
    } else {
      text = 'Put one item in the middle, fill the frame, and use a plain background.';
    }
    return {
      state: 'red', ready: false,
      badge: 'Not sure yet',
      title: 'Not sure yet — keep adjusting',
      text, meterPct, bestText,
    };
  }

  return { CONFIG, FALLBACK_CUTOFFS, QUALITY_TEXT, readCutoffs, judgeFrame, createStabilizer, describeWaiting, describe };
}));
