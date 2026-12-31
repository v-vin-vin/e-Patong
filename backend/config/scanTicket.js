// ============================================================
// "Claim ticket" for a scan
// After the server saves a scan it hands the browser a ticket:
//     <scan id>.<stamp>
// The stamp can only be made by the server (it uses the server secret) and it
// is tied to the signed-in user (or to "guest"). So a person can only act on
// the scan THEY just made — guessing another scan's id does not work.
//
// Used by:  routes/scan.js (confirm, feedback)  and  routes/scanPhoto.js (photo)
// ============================================================
const crypto = require('crypto');

const TICKET_SECRET = process.env.SESSION_SECRET || 'epatong_secret';

function stampFor(scanId, userId) {
  return crypto.createHmac('sha256', TICKET_SECRET)
    .update(`scan:${scanId}:${userId || 0}`).digest('hex');
}
function makeScanRef(scanId, userId) {
  return `${scanId}.${stampFor(scanId, userId)}`;
}
// Returns the scan id if the ticket is genuine for this user, otherwise null.
function readScanRef(ref, userId) {
  if (typeof ref !== 'string' || !/^\d{1,10}\.[0-9a-f]{64}$/.test(ref)) return null;
  const [idText, stamp] = ref.split('.');
  const a = Buffer.from(stamp, 'hex');
  const b = Buffer.from(stampFor(idText, userId), 'hex');
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
  return Number(idText);
}

module.exports = { makeScanRef, readScanRef };
