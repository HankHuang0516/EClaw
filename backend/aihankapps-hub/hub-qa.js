/* global window, document, fetch, crypto */
(function () {
  'use strict';
  const API = '/api/aihankapps/hub/qa/timehut';
  const LEGACY_BATCH = 'timehut-batch01';
  // Private feedback stays in memory, including drafts retained across Hub refreshes.
  const drafts = new Map(), pending = new Map(), mounts = new WeakMap();
  const foldedMedia = new Set();
  const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const t = k => window.HubQaText.t(k);
  const keyFor = (batch, item, revision) => JSON.stringify([batch, item, revision]);
  const rowBatch = row => row.batch || LEGACY_BATCH;
  function groupRows(rows) {
    const grouped = new Map();
    for (const row of rows) {
      const key = keyFor(rowBatch(row), row.item);
      if (!grouped.has(key)) grouped.set(key, []);
      grouped.get(key).push(row);
    }
    return grouped;
  }
  async function request(url, options) {
    const r = await fetch(url, Object.assign({ credentials: 'same-origin', cache: 'no-store' }, options));
    const value = await r.json();
    if (!r.ok || !value.success) { const e = new Error(value.error || 'QA_UNAVAILABLE'); e.status = r.status; throw e; }
    return value;
  }
  function stamp(s) { return new Date(s).toLocaleString(document.documentElement.lang || 'zh-TW', { timeZone: 'Asia/Taipei' }); }
  const paged = b => Number.isSafeInteger(b.itemCount) && b.itemCount >= 0;
  const versioned = b => typeof b?.batchVersion === 'string';
  const itemCount = b => paged(b) ? b.itemCount : b.items.length;
  const emptyPage = total => ({ items: [], nextOffset: 0, hasMore: total > 0, total });
  async function readPage(batch, page) {
    const offset = page.nextOffset;
    const next = await request(API + '/items?batch=' + encodeURIComponent(batch.id) + '&offset=' + offset);
    if (next.total !== itemCount(batch) || (versioned(batch) && next.batchVersion !== batch.batchVersion)) {
      throw new Error('QA_SNAPSHOT_CHANGED');
    }
    if (next.batch !== batch.id || !Array.isArray(next.items) || next.nextOffset !== offset + next.items.length ||
        next.nextOffset > next.total || next.hasMore !== (next.nextOffset < next.total) || (next.hasMore && !next.items.length)) {
      throw new Error('QA_ITEMS_CURSOR');
    }
    const items = page.items.concat(next.items);
    if (new Set(items.map(i => i.id)).size !== items.length) throw new Error('QA_ITEMS_DUPLICATE');
    return { items, nextOffset: next.nextOffset, hasMore: next.hasMore, total: next.total };
  }
  function coverageContent(b) {
    return '<div class="tbl-wrap"><table class="tbl"><thead><tr><th>' + t('dimension') + '</th><th>Android</th><th>iOS</th></tr></thead><tbody>' + Object.entries(b.coverage || {}).map(([k, v]) => '<tr><th>' + esc(k) + '</th>' + ['android', 'ios'].map(p => '<td>' + (v[p] ? esc(v[p].passed + ' / ' + v[p].denominator + ' · ' + v[p].percent.toFixed(4) + '%') : '—') + '</td>').join('') + '</tr>').join('') + '</tbody></table></div><p>' + esc(b.coverageNote) + '</p>';
  }
  function keepAnchor(host, change) {
    const scroller = document.scrollingElement;
    const visible = el => {
      const rect = el?.getBoundingClientRect?.();
      return rect && rect.bottom > 0 && rect.top < window.innerHeight;
    };
    const focused = document.activeElement;
    const anchor = host.contains(focused) && visible(focused) ? focused :
      Array.from(host.querySelectorAll('.qa-item, .qa-completed summary')).find(visible);
    const top = anchor?.getBoundingClientRect().top;
    change();
    if (scroller && anchor?.isConnected && anchor.getClientRects().length) {
      scroller.scrollTop += anchor.getBoundingClientRect().top - top;
    }
  }
  function mount(host) {
    const owner = {};
    mounts.set(host, owner);
    const alive = () => host.isConnected && mounts.get(host) === owner;
    host.innerHTML = '<section class="card qa-review"><h2>' + t('title') + '</h2><p role="status">' + t('loading') + '</p></section>';
    let batches = [], active, comments = new Map(), results = new Map(), generation = 0;
    const pages = new Map(), reading = new Set(), expanded = new Set();
    const signatures = new WeakMap(), cardWindows = new WeakMap();
    let rendered = false, refreshRun, historySignature;
    async function load(revalidate = false) {
      const ticket = ++generation;
      // A publication between comment pages must not mix snapshots or skip history.
      for (let attempt = 0; attempt < 3; attempt++) {
        let cursor = '0', all = [], answer, signature, changed = false;
        const seen = new Set([cursor]);
        do {
          try { answer = await request(API + '?after=' + encodeURIComponent(cursor) + '&summary=1'); }
          catch (err) { if (!alive() || ticket !== generation) return; throw err; }
          if (!alive() || ticket !== generation) return;
          const snapshot = JSON.stringify([answer.batch, answer.batches, answer.activeBatchId]);
          if (signature !== undefined && signature !== snapshot) { changed = true; break; }
          signature = snapshot;
          all = all.concat(answer.comments);
          cursor = String(answer.nextCursor);
          if (answer.hasMore && seen.has(cursor)) throw new Error('QA_CURSOR_STALLED');
          seen.add(cursor);
        } while (answer.hasMore);
        if (changed) continue;
        const nextBatches = answer.batches || (answer.batch ? [answer.batch] : []);
        const activeId = answer.activeBatchId === undefined ? (answer.batch && answer.batch.reviewState !== 'archived' ? answer.batch.id : null) : answer.activeBatchId;
        const nextActive = nextBatches.find(b => b.id === activeId && b.reviewState !== 'archived');
        const priorPages = new Map(pages);
        let nextPages;
        try {
          nextPages = await Promise.all(nextBatches.map(async b => {
            const previous = priorPages.get(b.id), oldBatch = batches.find(old => old.id === b.id);
            if (!paged(b)) return { items: b.items, nextOffset: b.items.length, hasMore: false };
            if (!previous && b !== nextActive && !expanded.has(b.id)) return;
            if (previous && oldBatch) {
              const unchanged = versioned(b) ? b.batchVersion === oldBatch.batchVersion && b.itemCount === oldBatch.itemCount :
                !(revalidate && b === nextActive) && JSON.stringify(oldBatch) === JSON.stringify(b);
              if (unchanged) return previous;
            }
            // Read only the existing window again. At the end of a batch,
            // also admit the next page of newly published items automatically.
            let page = emptyPage(b.itemCount);
            const loaded = previous?.nextOffset || 0;
            if (page.hasMore) {
              do { page = await readPage(b, page); } while (page.hasMore && page.nextOffset < loaded);
              if (page.hasMore && page.nextOffset === loaded && previous && !previous.hasMore) page = await readPage(b, page);
            }
            return page;
          }));
        } catch (err) {
          if (!alive() || ticket !== generation) return;
          if (err.message === 'QA_SNAPSHOT_CHANGED') continue;
          throw err;
        }
        if (!alive() || ticket !== generation) return;
        if (pages.size !== priorPages.size || [...pages].some(([id, page]) => priorPages.get(id) !== page)) continue;
        const sameLayout = rendered && active?.id === nextActive?.id && batches.length === nextBatches.length &&
          batches.every((b, index) => b.id === nextBatches[index].id);
        batches = nextBatches;
        active = nextActive;
        pages.clear();
        batches.forEach((b, index) => { if (nextPages[index]) pages.set(b.id, nextPages[index]); });
        const rows = JSON.stringify([all, answer.results]);
        if (rows !== historySignature) {
          historySignature = rows;
          comments = groupRows(all);
          results = groupRows(answer.results);
        }
        if (!sameLayout) paint();
        else keepAnchor(host, update);
        return true;
      }
      throw new Error('QA_SNAPSHOT_CHANGED');
    }
    function media(b, i, attrs, editable) {
      const box = '<div class="qa-media"><button type="button" class="btn" data-qa-play="' + esc(i.id) + '"' + attrs + '>' + t('play') + '</button><span role="status"></span></div>';
      if (!editable) return box;
      const open = foldedMedia.has(keyFor(b.id, i.id, i.revision)) ? '' : ' open';
      return '<details class="qa-media-disclosure"' + open + '><summary><span class="qa-media-expand">' + t('expandMedia') + '</span><span class="qa-media-collapse">' + t('collapseMedia') + '</span></summary>' + box + '</details>';
    }
    function feedback(b, i) {
      const cs = comments.get(keyFor(b.id, i.id)) || [];
      const rs = results.get(keyFor(b.id, i.id)) || [];
      const timeline = cs.map(c => ({ at: c.created_at, title: t('comment') + ' #' + c.id + ' · ' + t(c.decision), body: c.body, revision: c.revision })).concat(rs.map(r => ({ at: r.created_at, title: t('result') + (r.comment_id ? ' · #' + r.comment_id : ''), body: r.body, revision: r.revision }))).sort((a, b) => new Date(a.at) - new Date(b.at));
      return {
        // Hank's rule (2026-11-24): once he has reviewed the active batch, an item without comments is approved.
        // Archived batches already carry their recorded results, so the hint only belongs on the active batch.
        note: b === active && !cs.some(c => c.revision === i.revision) ? t('noFeedback') : '',
        count: timeline.length,
        list: timeline.map(c => '<li><b>' + esc(c.title) + '</b><time>' + esc(stamp(c.at)) + (c.revision ? ' · ' + esc(c.revision) : '') + '</time><p>' + esc(c.body) + '</p></li>').join('')
      };
    }
    function item(b, i, editable, history) {
      const id = 'qa-' + encodeURIComponent(b.id) + '-' + encodeURIComponent(i.id);
      const attrs = ' data-qa-batch="' + esc(b.id) + '" data-qa-item="' + esc(i.id) + '" data-qa-revision="' + esc(i.revision) + '"';
      return '<article class="qa-item' + (editable ? '' : ' qa-archived') + '" id="' + esc(id) + '"><h3>' + esc(i.id + ' · ' + i.title) + '</h3><p class="qa-state">' + esc(i.status) + '</p><dl><dt>' + t('before') + '</dt><dd>' + esc(i.before) + '</dd><dt>' + t('after') + '</dt><dd>' + esc(i.after) + '</dd></dl>' + media(b, i, attrs, editable) + '<p class="hint">' + esc(i.releaseStatus) + '</p>' + '<p class="qa-feedback-note"' + (history.note ? '' : ' hidden') + '>' + esc(history.note) + '</p><details class="qa-feedback-history"' + (history.count ? ' open' : '') + '><summary>' + t('history') + ' (' + history.count + ')</summary><ol class="qa-history">' + history.list + '</ol></details>' + (editable ? '<form' + attrs + '><label for="' + esc(id) + '-decision">' + t('decision') + '</label><select id="' + esc(id) + '-decision" name="decision"><option value="comment">' + t('comment') + '</option><option value="changes">' + t('changes') + '</option><option value="approve">' + t('approve') + '</option></select><label for="' + esc(id) + '-body">' + t('write') + '</label><textarea id="' + esc(id) + '-body" name="body" maxlength="4000" rows="3" required></textarea><div class="qa-submit"><button type="submit" class="btn is-primary">' + t('submit') + '</button><span role="status" aria-live="polite"></span></div></form>' : '') + '</article>';
    }
    function updatedLine(b) {
      return t('updated') + ' ' + stamp(b.updatedAt);
    }
    function progress(b) {
      return '<p class="qa-phase">' + esc(b.phaseSummary) + '</p><details><summary>' + t('coverage') + '</summary><div class="qa-coverage-content">' + coverageContent(b) + '</div></details><p class="hint qa-updated">' + esc(updatedLine(b)) + '</p>';
    }
    function batchContent(b) {
      return progress(b) + '<p class="qa-release-policy">' + esc(b.releasePolicy) + '</p><div class="qa-items"></div>' +
        '<div class="qa-pagination" hidden><button class="btn" type="button" data-qa-more>' + t('loadMore') + '</button><span role="status"></span></div>';
    }
    function setText(node, text) {
      if (node.textContent !== text) node.textContent = text;
    }
    function updateProgress(section, b) {
      setText(section.querySelector('.qa-phase'), b.phaseSummary || '');
      const content = section.querySelector('.qa-coverage-content'), html = coverageContent(b);
      if (signatures.get(content) !== html) { content.innerHTML = html; signatures.set(content, html); }
      setText(section.querySelector('.qa-updated'), updatedLine(b));
    }
    function updateCards(section, b) {
      const page = pages.get(b.id), previousWindow = cardWindows.get(section);
      if (previousWindow?.page === page && previousWindow?.comments === comments) return;
      cardWindows.set(section, { page, comments });
      const items = page?.items || [], grid = section.querySelector('.qa-items');
      const existing = new Map(Array.from(grid.children, card => [card.dataset.qaCard, card]));
      items.forEach((i, index) => {
        const history = feedback(b, i);
        let card = existing.get(i.id);
        existing.delete(i.id);
        const itemSignature = JSON.stringify(i), historySignature = JSON.stringify(history);
        const previous = card && signatures.get(card);
        if (previous?.item !== itemSignature) {
          card?.remove();
          const holder = document.createElement('div');
          holder.innerHTML = item(b, i, b === active, history);
          card = holder.children[0];
          card.dataset.qaCard = i.id;
          grid.insertBefore(card, grid.children[index] || null);
          bindCard(card, b, i);
        } else {
          if (grid.children[index] !== card) grid.insertBefore(card, grid.children[index] || null);
          if (previous.history !== historySignature) {
            const note = card.querySelector('.qa-feedback-note'), details = card.querySelector('.qa-feedback-history');
            note.hidden = !history.note;
            note.textContent = history.note;
            details.querySelector('summary').textContent = t('history') + ' (' + history.count + ')';
            details.querySelector('ol').innerHTML = history.list;
            if (history.count && !previous.count) details.open = true;
          }
        }
        signatures.set(card, { item: itemSignature, history: historySignature, count: history.count });
      });
      existing.forEach(card => card.remove());
    }
    function updatePagination(section, b, failed = false) {
      const controls = section.querySelector('.qa-pagination'), busy = reading.has(b.id), page = pages.get(b.id);
      controls.hidden = !paged(b) || !(busy || failed || (page ? page.hasMore : b.itemCount));
      controls.querySelector('button').disabled = busy;
      setText(controls.querySelector('[role="status"]'), busy ? t('loading') : failed ? t('pageFailed') : '');
    }
    async function loadMore(section, batchId) {
      const b = batches.find(b => b.id === batchId);
      if (!b || !paged(b) || reading.has(batchId)) return;
      const previous = pages.get(batchId), from = previous || emptyPage(b.itemCount);
      if (!from.hasMore) return;
      reading.add(batchId);
      updatePagination(section, b);
      let failed = false;
      try {
        const page = await readPage(b, from);
        if (!alive()) return;
        const current = batches.find(batch => batch.id === batchId);
        if (pages.get(batchId) === previous && JSON.stringify(current) === JSON.stringify(b)) {
          pages.set(batchId, page);
          const node = batchSections().find(el => el.dataset.qaBatch === batchId);
          if (node) keepAnchor(host, () => updateCards(node, current));
        }
      } catch (err) {
        failed = true;
      } finally {
        reading.delete(batchId);
        if (alive()) {
          const current = batches.find(batch => batch.id === batchId);
          const node = batchSections().find(el => el.dataset.qaBatch === batchId);
          if (current && node) updatePagination(node, current, failed);
        }
      }
    }
    const batchSections = () => Array.from(host.querySelectorAll('.qa-active, .qa-completed'));
    function update() {
      if (!batches.length) return;
      if (!active) updateProgress(host.querySelector('.qa-progress'), batches[0]);
      batchSections().forEach(section => {
        const b = batches.find(b => b.id === section.dataset.qaBatch);
        updateProgress(section, b);
        setText(section.querySelector('.qa-release-policy'), b.releasePolicy || '');
        if (b !== active) setText(section.children[0], t('archivedBatch') + ' · ' + b.id + ' (' + itemCount(b) + ')');
        updateCards(section, b);
        updatePagination(section, b);
      });
    }
    function paint() {
      rendered = true;
      if (!batches.length) { host.innerHTML = '<section class="card qa-review"><h2>' + t('title') + '</h2><p>' + t('empty') + '</p></section>'; return; }
      const history = batches.filter(b => b !== active);
      host.innerHTML = '<section class="card qa-review"><header class="card-h"><div><h2>' + t(active ? 'title' : 'nextTitle') + '</h2><p>' + t(active ? 'activeIntro' : 'historyIntro') + '</p></div></header><p class="note">' + t('pending') + '</p>' + (active ? '<section class="qa-active" data-qa-batch="' + esc(active.id) + '"><h3>' + esc(active.id) + '</h3>' + batchContent(active) + '</section>' : '<p>' + t('noNewReview') + '</p><section class="qa-progress">' + progress(batches[0]) + '</section><p>' + t('replyToAlert') + '</p>') + history.map(b => '<details class="qa-completed" data-qa-batch="' + esc(b.id) + '"' + (expanded.has(b.id) ? ' open' : '') + '><summary></summary>' + batchContent(b) + '</details>').join('') + '</section>';
      batchSections().forEach(section => {
        const id = section.dataset.qaBatch;
        section.querySelector('[data-qa-more]').onclick = () => loadMore(section, id);
        if (id === active?.id) return;
        section.ontoggle = () => {
          if (!alive() || !section.isConnected) return;
          if (section.open) {
            expanded.add(id);
            if (!pages.has(id)) loadMore(section, id);
          } else expanded.delete(id);
        };
      });
      update();
    }
    function bindCard(card, b, i) {
      const form = card.querySelector('form');
      if (form) {
        const batchId = form.dataset.qaBatch, id = form.dataset.qaItem, revision = form.dataset.qaRevision;
        const key = keyFor(batchId, id, revision), saved = drafts.get(key);
        const current = () => alive() && form.isConnected;
        const button = form.querySelector('button'), status = form.querySelector('[role="status"]');
        if (saved) { form.elements.body.value = saved.body; form.elements.decision.value = saved.decision; }
        if (pending.has(key)) {
          button.disabled = true;
          // A refreshed form follows only the lock, never the old response/status.
          pending.get(key).then(() => { if (current()) button.disabled = false; });
        }
        const remember = () => {
          const old = drafts.get(key), body = form.elements.body.value, decision = form.elements.decision.value;
          if (!old || old.body !== body || old.decision !== decision) drafts.set(key, { body, decision, requestId: crypto.randomUUID() });
        };
        form.oninput = () => { if (current()) { remember(); status.textContent = ''; } };
        form.onchange = form.oninput;
        form.onsubmit = async e => {
          e.preventDefault();
          if (!current() || pending.has(key)) return;
          remember();
          const d = drafts.get(key);
          if (!d.body.trim()) { status.textContent = t('required'); return; }
          button.disabled = true; status.textContent = t('sending');
          const send = request(API + '/comments', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ batch: batchId, item: id, revision, ...d }) });
          // Resolve this lock on either outcome; submit handles errors below.
          const lock = send.then(() => {}, () => {});
          pending.set(key, lock);
          lock.then(() => { if (pending.get(key) === lock) pending.delete(key); });
          try {
            await send;
            if (!current()) return;
            if (drafts.get(key) === d) {
              drafts.delete(key);
              form.elements.body.value = '';
              form.elements.decision.value = 'comment';
              status.textContent = t('saved');
            }
            const ticket = generation + 1;
            try { await load(); }
            catch (err) { if (current() && ticket === generation) status.textContent = t('loadFailed'); }
          } catch (err) {
            if (current()) status.textContent = t(err.status === 409 ? 'stale' : 'failed');
          } finally {
            if (pending.get(key) === lock) pending.delete(key);
            if (current()) button.disabled = pending.has(key);
          }
        };
      }
      const button = card.querySelector('[data-qa-play]');
      function showMedia() {
        if (!alive() || !button.isConnected || button.hidden) return;
        const box = button.parentElement, image = document.createElement('img');
        image.alt = i.id + ' · ' + i.title + ' · ' + t('before') + ' / ' + t('after'); image.loading = 'lazy';
        const status = box.querySelector('[role="status"]');
        status.textContent = t('loading');
        image.onload = () => { if (alive() && button.isConnected) status.textContent = ''; };
        image.onerror = () => { if (alive() && button.isConnected) { status.textContent = t('mediaFailed'); image.remove(); button.hidden = false; } };
        image.src = API + '/media/' + encodeURIComponent(i.id) + '?batch=' + encodeURIComponent(b.id) + '&v=' + encodeURIComponent(i.sha256);
        button.hidden = true; box.appendChild(image);
      }
      button.onclick = showMedia;
      if (b !== active) return;
      const disclosure = button.closest('.qa-media-disclosure');
      const key = keyFor(b.id, i.id, i.revision);
      let deferred = foldedMedia.has(key);
      disclosure.ontoggle = () => {
        if (!alive() || !disclosure.isConnected) return;
        if (!disclosure.open) {
          foldedMedia.add(key);
          return;
        }
        foldedMedia.delete(key);
        if (deferred) {
          deferred = false;
          showMedia();
        }
      };
      if (!deferred) showMedia();
    }
    owner.refresh = () => {
      if (!refreshRun) {
        const ticket = generation + 1;
        refreshRun = load(true).catch(() => {
          if (alive() && ticket === generation && !rendered) host.innerHTML = '<section class="card qa-review"><h2>' + t('title') + '</h2><p role="alert">' + t('loadFailed') + '</p></section>';
        }).finally(() => { refreshRun = null; });
      }
      return refreshRun;
    };
    owner.refresh();
  }
  window.HubQa = { mount, keepAnchor, refresh: host => mounts.get(host)?.refresh() };
})();
