const navEl = document.getElementById('manual-nav');
const contentEl = document.getElementById('manual-content');
const footerEl = document.getElementById('manual-footer');
const printBtn = document.getElementById('manual-print-btn');

let chapters = [];
let currentFile = 'README.md';

function escapeHtml(text) {
  return String(text)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function renderInline(md) {
  let out = escapeHtml(md);
  // Inline code
  out = out.replace(/`([^`]+)`/g, '<code>$1</code>');
  // Markdown links
  out = out.replace(/\[([^\]]+)\]\(([^)]+)\)/g, (_m, label, href) => {
    if (href.endsWith('.md')) {
      return `<a href="#${encodeURIComponent(href)}" data-manual-link="${escapeHtml(href)}">${label}</a>`;
    }
    return `<a href="${escapeHtml(href)}">${label}</a>`;
  });
  // Bold + italic
  out = out.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
  out = out.replace(/\*([^*]+)\*/g, '<em>$1</em>');
  return out;
}

function renderMermaidFlow(block) {
  const lines = block
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l && !/^flowchart\b/i.test(l));

  const labels = new Map();
  const edges = [];

  for (const line of lines) {
    // Capture node definitions like ID["Label\nLine2"]
    const nodeRe = /([A-Za-z0-9_]+)\["([^"]+)"\]/g;
    let m;
    while ((m = nodeRe.exec(line)) !== null) {
      labels.set(m[1], m[2].replace(/\\n/g, '\n'));
    }

    // Parse edge: A[...] -->|label| B[...] or A -->|label| B
    const edgeMatch = line.match(
      /^([A-Za-z0-9_]+)(?:\["[^"]+"\])?\s*-->(?:\|"?([^"|]+)"?\|)?\s*([A-Za-z0-9_]+)(?:\["[^"]+"\])?/
    );
    if (edgeMatch) {
      edges.push({
        from: edgeMatch[1],
        label: (edgeMatch[2] || '').trim(),
        to: edgeMatch[3],
      });
    }
  }

  if (!edges.length) {
    return `<pre><code>${escapeHtml(block)}</code></pre>`;
  }

  const rows = edges
    .map((e) => {
      const fromText = labels.get(e.from) || e.from;
      const toText = labels.get(e.to) || e.to;
      const isSource = /SOURCE/i.test(fromText);
      const isDest = /DESTINATION/i.test(toText);
      const arrowText = e.label ? `${escapeHtml(e.label)} &rarr;` : '&rarr;';
      return `
        <div class="flow-row">
          <div class="flow-node${isSource ? ' flow-node-source' : ''}">${escapeHtml(fromText)}</div>
          <span class="flow-arrow">${arrowText}</span>
          <div class="flow-node${isDest ? ' flow-node-dest' : ''}">${escapeHtml(toText)}</div>
        </div>
      `;
    })
    .join('');

  return `<div class="flow-diagram" aria-label="Value flow diagram">${rows}</div>`;
}

function renderMarkdown(md) {
  const lines = md.replace(/\r\n/g, '\n').split('\n');
  const html = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];

    // Blank line
    if (!line.trim()) {
      i++;
      continue;
    }

    // Fenced code block (including mermaid)
    if (line.trim().startsWith('```')) {
      const lang = line.trim().slice(3).trim().toLowerCase();
      i++;
      const buf = [];
      while (i < lines.length && !lines[i].trim().startsWith('```')) {
        buf.push(lines[i]);
        i++;
      }
      i++; // skip closing ```
      if (lang === 'mermaid') {
        html.push(renderMermaidFlow(buf.join('\n')));
      } else {
        html.push(`<pre><code>${escapeHtml(buf.join('\n'))}</code></pre>`);
      }
      continue;
    }

    // Display math block $$...$$
    if (line.trim().startsWith('$$') && line.trim().endsWith('$$') && line.trim().length > 4) {
      const eq = line
        .trim()
        .slice(2, -2)
        .replace(/\\text\{([^}]+)\}/g, '$1')
        .trim();
      html.push(`<div class="manual-equation">${escapeHtml(eq)}</div>`);
      i++;
      continue;
    }

    // Horizontal rule
    if (/^---+$/.test(line.trim())) {
      html.push('<hr />');
      i++;
      continue;
    }

    // Headings
    const hMatch = line.match(/^(#{1,4})\s+(.+)$/);
    if (hMatch) {
      const level = hMatch[1].length;
      html.push(`<h${level}>${renderInline(hMatch[2])}</h${level}>`);
      i++;
      continue;
    }

    // Blockquote
    if (line.trim().startsWith('>')) {
      const buf = [];
      while (i < lines.length && lines[i].trim().startsWith('>')) {
        buf.push(lines[i].trim().replace(/^>\s?/, ''));
        i++;
      }
      html.push(
        `<blockquote>${buf
          .filter(Boolean)
          .map((p) => `<p>${renderInline(p)}</p>`)
          .join('')}</blockquote>`
      );
      continue;
    }

    // Markdown table
    if (
      line.includes('|') &&
      i + 1 < lines.length &&
      /^\s*\|?[\s:-]+\|[\s|:-]+\s*$/.test(lines[i + 1])
    ) {
      const splitCells = (row) =>
        row
          .trim()
          .replace(/^\|/, '')
          .replace(/\|$/, '')
          .split('|')
          .map((c) => c.trim());
      const headers = splitCells(line);
      i += 2; // skip header + separator
      const bodyRows = [];
      while (i < lines.length && lines[i].includes('|') && lines[i].trim()) {
        bodyRows.push(splitCells(lines[i]));
        i++;
      }
      html.push(`
        <div class="table-wrap" style="margin: 12px 0 16px 0;">
          <table class="ledger-table">
            <thead>
              <tr>${headers.map((h) => `<th>${renderInline(h)}</th>`).join('')}</tr>
            </thead>
            <tbody>
              ${bodyRows
                .map((r) => `<tr>${r.map((c) => `<td>${renderInline(c)}</td>`).join('')}</tr>`)
                .join('')}
            </tbody>
          </table>
        </div>
      `);
      continue;
    }

    // Unordered list
    if (/^\s*[-*]\s+/.test(line)) {
      const items = [];
      while (i < lines.length && /^\s*[-*]\s+/.test(lines[i])) {
        items.push(`<li>${renderInline(lines[i].replace(/^\s*[-*]\s+/, ''))}</li>`);
        i++;
      }
      html.push(`<ul>${items.join('')}</ul>`);
      continue;
    }

    // Ordered list
    if (/^\s*\d+\.\s+/.test(line)) {
      const items = [];
      while (i < lines.length && /^\s*\d+\.\s+/.test(lines[i])) {
        items.push(`<li>${renderInline(lines[i].replace(/^\s*\d+\.\s+/, ''))}</li>`);
        i++;
      }
      html.push(`<ol>${items.join('')}</ol>`);
      continue;
    }

    // Paragraph
    const para = [];
    while (
      i < lines.length &&
      lines[i].trim() &&
      !/^(#{1,4}\s|```|>|\s*[-*]\s|\s*\d+\.\s|---+$|\$\$)/.test(lines[i])
    ) {
      para.push(lines[i].trim());
      i++;
    }
    html.push(`<p>${renderInline(para.join(' '))}</p>`);
  }

  return html.join('\n');
}

function renderSidebar() {
  navEl.innerHTML = chapters
    .map(
      (c) => `
        <button
          type="button"
          class="manual-nav-btn${c.file === currentFile ? ' active' : ''}"
          data-chapter-file="${escapeHtml(c.file)}"
        >
          ${escapeHtml(c.title)}
        </button>
      `
    )
    .join('');
}

function renderFooter() {
  const idx = chapters.findIndex((c) => c.file === currentFile);
  const prev = idx > 0 ? chapters[idx - 1] : null;
  const next = idx >= 0 && idx < chapters.length - 1 ? chapters[idx + 1] : null;

  footerEl.innerHTML = `
    <div>
      ${
        prev
          ? `<button type="button" class="btn btn-ghost btn-sm" data-chapter-file="${escapeHtml(prev.file)}">&larr; ${escapeHtml(prev.title)}</button>`
          : ''
      }
    </div>
    <div>
      ${
        next
          ? `<button type="button" class="btn btn-primary btn-sm" data-chapter-file="${escapeHtml(next.file)}">${escapeHtml(next.title)} &rarr;</button>`
          : ''
      }
    </div>
  `;
}

async function loadChapter(file) {
  const target = file || 'README.md';
  try {
    const res = await fetch(`/api/manual/${encodeURIComponent(target)}`);
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Could not load chapter.');
    chapters = data.chapters || chapters;
    currentFile = data.file;
    window.location.hash = encodeURIComponent(currentFile);
    renderSidebar();
    contentEl.innerHTML = renderMarkdown(data.markdown);
    renderFooter();
    window.scrollTo({ top: 0, behavior: 'smooth' });
  } catch (err) {
    contentEl.innerHTML = `<p class="muted">${escapeHtml(err.message)}</p>`;
  }
}

navEl.addEventListener('click', (e) => {
  const btn = e.target.closest('[data-chapter-file]');
  if (btn) loadChapter(btn.dataset.chapterFile);
});

footerEl.addEventListener('click', (e) => {
  const btn = e.target.closest('[data-chapter-file]');
  if (btn) loadChapter(btn.dataset.chapterFile);
});

contentEl.addEventListener('click', (e) => {
  const link = e.target.closest('[data-manual-link]');
  if (link) {
    e.preventDefault();
    loadChapter(link.dataset.manualLink);
  }
});

printBtn?.addEventListener('click', () => window.print());

const initialHash = decodeURIComponent(window.location.hash.replace(/^#/, ''));
loadChapter(initialHash || 'README.md');
