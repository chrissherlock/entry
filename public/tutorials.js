import { initTheme } from '/theme.js';
import { initA11y } from '/a11y.js';

const grid = document.getElementById('tutorials-grid');

function escapeHtml(text) {
  return String(text ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function formatInline(text) {
  return escapeHtml(text)
    .replace(/`([^`]+)`/g, '<code>$1</code>')
    .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
    .replace(/\*([^*]+)\*/g, '<em>$1</em>');
}

function inferCourseTag(tut) {
  if (/personal/i.test(tut.id || '') || /personal/i.test(tut.title || '')) {
    return { label: 'Personal Finance', cls: 'env-pill env-prod' };
  }
  return { label: 'Small Business', cls: 'env-pill env-tutorial' };
}

async function loadTutorialsHub() {
  if (!grid) return;
  try {
    const res = await fetch('/api/v1/tutorials', { credentials: 'same-origin' });
    if (!res.ok) throw new Error('Could not load tutorials list.');
    const data = await res.json();
    const tutorials = Array.isArray(data.tutorials) ? data.tutorials : [];

    if (!tutorials.length) {
      grid.innerHTML =
        '<div class="card"><p class="muted" style="margin: 0;">No <code>.tutorial</code> files found in <code>tutorials/</code>.</p></div>';
      return;
    }

    grid.innerHTML = tutorials
      .map((tut) => {
        const tag = inferCourseTag(tut);
        const bg = tut.background || {};
        const highlights = Array.isArray(bg.highlights) ? bg.highlights.slice(0, 4) : [];
        const highlightsHtml = highlights.length
          ? `<ul class="tut-hub-highlights">${highlights.map((h) => `<li>${formatInline(h)}</li>`).join('')}</ul>`
          : '';
        const launchUrl = `/tutorial?tutorial=${encodeURIComponent(tut.id)}`;

        return `
          <article class="card tut-hub-card">
            <div class="tut-hub-card-top">
              <span class="${tag.cls}">${escapeHtml(tag.label)}</span>
              <span class="code muted" style="font-size: 12px;">${escapeHtml(tut.currency || 'AUD')} · ${escapeHtml(tut.monthCount || 12)} Months</span>
            </div>
            <h3 class="tut-hub-title">${escapeHtml(tut.title)}</h3>
            ${bg.tagline ? `<p class="tut-hub-tagline">${formatInline(bg.tagline)}</p>` : ''}
            ${bg.businessRundown ? `<p class="muted tut-hub-desc">${formatInline(bg.businessRundown)}</p>` : ''}
            <div class="tut-hub-stats">
              <span class="badge badge-system">${Number(tut.setupStepCount || 0)} Setup Steps</span>
              <span class="badge badge-asset">${Number(tut.stepCount || 0)} Transactions</span>
              <span class="badge badge-equity">${Number(tut.quizCount || 0)} Quizzes</span>
            </div>
            ${highlightsHtml}
            <div class="tut-hub-footer">
              <span class="muted" style="font-size: 12px;">${escapeHtml(tut.location || '')}</span>
              <a href="${launchUrl}" class="btn btn-primary btn-sm">
                Launch Tutorial &rarr;
              </a>
            </div>
          </article>
        `;
      })
      .join('');
  } catch (err) {
    grid.innerHTML = `<div class="card"><p class="err" style="margin: 0;">${escapeHtml(err.message)}</p></div>`;
  }
}

initA11y();
initTheme();
loadTutorialsHub();
