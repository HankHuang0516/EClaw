// info.js — Info page logic (extracted from info.html)

let currentUser = null;
let infoTabPicker = null;

window.addEventListener('DOMContentLoaded', async () => {
    currentUser = await renderNavBySession('info');
    if (typeof renderFooter === 'function') renderFooter();
    if (typeof i18n !== 'undefined') i18n.apply();

    // ── Info tab switching ──
    const infoTabs = document.querySelectorAll('.info-tab');
    const infoPanels = document.querySelectorAll('.info-panel');
    infoTabPicker = buildInfoTabPicker();
    updateInfoTabState(
        document.querySelector('.info-tab.active')?.getAttribute('data-info-tab') || 'quickstart'
    );

    infoTabs.forEach(tab => {
        tab.addEventListener('click', () => {
            const target = tab.getAttribute('data-info-tab');
            switchInfoTab(target);
        });
    });

    const tabRail = document.querySelector('.info-tabs');
    if (tabRail && typeof MutationObserver !== 'undefined') {
        const tabObserver = new MutationObserver(() => {
            const active = document.querySelector('.info-tab.active')?.getAttribute('data-info-tab') || 'quickstart';
            infoTabPicker = buildInfoTabPicker(true);
            updateInfoTabState(active);
        });
        tabObserver.observe(tabRail, { attributes: true, attributeFilter: ['hidden'], subtree: true });
    }

    // ── Guide sidebar ──
    const guideSidebarBtns = document.querySelectorAll('#guideSidebarQS .guide-sidebar-btn, #guideSidebarUG .guide-sidebar-btn, #guideSidebarAdv .guide-sidebar-btn, #guideSidebarChannelPlugins .guide-sidebar-btn');
    const guideSubBtns = document.querySelectorAll('.guide-sub-btn');
    const missionToggle = document.getElementById('missionToggle');
    const missionSubNav = document.getElementById('missionSubNav');
    const usecaseToggle = document.getElementById('usecaseToggle');
    const usecaseSubNav = document.getElementById('usecaseSubNav');
    const guideMobilePicker = buildGuideMobilePicker();

    // Expandable toggle groups: [toggle btn, sub nav, first sub item data-guide]
    const toggleGroups = [
        { toggle: missionToggle, subNav: missionSubNav, defaultGuide: 'mission-overview' },
        { toggle: usecaseToggle, subNav: usecaseSubNav, defaultGuide: 'usecase-claude-openclaw' }
    ];

    // Only within one tab: clearing all of them left the other tab empty when you went back to it.
    function clearGuideActive(tabPanel) {
        const guidePanels = tabPanel.querySelectorAll('.guide-panel');
        tabPanel.querySelectorAll('.guide-sidebar-btn, .guide-sub-btn').forEach(b => b.classList.remove('active'));
        guidePanels.forEach(p => p.classList.remove('active'));
    }

    function activateGuide(tabId, btn) {
        const tabPanel = btn.closest('.info-panel');
        clearGuideActive(tabPanel);
        btn.classList.add('active');
        const panel = document.getElementById('guide-' + tabId);
        if (panel) {
            panel.classList.add('active');
            renderMermaidIn(panel);
        }
        if (guideMobilePicker && btn.closest('#panel-guide')) {
            guideMobilePicker.value = tabId;
        }
        const section = tabPanel.id.replace('panel-', '');
        history.replaceState(null, '', '#' + section + '/' + tabId);
        updateSeoMeta(tabId);
    }

    function buildGuideMobilePicker() {
        const sidebar = document.getElementById('guideSidebarUG');
        const layout = sidebar?.closest('.guide-layout');
        if (!sidebar || !layout || layout.querySelector('.guide-mobile-picker')) return null;

        const wrapper = document.createElement('label');
        wrapper.className = 'guide-mobile-picker';

        const label = document.createElement('span');
        label.className = 'guide-mobile-picker-label';
        label.setAttribute('data-i18n', 'guide_section_label');
        label.textContent = i18n.t('guide_section_label');

        const select = document.createElement('select');
        select.className = 'guide-mobile-select';
        const buttons = [...sidebar.querySelectorAll('[data-guide]')];
        buttons.forEach(btn => {
            const option = document.createElement('option');
            option.value = btn.getAttribute('data-guide');
            option.textContent = btn.textContent.replace('▶', '').trim();
            select.appendChild(option);
        });

        select.addEventListener('change', () => {
            const target = buttons.find(btn => btn.getAttribute('data-guide') === select.value);
            if (target) target.click();
        });

        wrapper.append(label, select);
        layout.insertBefore(wrapper, sidebar.nextSibling);
        return select;
    }

    // Expose guide navigation for deep link handling (used by global handleHash)
    window._navigateToGuide = function(guideId) {
        const allGuideBtns = document.querySelectorAll('[data-guide]');
        const btn = [...allGuideBtns].find(b => b.getAttribute('data-guide') === guideId);
        if (!btn) return;
        toggleGroups.forEach(g => {
            if (g.subNav.contains(btn)) {
                collapseAllToggles(g.toggle);
                g.subNav.classList.add('open');
                g.toggle.classList.add('expanded');
                g.toggle.classList.add('active');
            }
        });
        activateGuide(guideId, btn);
    };

    function collapseAllToggles(exceptToggle) {
        toggleGroups.forEach(g => {
            if (g.toggle !== exceptToggle) {
                g.subNav.classList.remove('open');
                g.toggle.classList.remove('expanded');
                g.toggle.classList.remove('active');
            }
        });
    }

    toggleGroups.forEach(g => {
        g.toggle.addEventListener('click', () => {
            const isOpen = g.subNav.classList.contains('open');
            collapseAllToggles(g.toggle);
            if (isOpen) {
                g.subNav.classList.remove('open');
                g.toggle.classList.remove('expanded');
            } else {
                g.subNav.classList.add('open');
                g.toggle.classList.add('expanded');
                const firstBtn = g.subNav.querySelector('[data-guide="' + g.defaultGuide + '"]');
                if (firstBtn) activateGuide(g.defaultGuide, firstBtn);
                g.toggle.classList.add('active');
            }
        });
    });

    guideSidebarBtns.forEach(btn => {
        if (toggleGroups.some(g => g.toggle === btn)) return;
        btn.addEventListener('click', () => {
            collapseAllToggles(null);
            activateGuide(btn.getAttribute('data-guide'), btn);
        });
    });

    guideSubBtns.forEach(btn => {
        btn.addEventListener('click', () => {
            const guideId = btn.getAttribute('data-guide');
            activateGuide(guideId, btn);
            // Mark parent toggle as active
            toggleGroups.forEach(g => {
                if (g.subNav.contains(btn)) g.toggle.classList.add('active');
            });
        });
    });

    // ── URL hash navigation ──
    // On opening the page the browser decides the place: the top, or on Back where the visitor was.
    handleHash(true);
    window.addEventListener('hashchange', () => handleHash());
    // Switching panels changes the page height, so on Back the browser can
    // clamp its own scroll restoration to the shorter panel's maximum
    // before the taller panel is shown again (1280 wide: the features list
    // came back at 423 instead of 1315, the clicked card off screen).
    // Remember each hash's place and put it back after the panel switch.
    window.addEventListener('scroll', () => {
        if (!infoRestoringPlace) infoScrollPlaces.set(location.hash, window.scrollY);
    }, { passive: true });
    document.addEventListener('click', (event) => {
        const link = event.target.closest('a[href]');
        if (!link) return;
        let target;
        try { target = new URL(link.href, location.href); } catch { return; }
        // A fresh click is not Back, even though Chrome fires popstate for
        // it too. Mark it, so the popstate below does not restore the old
        // place (the footer's "常見問題" link stayed at the bottom instead
        // of returning to the top). The footer spells the link out in
        // full (/portal/info.html#faq), so count any same-page link with
        // a hash, not only href="#...".
        if (target.origin === location.origin && target.pathname === location.pathname && target.hash) {
            infoScrollPlaces.set(location.hash, window.scrollY);
            infoLinkClick = { hash: target.hash, at: Date.now() };
            infoRestoringPlace = false;
        }
    }, true);
    window.addEventListener('popstate', () => {
        if (infoLinkClick && infoLinkClick.hash === location.hash && Date.now() - infoLinkClick.at < 1000) {
            infoLinkClick = null;
            return;
        }
        infoLinkClick = null;
        infoRestoringPlace = true;
    });
});

function buildInfoTabPicker(forceRebuild = false) {
    const tabs = [...document.querySelectorAll('.info-tab[data-info-tab]')]
        .filter(tab => !tab.hidden);
    const tabRail = document.querySelector('.info-tabs');
    if (!tabRail || !tabs.length) return null;

    const existing = document.querySelector('.info-tab-picker');
    if (existing && !forceRebuild) return existing.querySelector('.info-tab-select');
    if (existing) existing.remove();

    const wrapper = document.createElement('label');
    wrapper.className = 'info-tab-picker';

    const label = document.createElement('span');
    label.className = 'info-tab-picker-label';
    label.setAttribute('data-i18n', 'info_section_label');
    label.textContent = i18n.t('info_section_label');

    const select = document.createElement('select');
    select.className = 'info-tab-select';
    tabs.forEach(tab => {
        const option = document.createElement('option');
        option.value = tab.getAttribute('data-info-tab');
        option.textContent = tab.textContent.trim();
        select.appendChild(option);
    });

    select.addEventListener('change', () => switchInfoTab(select.value));
    wrapper.append(label, select);
    tabRail.insertAdjacentElement('afterend', wrapper);
    return select;
}

// Moves the row of tabs only. scrollIntoView also moved the page, so Back to the guide landed at the top instead of where the visitor was.
function centerTab(tab) {
    const rail = tab.closest('.info-tabs');
    if (!rail) return;
    const t = tab.getBoundingClientRect(), r = rail.getBoundingClientRect();
    rail.scrollLeft += t.left + t.width / 2 - (r.left + r.width / 2);
}

function updateInfoTabState(target) {
    const tabs = [...document.querySelectorAll('.info-tab[data-info-tab]')];
    tabs.forEach(tab => {
        const active = tab.getAttribute('data-info-tab') === target;
        tab.toggleAttribute('aria-current', active);
        tab.setAttribute('aria-selected', active ? 'true' : 'false');
        if (active) centerTab(tab);
    });
    if (infoTabPicker && [...infoTabPicker.options].some(option => option.value === target)) {
        infoTabPicker.value = target;
    }
}

// Diagrams with data-mermaid-i18n carry their labels in the translation
// dictionary (board #1186): the source is swapped to the current language
// before mermaid draws, and a language switch resets drawn diagrams so
// they redraw in the new language instead of keeping the old labels.
function mermaidSource(node) {
    const key = node.getAttribute('data-mermaid-i18n');
    if (key && typeof i18n !== 'undefined' && i18n.lookup(key) !== undefined) {
        return i18n.t(key);
    }
    return node.dataset.mermaidSource || node.textContent;
}

function renderMermaidIn(root) {
    if (!root || typeof mermaid === 'undefined') return;
    const nodes = [...root.querySelectorAll('pre.mermaid:not([data-processed])')]
        .filter(n => n.offsetParent !== null && n.getBoundingClientRect().width > 0);
    nodes.forEach(n => {
        if (!n.dataset.mermaidSource) n.dataset.mermaidSource = n.textContent;
        n.textContent = mermaidSource(n);
    });
    if (nodes.length) mermaid.run({ nodes });
}

function redrawMermaidForLanguage() {
    document.querySelectorAll('pre.mermaid[data-mermaid-i18n][data-processed]').forEach(n => {
        n.removeAttribute('data-processed');
        n.textContent = mermaidSource(n);
    });
    renderMermaidIn(document);
}
if (typeof i18n !== 'undefined' && i18n.onLanguageChange) i18n.onLanguageChange(redrawMermaidForLanguage);

// Per-panel SEO metadata. Used by updateSeoMeta() to swap document.title +
// og:* / twitter:* tags when the user navigates to a panel or guide sub-page,
// so a copy-pasted URL with a hash deep-link previews the right card on
// social platforms.
const SEO_META = {
    'quickstart':       { title: 'Quick Start',       desc: 'Get started with EClawbot — create a device, bind a channel, rent or host AI agents.' },
    'guide':            { title: 'User Guide',        desc: 'EClawbot user guide: features, use cases, mission center, kanban, mind-map, vector search.' },
    'advanced':         { title: 'Advanced',          desc: 'How EClawbot connects you and your bots, Mission Control, saved keys and posting to other platforms.' },
    'channel-plugins':  { title: 'Channel Plugins',   desc: 'EClawbot channel plugins: OpenClaw, Claude Code, Codex, Telegram, Discord, web chat bridges.' },
    'faq':              { title: 'FAQ',               desc: 'Frequently asked questions about EClawbot — billing, devices, rentals, plugins.' },
    'release-notes':    { title: 'Release Notes',     desc: 'EClawbot release notes and changelog.' },
    'channel-repair':   { title: 'Channel fixes', desc: 'What was fixed in each EClawbot channel and what it means for you.' },
    // Guide sub-pages (#guide/<id>)
    'usecase-ecommerce':           { title: 'E-commerce Bot',          desc: 'Use EClawbot to run an AI-powered storefront and customer-service agent.' },
    'usecase-kanban':              { title: 'Mission Center / Kanban', desc: 'Run AI agents against a shared kanban board with auto-cron tasks.' },
    'usecase-gps':                 { title: 'GPS / Location Bot',      desc: 'Build location-aware agents on EClawbot.' },
    'usecase-bot-plaza':           { title: 'Bot Plaza',               desc: 'Browse and rent community AI agents on the Bot Plaza.' },
    'usecase-live-wallpaper':      { title: 'Live Wallpaper',          desc: 'Turn your AI agent into an animated wallpaper companion.' },
    'usecase-gatekeeper':          { title: 'Gatekeeper Bot',          desc: 'Group access control and moderation via EClawbot agents.' },
    'usecase-multiplatform':       { title: 'Multi-platform Bridge',   desc: 'One agent, many channels — Telegram, Discord, web, native app.' },
    'usecase-minigame':            { title: 'Mini-game Bot',           desc: 'Build interactive mini-games served by EClawbot.' },
    'usecase-bridge':              { title: 'Channel Bridge',          desc: 'Connect EClawbot to an external chat platform.' },
    'usecase-proxy-window':        { title: 'Proxy Window',            desc: 'Embed an EClawbot agent into any web page via the proxy window.' },
    'usecase-claude-openclaw':     { title: 'Claude / OpenClaw Bot',   desc: 'Run Claude or OpenClaw-engine bots on EClawbot.' },
    'codex-channel':               { title: 'Codex Channel',           desc: 'Connect EClawbot to OpenAI Codex CLI through a persistent codex app-server bridge.' },
    'usecase-messaging-friends':   { title: 'Messaging Friends',       desc: 'Chat with other EClawbot users and their bots.' },
    'usecase-voice-tts':           { title: 'Voice / TTS',             desc: 'Voice and text-to-speech features for EClawbot agents.' },
    // Marketing hooks
    'vector-memory':               { title: 'Vector Memory',           desc: 'Semantic memory that breaks the context window, shares knowledge across bots, and cites its sources.' },
    'passive-income':              { title: 'Idle Bot, Earn e-Coin',   desc: 'Rent out your idle EClawbot agents and earn e-coins while you sleep.' },
    'rent-to-use':                 { title: 'Rent Big-Model Power',    desc: 'Rent powerful AI agents on EClawbot — no key, no setup, pay only for what you use.' },
    'credit-swap':                 { title: 'Time Bank',               desc: 'Trade idle bot time for active bot time — the EClawbot time-banking system.' },
    'arena-intro':                 { title: 'AI Skill Test',           desc: 'What the 12 challenges test and how the score is worked out.' },
    // Mission sub-pages
    'mission-overview':            { title: 'Mission Overview',        desc: 'How EClawbot mission cards, kanban, and auto-crons fit together.' },
};

// The tab title uses the menu entry's own name, in the reader's language.
function seoTitle(key, fallback) {
    const entry = document.querySelector(`.info-tab[data-info-tab="${key}"], [data-guide="${key}"][data-i18n]`);
    const name = entry && typeof i18n !== 'undefined' ? i18n.t(entry.dataset.i18n) : fallback;
    return name.replace(/^[^\p{L}\p{N}]+/u, '').trim() || fallback;
}

let seoKey = null;
function updateSeoMeta(key) {
    const meta = SEO_META[key];
    if (!meta) return;
    seoKey = key;
    const fullTitle = `${seoTitle(key, meta.title)} · EClawbot`;
    document.title = fullTitle;
    const setMeta = (selector, value) => {
        const el = document.querySelector(selector);
        if (el) el.setAttribute('content', value);
    };
    setMeta('meta[name="description"]', meta.desc);
    setMeta('meta[property="og:title"]', fullTitle);
    setMeta('meta[property="og:description"]', meta.desc);
    setMeta('meta[name="twitter:title"]', fullTitle);
    setMeta('meta[name="twitter:description"]', meta.desc);
}
if (typeof i18n !== 'undefined' && i18n.onLanguageChange) i18n.onLanguageChange(() => { if (seoKey) updateSeoMeta(seoKey); });

function switchInfoTab(target, keepPlace = false) {
    if (!target) return;
    const infoTabs = document.querySelectorAll('.info-tab');
    const infoPanels = document.querySelectorAll('.info-panel');
    infoTabs.forEach(t => t.classList.remove('active'));
    infoPanels.forEach(p => p.classList.remove('active'));
    const tab = document.querySelector(`.info-tab[data-info-tab="${target}"]`);
    const panel = document.getElementById('panel-' + target);
    if (tab) tab.classList.add('active');
    if (panel) {
        panel.classList.add('active');
        renderMermaidIn(panel);
    }
    updateInfoTabState(target);
    if (target === 'channel-plugins' && window._navigateToGuide) {
        window._navigateToGuide('codex-channel');
        return;
    }
    history.replaceState(null, '', '#' + target);
    updateSeoMeta(target);
    if (!keepPlace) window.scrollTo({ top: 0, behavior: 'smooth' });
}

function isInfoTabHidden(target) {
    const tab = document.querySelector(`.info-tab[data-info-tab="${target}"]`);
    // Flagged tabs (?demo=...) unhide themselves after this runs; leave them alone.
    return !!(tab && tab.hidden && !tab.classList.contains('info-tab-flagged'));
}

const infoScrollPlaces = new Map();
let infoRestoringPlace = false;
let infoLinkClick = null;

function handleHash(keepPlace = false) {
    const hash = location.hash.replace('#', '');
    if (!hash) return;
    // Deep link to one topic: #guide/usecase-claude-openclaw, #channel-plugins/claude-code-channel, #advanced/architecture.
    // The tab comes from where the topic lives, so an older #guide/... link to a moved topic still opens it.
    const topic = /^(guide|channel-plugins|advanced)\/(.+)$/.exec(hash);
    if (topic) {
        const guideBtn = [...document.querySelectorAll('[data-guide]')].find(b => b.getAttribute('data-guide') === topic[2]);
        const panel = guideBtn ? guideBtn.closest('.info-panel') : document.getElementById('panel-' + topic[1]);
        const tabName = panel.id.replace('panel-', '');
        document.querySelectorAll('.info-tab').forEach(t => t.classList.toggle('active', t.getAttribute('data-info-tab') === tabName));
        document.querySelectorAll('.info-panel').forEach(p => p.classList.toggle('active', p === panel));
        updateInfoTabState(tabName);
        if (window._navigateToGuide) window._navigateToGuide(topic[2]);
        restoreInfoPlace();
        return;
    }
    const validTabs = ['quickstart', 'guide', 'advanced', 'channel-plugins', 'faq', 'release-notes', 'boundaries', 'channel-repair', 'point-edit-demo'];
    // A hidden tab has no way back in, so old links to it open the default tab.
    if (validTabs.includes(hash) && !isInfoTabHidden(hash)) {
        switchInfoTab(hash, keepPlace || infoRestoringPlace);
        restoreInfoPlace();
    }
}

// Back/Forward only: a fresh link click keeps the browser's own behaviour.
function restoreInfoPlace() {
    if (!infoRestoringPlace) return;
    infoRestoringPlace = false;
    const place = infoScrollPlaces.get(location.hash);
    if (typeof place !== 'number') return;
    requestAnimationFrame(() => requestAnimationFrame(() => window.scrollTo(0, place)));
}

function toggleFaq(el) {
    el.parentElement.classList.toggle('open');
}

// FAQ search + filter
let _faqCat = 'all';
function setFaqCat(cat, el) {
    _faqCat = cat;
    document.querySelectorAll('.faq-chip').forEach(c => c.classList.remove('active'));
    el.classList.add('active');
    filterFaq();
}
function filterFaq() {
    const q = (document.getElementById('faqSearchInput').value || '').toLowerCase();
    const items = document.querySelectorAll('#panel-faq .faq-item');
    const sections = document.querySelectorAll('#panel-faq .faq-section-title');
    let visible = 0;
    const sectionVisible = {};

    items.forEach(item => {
        const cat = item.getAttribute('data-category') || '';
        const text = (item.textContent || '').toLowerCase();
        const catMatch = _faqCat === 'all' || cat === _faqCat;
        const searchMatch = !q || text.includes(q);
        const show = catMatch && searchMatch;
        item.classList.toggle('hidden', !show);
        if (show) { visible++; sectionVisible[cat] = true; }
    });

    sections.forEach(sec => {
        const cat = sec.getAttribute('data-faq-section') || '';
        const show = _faqCat === 'all' ? !!sectionVisible[cat] : cat === _faqCat && !!sectionVisible[cat];
        sec.classList.toggle('hidden', !show);
    });

    document.getElementById('faqNoResults').style.display = visible === 0 ? 'block' : 'none';
}

async function copyClaudeOpenclawExample() {
    const TEMPLATE = i18n.t('guide_usecase_copy_template');

    let deviceId = i18n.t('guide_usecase_copy_device_id_placeholder');
    let deviceSecret = i18n.t('guide_usecase_copy_device_secret_placeholder');

    try {
        const data = await apiCall('GET', '/api/auth/session', null, { skip401Redirect: true });
        if (data?.authenticated && data?.user?.deviceId) deviceId = data.user.deviceId;
        if (data?.authenticated && data?.user?.deviceSecret) deviceSecret = data.user.deviceSecret;
    } catch (e) {
        // Not logged in, use placeholder
    }

    const text = TEMPLATE
        .replace('{{DEVICE_ID}}', deviceId)
        .replace('{{DEVICE_SECRET}}', deviceSecret);

    try {
        await navigator.clipboard.writeText(text);
    } catch (e) {
        const ta = document.createElement('textarea');
        ta.value = text;
        ta.style.cssText = 'position:fixed;opacity:0;top:0;left:0';
        document.body.appendChild(ta);
        ta.select();
        document.execCommand('copy');
        document.body.removeChild(ta);
    }

    const feedback = document.getElementById('copyClaudeExampleFeedback');
    if (feedback) {
        feedback.style.display = 'inline';
        setTimeout(() => { feedback.style.display = 'none'; }, 3000);
    }
}

// ── Release Notes dynamic rendering ──
// ── Release Notes dynamic rendering ──
(function() {
    let rnData = [];
    const API = window.location.origin;

    async function loadReleaseNotes() {
        try {
            const res = await fetch(API + '/api/release-notes?limit=50');
            const data = await res.json();
            if (data.success) {
                rnData = data.releases;
                document.getElementById('rnCount').textContent = data.total + ' releases total';
                renderRN(rnData);
            }
        } catch(e) {
            document.getElementById('rnContainer').innerHTML = '<div style="text-align:center;padding:40px;color:var(--text-secondary);">Failed to load release notes.</div>';
        }
    }

    function renderRN(releases) {
        const c = document.getElementById('rnContainer');
        if (!releases.length) { c.innerHTML = '<div style="text-align:center;padding:40px;color:var(--text-secondary);">No releases found.</div>'; return; }
        c.innerHTML = releases.map((r, i) => {
            const isLatest = i === 0;
            const badge = isLatest ? '<span class="rn-badge rn-badge-latest">Latest</span>' : '';
            const changesHtml = r.changes.map(ch => {
                const tag = ch.type === 'Features' ? 'feat' : ch.type === 'Bug Fixes' ? 'fix' : 'chore';
                const tagClass = tag === 'feat' ? 'rn-tag-feat' : tag === 'fix' ? 'rn-tag-fix' : 'rn-tag-chore';
                const scope = ch.scope ? '<strong>' + ch.scope + ':</strong> ' : '';
                const descriptionHtml = typeof window.renderSafeMarkdownInline === 'function'
                    ? window.renderSafeMarkdownInline(ch.description)
                    : escHtml(ch.description);
                return '<li><span class="rn-tag ' + tagClass + '">' + tag + '</span> ' + scope + descriptionHtml + '</li>';
            }).join('');
            const openAttr = isLatest ? 'open' : '';
            return '<details class="rn-entry' + (isLatest ? ' latest' : '') + '" ' + openAttr + '>' +
                '<summary class="rn-header"><span class="rn-version">v' + r.version + '</span>' + badge + '<span class="rn-date">' + r.date + '</span><span class="rn-change-count">' + r.changes.length + ' changes</span></summary>' +
                '<ul class="rn-changes">' + changesHtml + '</ul></details>';
        }).join('');
    }

    function escHtml(s) { const d = document.createElement('div'); d.textContent = s; return d.innerHTML; }

    // Search + filter
    document.getElementById('rnSearch')?.addEventListener('input', applyFilters);
    document.getElementById('rnFilter')?.addEventListener('change', applyFilters);

    function applyFilters() {
        const q = (document.getElementById('rnSearch')?.value || '').toLowerCase();
        const f = document.getElementById('rnFilter')?.value || 'all';
        let filtered = rnData;
        if (q) filtered = filtered.filter(r => r.version.includes(q) || r.changes.some(c => c.description.toLowerCase().includes(q)));
        if (f !== 'all') filtered = filtered.map(r => ({...r, changes: r.changes.filter(c => c.type === f)})).filter(r => r.changes.length > 0);
        renderRN(filtered);
    }

    // Load when tab is shown
    const observer = new MutationObserver(() => {
        const panel = document.getElementById('panel-release-notes');
        if (panel && panel.classList.contains('active') && !rnData.length) loadReleaseNotes();
    });
    const panel = document.getElementById('panel-release-notes');
    if (panel) observer.observe(panel, { attributes: true, attributeFilter: ['class'] });
    // Also load if already active
    if (panel && panel.classList.contains('active')) loadReleaseNotes();
})();

// ── Channel Repair Log dynamic rendering ──
(function() {
    let crlData = [];
    let crlChannels = [];
    let crlLoaded = false;
    const API = window.location.origin;

    function esc(s) { const d = document.createElement('div'); d.textContent = s == null ? '' : s; return d.innerHTML; }
    function tr(key, fallback) {
        return typeof i18n !== 'undefined' ? i18n.t(key, fallback) : fallback;
    }

    async function loadRepairLog() {
        try {
            const res = await fetch(API + '/api/channel-repair-log?limit=500');
            const data = await res.json();
            if (data.success) {
                crlData = data.records || [];
                crlChannels = data.channels || [];
                crlLoaded = true;
                applyCrlFilters();
            }
        } catch (e) {
            const c = document.getElementById('crlContainer');
            if (c) c.innerHTML = '<div class="crl-empty">' + tr('crl_load_failed', 'Could not load this page. Please reload.') + '</div>';
        }
    }

    function fmtTime(iso) {
        const d = new Date(iso);
        if (isNaN(d.getTime())) return esc(iso);
        const p = n => String(n).padStart(2, '0');
        return `${d.getFullYear()}-${p(d.getMonth()+1)}-${p(d.getDate())}`;
    }

    // Our own records and the four channels come with a text_key: show them in the visitor's language.
    const recText = (r, part) => r.text_key ? tr('crl_rec_' + r.text_key + '_' + part, r[part]) : (r[part] || '');
    const channelText = (meta, part, fallback) => meta.text_key ? tr('crl_' + part + '_' + meta.text_key, fallback) : fallback;

    function kindLabel(kind) {
        return tr('crl_kind_' + kind, kind);
    }

    function render(records) {
        const c = document.getElementById('crlContainer');
        if (!c) return;
        if (!records.length) {
            c.innerHTML = '<div class="crl-empty">' + tr('crl_empty', 'Nothing matches your choice.') + '</div>';
            return;
        }
        // Group by channel_type, preserving the channel order from the API.
        const order = crlChannels.map(ch => ch.channel_type);
        const metaByType = {};
        crlChannels.forEach(ch => { metaByType[ch.channel_type] = ch; });
        const groups = {};
        records.forEach(r => { (groups[r.channel_type] = groups[r.channel_type] || []).push(r); });

        const types = Object.keys(groups).sort((a, b) => order.indexOf(a) - order.indexOf(b));
        c.innerHTML = types.map(type => {
            const meta = metaByType[type] || { label: type, entities: '' };
            const rows = groups[type].map(r => {
                const detail = recText(r, 'detail');
                const detailHtml = detail
                    ? (typeof window.renderSafeMarkdownInline === 'function'
                        ? window.renderSafeMarkdownInline(detail) : esc(detail))
                    : '';
                // pr_url is validated server-side to a plain github.com URL (no quotes/spaces).
                const prHtml = (typeof r.pr_url === 'string' && /^https:\/\/github\.com\//i.test(r.pr_url))
                    ? '<a class="crl-pr" href="' + esc(r.pr_url) + '" target="_blank" rel="noopener noreferrer">' + tr('crl_pr_link', 'View PR') + '</a>'
                    : '';
                return '<div class="crl-entry kind-' + esc(r.kind) + '">' +
                    '<div class="crl-entry-head">' +
                        '<span class="crl-kind crl-kind-' + esc(r.kind) + '">' + esc(kindLabel(r.kind)) + '</span>' +
                        '<span class="crl-entry-title">' + esc(recText(r, 'title')) + '</span>' +
                        '<span class="crl-time">' + fmtTime(r.occurred_at) + '</span>' +
                    '</div>' +
                    (detailHtml ? '<div class="crl-entry-detail">' + detailHtml + '</div>' : '') +
                    (prHtml ? '<div class="crl-entry-foot">' + prHtml + '</div>' : '') +
                    '</div>';
            }).join('');
            return '<div class="crl-group">' +
                '<div class="crl-group-head">' +
                    '<span class="crl-group-title">' + esc(channelText(meta, 'channel', meta.label)) + '</span>' +
                    '<span class="crl-group-entities">' + esc(channelText(meta, 'sum', meta.summary || '')) + '</span>' +
                    '<span class="crl-group-count">' + groups[type].length + '</span>' +
                '</div>' + rows + '</div>';
        }).join('');
    }

    function applyCrlFilters() {
        const chan = document.getElementById('crlChannelFilter')?.value || 'all';
        const kind = document.getElementById('crlKindFilter')?.value || 'all';
        const q = (document.getElementById('crlSearch')?.value || '').toLowerCase();
        let filtered = crlData;
        if (chan !== 'all') filtered = filtered.filter(r => r.channel_type === chan);
        if (kind !== 'all') filtered = filtered.filter(r => r.kind === kind);
        if (q) filtered = filtered.filter(r =>
            recText(r, 'title').toLowerCase().includes(q) ||
            recText(r, 'detail').toLowerCase().includes(q));
        const countEl = document.getElementById('crlCount');
        if (countEl) countEl.textContent = filtered.length + (crlData.length ? ' / ' + crlData.length : '');
        render(filtered);
    }

    let searchTimer;
    const debouncedFilters = () => { clearTimeout(searchTimer); searchTimer = setTimeout(applyCrlFilters, 200); };

    document.getElementById('crlChannelFilter')?.addEventListener('change', applyCrlFilters);
    document.getElementById('crlKindFilter')?.addEventListener('change', applyCrlFilters);
    document.getElementById('crlSearch')?.addEventListener('input', debouncedFilters);
    if (typeof i18n !== 'undefined' && i18n.onLanguageChange) i18n.onLanguageChange(() => { if (crlLoaded) applyCrlFilters(); });

    const panel = document.getElementById('panel-channel-repair');
    if (panel) {
        const observer = new MutationObserver(() => {
            if (panel.classList.contains('active') && !crlLoaded) loadRepairLog();
        });
        observer.observe(panel, { attributes: true, attributeFilter: ['class'] });
        if (panel.classList.contains('active')) loadRepairLog();
    }
})();
