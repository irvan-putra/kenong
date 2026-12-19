// The approval page: one HTML document, no external assets, built from the queue
// at request time. Everything he can do here is one of the three answers the gate
// already understands, plus the two late choices.

import { readBlob } from './blobs.js';
import { imageSize } from './imagesize.js';
import { formatWib, nextSlotAfter, wibParts } from './time.js';

export function escapeHtml(value) {
  return String(value).replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;').replaceAll("'", '&#39;');
}

const STYLES = `
  :root { font-family: system-ui, sans-serif; color: #1d2a2c; background: #f5f4ef; line-height: 1.45; }
  * { box-sizing: border-box; }
  body { margin: 0 auto; max-width: 640px; padding: 14px 14px 40px; }
  h1 { font-size: 1.35rem; margin: 6px 0 2px; }
  h2 { font-size: 1.05rem; margin: 22px 0 10px; }
  p { margin: 0.35em 0 0.6em; }
  .muted { color: #54686a; font-size: 0.9rem; }
  .card { background: #fff; border: 1px solid #cbd8d1; border-radius: 12px; padding: 12px; margin: 12px 0; }
  .meta { font-size: 0.9rem; margin: 0 0 8px; }
  .meta strong { font-size: 1rem; }
  .state { display: inline-block; padding: 1px 8px; border-radius: 999px; background: #eef2ee; font-size: 0.8rem; }
  .state.waiting { background: #fdf1d8; }
  .state.late { background: #fbe0d8; }
  img { display: block; width: auto; max-width: 100%; height: auto; border-radius: 8px; border: 1px solid #dde5e0; margin: 6px 0 4px; }
  .dims { font-size: 0.82rem; color: #54686a; margin: 0 0 8px; }
  pre.caption { white-space: pre-wrap; overflow-wrap: anywhere; background: #f7f7f2; border: 1px solid #e2e6df; border-radius: 8px; padding: 10px; margin: 6px 0; font: inherit; font-size: 0.95rem; }
  textarea { width: 100%; min-height: 84px; padding: 9px; border: 1px solid #9daea5; border-radius: 8px; font: inherit; font-size: 0.95rem; }
  .actions { display: flex; gap: 8px; flex-wrap: wrap; margin-top: 10px; }
  button { font: inherit; font-size: 0.95rem; padding: 10px 14px; min-height: 44px; border-radius: 9px; border: 1px solid #176b60; background: #176b60; color: #fff; }
  button.quiet { background: #fff; color: #176b60; }
  button:disabled { opacity: 0.55; }
  .error { color: #a0341b; font-size: 0.88rem; min-height: 1em; margin: 6px 0 0; }
  ul { padding-left: 20px; margin: 6px 0; }
  li { margin: 4px 0; font-size: 0.93rem; }
  a { color: #176b60; }
`;

export function stateLabel(post) {
  switch (post.state) {
    case 'awaiting_approval':
      return { text: 'waiting for approval', className: 'waiting' };
    case 'late_choice':
      return { text: 'approved late: now or next', className: 'late' };
    case 'missed':
      return { text: 'missed its slot', className: 'late' };
    case 'approved':
      return { text: 'approved', className: '' };
    case 'posted':
      return { text: post.confirmed_at ? 'posted' : 'post it by hand', className: '' };
    case 'skipped':
      return { text: 'skipped', className: '' };
    default:
      return { text: post.state, className: '' };
  }
}

export function actionsFor(post) {
  switch (post.state) {
    case 'awaiting_approval':
      return [
        { action: 'approve', label: 'Approve' },
        { action: 'edit', label: 'Save caption', needsCaption: true },
        { action: 'skip', label: 'Skip', quiet: true },
      ];
    case 'late_choice':
    case 'missed':
      return [
        { action: 'now', label: 'Publish now' },
        { action: 'next', label: 'Next slot' },
        { action: 'skip', label: 'Skip', quiet: true },
      ];
    case 'posted':
      return [
        { action: 'done', label: 'Mark posted' },
        { action: 'skip', label: 'Skip', quiet: true },
      ];
    default:
      return [];
  }
}

async function sizeOf(post, dataDir) {
  try {
    const name = post.image.path.replace('blobs/', '');
    return imageSize(await readBlob(`${dataDir}/blobs`, name));
  } catch {
    return null;
  }
}

function card(post, { config, pageKey, size }) {
  const label = stateLabel(post);
  const account = config.accounts.find((candidate) => candidate.id === post.account);
  const note = account?.note ? ` <span class="muted">· ${escapeHtml(account.note)}</span>` : '';
  const imageUrl = `/approve/${encodeURIComponent(pageKey)}/image/${post.image.path.replace('blobs/', '')}`;
  const dimensions = size ? `${size.width} × ${size.height} px, shown at its full size` : 'size not readable from the file';
  const width = size ? ` width="${size.width}"` : '';
  const buttons = actionsFor(post)
    .map((button) => `<button type="button" data-action="${button.action}"${button.quiet ? ' class="quiet"' : ''}>${button.label}</button>`)
    .join('');
  const captionEditor =
    post.state === 'awaiting_approval'
      ? `<label class="muted" for="caption-${escapeHtml(post.id)}">Edit the caption</label>
      <textarea id="caption-${escapeHtml(post.id)}" data-caption>${escapeHtml(post.caption)}</textarea>`
      : '';
  const firstComment = post.first_comment ? `<p class="muted">First comment:</p><pre class="caption">${escapeHtml(post.first_comment)}</pre>` : '';
  return `<article class="card" data-post="${escapeHtml(post.id)}">
      <p class="meta"><strong>${escapeHtml(post.account)}</strong> · ${escapeHtml(post.platform)}${note}<br>
      <span class="muted">${escapeHtml(formatWib(new Date(post.scheduled_at)))}</span>
      <span class="state ${label.className}">${escapeHtml(label.text)}</span></p>
      <img src="${escapeHtml(imageUrl)}"${width} alt="The image for this post">
      <p class="dims">${escapeHtml(dimensions)}</p>
      <pre class="caption">${escapeHtml(post.caption)}</pre>
      ${firstComment}
      ${captionEditor}
      <div class="actions">${buttons}</div>
      <p class="error" role="status"></p>
    </article>`;
}

function oneLine(post) {
  const text = post.caption.replace(/\s+/g, ' ').trim();
  return text.length > 90 ? `${text.slice(0, 90)}…` : text;
}

export async function renderApprovalPage({ store, config, pageKey, dataDir, now = new Date() }) {
  const posts = store.posts();
  const waiting = posts.filter((post) => ['awaiting_approval', 'late_choice', 'missed'].includes(post.state)).sort((left, right) => left.scheduled_at.localeCompare(right.scheduled_at));
  const byHand = posts.filter((post) => post.state === 'posted' && post.delivery === 'reminder' && !post.confirmed_at).sort((left, right) => left.scheduled_at.localeCompare(right.scheduled_at));
  const upcoming = posts
    .filter((post) => post.state === 'approved' && new Date(post.scheduled_at).getTime() > now.getTime())
    .sort((left, right) => left.scheduled_at.localeCompare(right.scheduled_at))
    .slice(0, 10);
  const recent = posts
    .filter((post) => ['posted', 'skipped'].includes(post.state))
    .sort((left, right) => (right.published_at ?? right.updated_at).localeCompare(left.published_at ?? left.updated_at))
    .slice(0, 8);

  const sizes = new Map();
  for (const post of [...waiting, ...byHand]) {
    sizes.set(post.id, await sizeOf(post, dataDir));
  }

  const nextSlot = nextSlotAfter(now, config.slots);
  const headingCount = waiting.length + byHand.length;
  const summary = headingCount === 0 ? 'Nothing is waiting for you.' : `${headingCount} ${headingCount === 1 ? 'post needs' : 'posts need'} you.`;

  const waitingHtml = waiting.length ? waiting.map((post) => card(post, { config, pageKey, size: sizes.get(post.id) })).join('\n') : '<p class="muted">No drafts are waiting for approval.</p>';
  const byHandHtml = byHand.length ? byHand.map((post) => card(post, { config, pageKey, size: sizes.get(post.id) })).join('\n') : '<p class="muted">Nothing is waiting to be posted by hand.</p>';
  const upcomingHtml = upcoming.length
    ? `<ul>${upcoming.map((post) => `<li><strong>${escapeHtml(post.account)}</strong> · ${escapeHtml(formatWib(new Date(post.scheduled_at)))} · ${escapeHtml(oneLine(post))}</li>`).join('')}</ul>`
    : '<p class="muted">Nothing is approved for a future slot.</p>';
  const recentHtml = recent.length
    ? `<ul>${recent
        .map((post) => {
          return `<li>${escapeHtml(post.state)} · <strong>${escapeHtml(post.account)}</strong> · ${escapeHtml(formatWib(new Date(post.scheduled_at)))} · ${escapeHtml(oneLine(post))}</li>`;
        })
        .join('')}</ul>`
    : '<p class="muted">Nothing has gone out yet.</p>';

  const stamp = wibParts(now);
  return `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8">
    <meta name="viewport" content="width=device-width, initial-scale=1">
    <meta name="robots" content="noindex, nofollow">
    <title>Kenong · approval queue</title>
    <style>${STYLES}</style>
  </head>
  <body>
    <main>
    <h1>Kenong</h1>
    <p class="muted">${escapeHtml(summary)} Next slot ${escapeHtml(formatWib(nextSlot))}. Page built ${String(stamp.hour).padStart(2, '0')}:${String(stamp.minute).padStart(2, '0')} WIB. <a href="/approve/${encodeURIComponent(pageKey)}/">Reload</a></p>
    <h2>Waiting for you</h2>
    ${waitingHtml}
    <h2>To post by hand</h2>
    ${byHandHtml}
    <h2>Coming up</h2>
    ${upcomingHtml}
    <h2>Recent</h2>
    ${recentHtml}
    </main>
    <script>
      "use strict";
      const base = "/approve/${encodeURIComponent(pageKey)}";
      document.addEventListener("click", async (event) => {
        const button = event.target.closest("button[data-action]");
        if (!button) return;
        const card = button.closest("[data-post]");
        const note = card.querySelector(".error");
        const body = { post_id: card.dataset.post, action: button.dataset.action };
        if (button.dataset.action === "edit") {
          const field = card.querySelector("[data-caption]");
          body.caption = field ? field.value : "";
        }
        const buttons = card.querySelectorAll("button");
        buttons.forEach((each) => { each.disabled = true; });
        note.textContent = "";
        try {
          const response = await fetch(base + "/action", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify(body),
          });
          const result = await response.json();
          if (!response.ok) throw new Error(result.error || "HTTP " + response.status);
          location.reload();
        } catch (error) {
          buttons.forEach((each) => { each.disabled = false; });
          note.textContent = "Not saved: " + error.message;
        }
      });
    </script>
  </body>
</html>
`;
}
