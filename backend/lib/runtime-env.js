'use strict';

// The one place that decides whether this process is a deployed server.
// Railway always sets RAILWAY_ENVIRONMENT; NODE_ENV depends on the service settings.
// Read on every call so a changed environment (tests) is respected.
function isProductionRuntime() {
    return process.env.NODE_ENV === 'production' || Boolean(process.env.RAILWAY_ENVIRONMENT);
}

module.exports = { isProductionRuntime };
