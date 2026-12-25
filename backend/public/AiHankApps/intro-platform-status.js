(() => {
  'use strict';
  const apps = window.AIHANK_APP_CATALOG?.apps || [];
  document.querySelectorAll('[data-portfolio-platform-status]').forEach(node => {
    const app = apps.find(item => item.communityId === node.dataset.portfolioPlatformStatus);
    if (!app) return; // Preserve the reviewed static text if the catalogue is unavailable.
    const google = app.publicGoogle === true, apple = app.publicApple === true;
    node.textContent = google && apple ? 'Google Play 和 App Store 都可以下載。'
      : google ? 'Google Play 可以下載；App Store 還沒上架。'
        : apple ? 'App Store 可以下載；Google Play 還沒上架。' : 'Google Play 和 App Store 都還沒上架。';
  });
})();
