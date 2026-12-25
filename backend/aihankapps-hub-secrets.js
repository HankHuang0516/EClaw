'use strict';
// 中樞通行碼讀 Hank 存在後台的值 (hub secrets read, 2026-12-24). Hank: 「把 value 放到我的 Railway 後台存成 key
// 然後測試能不能使用中樞密鑰 API get 到」. Before this a hub passcode could not read any value Hank keeps in this
// service's variables, so an agent without a Secure Vault had nowhere to get one from.
//
//   GET|HEAD /api/aihankapps/hub/secrets            the names that are set (never a value)
//   GET|HEAD /api/aihankapps/hub/secrets/<name>     { name, value }
//
// What can be read: only this service's variables whose name starts with `hank_muse_` (lower case, then a-z 0-9 _,
// 64 characters at most). Hank adds them himself in the Railway dashboard; nothing here writes one. No other variable
// can be reached: the name is checked against the pattern before the environment is looked at, so JWT_SECRET, database
// addresses and every other key of this server stay out of reach whatever is asked for.
//
// Credential: a hub agent passcode (`Authorization: Bearer <passcode>`) of muse-1…muse-50, dot, commander or console.
// The read-only observer (duet-ro) and the administrator's browser session are refused: this answers values, and a
// browser has no use for them. A wrong, disabled or reissued passcode is 401 SECRETS_UNAUTHORIZED, like the mailbox.
//
// Payment card values (a name containing `card`) are answered only to the identities in CARD_READERS (Hank 2026-12-24:
// 「信用卡暫時給1/10 其他可以開放所有muse讀」). Everyone else gets 403 SECRETS_NOT_ALLOWED and does not see those names in the
// list. Every other name stays readable by all the identities above. To let another muse register accounts, add it here.
//
// Guards: `AIHANKAPPS_HUB_SECRETS_DISABLED=1` turns the whole route off (503); 30 reads a minute per identity (429);
// every answer is `Cache-Control: no-store`; each read is one log line (who, method, name, status code, time) and the
// value is never logged. An empty value counts as not set.

const express = require('express');
const mailbox = require('./aihankapps-hub-mailbox');

const PREFIX = 'hank_muse_';
const NAME = /^hank_muse_[a-z0-9_]{1,54}$/;
const PER_MINUTE = 30, MINUTE = 60000;
const REFUSED = new Set([mailbox.READ_ONLY]);
const CARD_NAME = /card/;
const CARD_READERS = new Set(['muse-1', 'muse-10']);

const nameOk = name => typeof name === 'string' && NAME.test(name);
// Whether this identity may read this name. Checked before the environment is looked at, so a refused caller cannot tell
// whether a card value is set.
const mayRead = (agent, name) => !CARD_NAME.test(name) || CARD_READERS.has(agent);
// The value of one allowed name, or null. The pattern is checked first, so no other variable is ever looked at.
function valueOf(env, name) {
    if (!nameOk(name) || !Object.prototype.hasOwnProperty.call(env, name)) return null;
    const value = env[name];
    return typeof value === 'string' && value !== '' ? value : null;
}
const namesOf = env => Object.keys(env).filter(name => valueOf(env, name) !== null).sort();
const disabledOf = env => /^(1|true|yes|on)$/i.test(String(env.AIHANKAPPS_HUB_SECRETS_DISABLED || '').trim());

function mount(router, { secret, version, disabled, env = process.env, now = Date.now, log = console } = {}) {
    const api = express.Router();
    const rates = new Map();
    const send = (req, res, status, body) => {
        if (req.secretsAgent) {
            log.log('[AiHankAppsHub] secrets read: ' + req.secretsAgent + ' ' + req.method + ' ' + (req.secretsName || '(names)') + ' ' + status + ' ' + new Date(now()).toISOString());
        }
        return res.status(status).set('Cache-Control', 'no-store').json(body);
    };
    const reply = (req, res, status, error) => send(req, res, status, { success: false, error });
    api.use((req, res, next) => {
        const header = req.get('authorization');
        const match = typeof header === 'string' && /^Bearer\s+(\S+)$/i.exec(header.trim());
        const token = match ? match[1] : null;
        const actor = token ? mailbox.identify(secret, token, { version, disabled }) : null;
        if (!actor || REFUSED.has(actor)) return reply(req, res, 401, 'SECRETS_UNAUTHORIZED');
        req.secretsAgent = actor;
        if (disabledOf(env)) return reply(req, res, 503, 'SECRETS_DISABLED');
        const at = now(), rate = rates.get(actor);
        if (!rate || rate.until <= at) rates.set(actor, { count: 1, until: at + MINUTE });
        else if (++rate.count > PER_MINUTE) return reply(req, res.set('Retry-After', '60'), 429, 'SECRETS_RATE');
        return next();
    });
    api.get('/', (req, res) => send(req, res, 200, { success: true, prefix: PREFIX, names: namesOf(env).filter(name => mayRead(req.secretsAgent, name)) }));
    api.all('/', (req, res) => reply(req, res.set('Allow', 'GET, HEAD'), 405, 'SECRETS_METHOD'));
    api.get('/:name', (req, res) => {
        const name = req.params.name;
        if (!nameOk(name)) return reply(req, res, 400, 'SECRETS_NAME');
        req.secretsName = name;
        if (!mayRead(req.secretsAgent, name)) return reply(req, res, 403, 'SECRETS_NOT_ALLOWED');
        const value = valueOf(env, name);
        if (value === null) return reply(req, res, 404, 'SECRETS_NOT_SET');
        return send(req, res, 200, { success: true, name, value });
    });
    api.all('/:name', (req, res) => reply(req, res.set('Allow', 'GET, HEAD'), 405, 'SECRETS_METHOD'));
    api.use((req, res) => reply(req, res, 404, 'SECRETS_NOT_FOUND'));
    router.use('/secrets', api);
}

module.exports = { PREFIX, NAME, PER_MINUTE, CARD_READERS, mayRead, nameOk, valueOf, namesOf, disabledOf, mount };
