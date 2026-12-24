// E-Claw Portal - Public Navigation Bar (no login required)

function renderPublicNav(activePage) {
    const pages = [
        { id: 'enterprise', i18nKey: 'nav_enterprise', label: 'Enterprise', href: '/enterprise' },
        { id: 'community', i18nKey: 'nav_community', label: 'Community', href: '/portal/community.html' },
        { id: 'info', i18nKey: 'nav_info', label: 'Info', href: '/info' }
    ];

    const t = (key, fallback) => typeof i18n !== 'undefined' ? i18n.t(key, fallback) : fallback;

    const nav = document.createElement('nav');
    nav.className = 'nav';
    nav.innerHTML = `
        <a href="/portal/" class="nav-brand">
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
            <a href="/portal/" class="btn btn-primary btn-sm" data-i18n="nav_login">${t('nav_login', 'Login')}</a>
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
