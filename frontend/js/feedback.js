document.addEventListener('DOMContentLoaded', async () => {
  const user = await initAuth();
  const form = document.getElementById('feedback-form');
  const note = document.getElementById('feedback-note');
  const stars = [...document.querySelectorAll('.stars button')];
  let rating = 0;

  const say = (text, type) => { note.textContent = text; note.className = `alert alert-${type}`; };
  const paint = () => stars.forEach((s, i) => {
    s.classList.toggle('on', i < rating);
    s.setAttribute('aria-pressed', i + 1 === rating);
  });

  if (user && user.role === 'admin') {
    form.classList.add('hidden');
    return say('Admins read feedback in the Admin panel, under Feedback.', 'info');
  }
  stars.forEach((s, i) => s.addEventListener('click', () => { rating = i + 1; paint(); }));

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (!rating) return say('Choose a star rating first.', 'error');
    const button = form.querySelector('[type=submit]');
    button.disabled = true;
    try {
      const res = await fetchWithTimeout('/api/feedback', {
        method: 'POST', credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ rating, category: form.category.value, message: form.message.value }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error);
      form.reset(); rating = 0; paint();
      say('Thank you! Your feedback was sent.', 'success');
    } catch (err) {
      say(err.message || 'Could not send your feedback.', 'error');
    }
    button.disabled = false;
  });
});
