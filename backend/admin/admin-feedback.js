// Admin: list of system feedback (uses $, loaders, adminApi from admin.js)
(function () {
  let page = 1;
  const el = (tag, text, cls) => Object.assign(document.createElement(tag), { textContent: text, className: cls || '' });

  async function load() {
    const box = $('feedback-list');
    try {
      const d = await adminApi(`/feedback?page=${page}`);
      $('feedback-summary').textContent = d.total ? `${d.total} response(s), average ${d.average} out of 5` : 'No feedback yet.';
      box.replaceChildren(...d.rows.map((f) => {
        const card = el('div', '', 'card mb-2');
        card.append(
          el('div', `${'★'.repeat(f.rating)}${'☆'.repeat(5 - f.rating)}  ${f.category}`, 'card-title'),
          el('p', f.message),
          el('div', `${f.name ? `${f.name} (${f.email})` : 'Guest'}, ${new Date(f.created_at).toLocaleString()}`, 'card-sub'));
        return card;
      }));
      $('feedback-page').textContent = `Page ${d.page} of ${d.pages}`;
      $('feedback-prev').disabled = d.page <= 1;
      $('feedback-next').disabled = d.page >= d.pages;
    } catch (e) {
      $('feedback-summary').textContent = 'Could not load feedback.';
    }
  }

  loaders.feedback = () => { page = 1; load(); };
  $('feedback-prev').addEventListener('click', () => { page--; load(); });
  $('feedback-next').addEventListener('click', () => { page++; load(); });
})();
