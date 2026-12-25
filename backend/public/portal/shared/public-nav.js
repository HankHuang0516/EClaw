// E-Claw Portal - Public Navigation Bar (no login required)

function renderPublicNav(activePage, loginHref = '/portal/') {
    const pages = [
        { id: 'enterprise', i18nKey: 'nav_enterprise', label: 'Enterprise', href: '/enterprise' },
        { id: 'community', i18nKey: 'nav_community', label: 'Community', href: '/portal/community.html' },
        { id: 'info', i18nKey: 'nav_info', label: 'Info', href: '/info' }
    ];

    const t = (key, fallback) => typeof i18n !== 'undefined' ? i18n.t(key, fallback) : fallback;

    const nav = document.createElement('nav');
    nav.className = 'nav nav-visitor';
    nav.innerHTML = `
        <a href="/" class="nav-brand">
            <img class="nav-logo" src="/portal/assets/ic_launcher.png" alt="EClawbot" style="width:28px;height:28px;border-radius:6px;">
            <span class="nav-logo-text">EClawbot</span>
        </a>
        <button class="nav-hamburger" id="navHamburger" onclick="togglePublicMobileNav()" aria-label="Menu">
            <span></span><span></span><span></span>
        </button>
        <div class="nav-links" id="navLinks">
            ${pages.map(p => `
                <a href="${p.href}" class="nav-link ${p.id === activePage ? 'active' : ''}"
                   ${p.external ? 'target="_blank" rel="noopener"' : ''}
                   data-i18n="${p.i18nKey}">
                    <span class="nav-link-text">${t(p.i18nKey, p.label)}</span>
                </a>
            `).join('')}
        </div>
        <div class="nav-user" id="navUser">
            <a href="${loginHref}" class="btn btn-primary btn-sm" data-i18n="nav_login">${t('nav_login', 'Login')}</a>
        </div>
    `;

    document.body.insertBefore(nav, document.body.firstChild);

    // Close mobile nav when clicking a link
    nav.querySelectorAll('.nav-link').forEach(link => {
        link.addEventListener('click', () => {
            nav.classList.remove('nav-open');
        });
    });

    // Close mobile nav when clicking outside
    document.addEventListener('click', (e) => {
        if (!nav.contains(e.target) && nav.classList.contains('nav-open')) {
            nav.classList.remove('nav-open');
        }
    });
}

function togglePublicMobileNav() {
    const nav = document.querySelector('.nav');
    nav.classList.toggle('nav-open');
}

// For pages that need no login: the member menu when signed in, otherwise the visitor menu
// with "Log in". Resolves to the signed-in user, or null. Needs api.js and nav.js.
async function renderNavBySession(activePage) {
    // The app shells and the split view bring their own menu.
    const embedded = new URLSearchParams(window.location.search).get('embed') === '1' || window.self !== window.top;
    const bar = document.createElement('div'); // keeps the page from jumping while we ask
    bar.className = 'nav';
    if (!embedded) document.body.insertBefore(bar, document.body.firstChild);

    let user = null;
    try {
        const data = await apiCall('GET', '/api/auth/session', null, { skip401Redirect: true });
        if (data && data.authenticated) user = data.user || null;
    } catch (_) { /* could not ask: the visitor menu is right for everyone */ }
    if (user) window.currentUser = user;
    if (embedded) return user;

    // The menu is written in the visitor's language, so the dictionary has to be there first.
    if (typeof i18n === 'undefined' && document.readyState === 'loading') {
        await new Promise(done => document.addEventListener('DOMContentLoaded', done, { once: true }));
    }
    bar.remove();
    if (user) {
        renderNav(activePage);
        if (window._addAdminLink) window._addAdminLink();
        const emailEl = document.getElementById('navEmail');
        if (emailEl) emailEl.textContent = user.email;
    } else {
        renderPublicNav(activePage, '/portal/' + loginPageUrl());
    }
    return user;
}
