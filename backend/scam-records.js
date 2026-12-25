'use strict';

const path = require('node:path');
const { visitorOf } = require('./lib/visitor-address');
const crypto = require('node:crypto');
const express = require('express');
const { rateLimit } = require('express-rate-limit');
const sharp = require('sharp');
const inbox = require('./aihankapps-hub-inbox');
const { identify, MUSE_IDS } = require('./aihankapps-hub-mailbox');
const commander = require('./aihankapps-hub-commander');

const PLATFORM = ['Threads', 'Facebook', 'Instagram', 'LINE', '其他'];
const FLAGS = ['prepay-shipping','move-to-line','copied-post','unusually-cheap','pressure'];
const STATES = ['suspected','confirmed'];
const SCHEMA = [
    `CREATE TABLE IF NOT EXISTS scam_record_cases (
        id UUID PRIMARY KEY, state TEXT NOT NULL CHECK (state IN ('draft','public','withdrawn')),
        details JSONB NOT NULL, review_actor TEXT, reviewed_at TIMESTAMPTZ, changed_at TIMESTAMPTZ NOT NULL DEFAULT NOW())`,
    `CREATE TABLE IF NOT EXISTS scam_record_events (
        id BIGSERIAL PRIMARY KEY, case_id UUID NOT NULL REFERENCES scam_record_cases(id),
        actor TEXT NOT NULL, action TEXT NOT NULL, changed TEXT[] NOT NULL, reason TEXT,
        at TIMESTAMPTZ NOT NULL DEFAULT NOW())`,
    `CREATE INDEX IF NOT EXISTS scam_record_events_case ON scam_record_events(case_id,id)`,
    `CREATE TABLE IF NOT EXISTS scam_record_images (
        id UUID PRIMARY KEY, case_id UUID NOT NULL REFERENCES scam_record_cases(id),
        image BYTEA NOT NULL, captured_at TIMESTAMPTZ NOT NULL, source_url TEXT NOT NULL)`,
    `CREATE TABLE IF NOT EXISTS scam_record_appeals (
        id UUID PRIMARY KEY, case_id UUID NOT NULL REFERENCES scam_record_cases(id),
        topic TEXT NOT NULL, reason TEXT NOT NULL, at TIMESTAMPTZ NOT NULL DEFAULT NOW(), resolved_at TIMESTAMPTZ)`,
    `CREATE INDEX IF NOT EXISTS scam_record_appeals_case ON scam_record_appeals(case_id,at DESC)`,
    `CREATE TABLE IF NOT EXISTS scam_record_reports (
        id UUID PRIMARY KEY, details JSONB NOT NULL, fingerprint TEXT NOT NULL,
        image BYTEA, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        draft_id UUID REFERENCES scam_record_cases(id))`,
    `CREATE INDEX IF NOT EXISTS scam_record_reports_fingerprint ON scam_record_reports(fingerprint,created_at DESC)`,
    `CREATE INDEX IF NOT EXISTS scam_record_reports_created ON scam_record_reports(created_at DESC)`,
    `CREATE INDEX IF NOT EXISTS scam_record_search_keys ON scam_record_cases USING GIN ((details->'searchKeys')) WHERE state='public'`
];
const prepared = new WeakMap();
function prepare(pool) {
    if (!prepared.has(pool)) {
        const p = (async () => { for (const sql of SCHEMA) await pool.query(sql); })()
            .catch(error => { prepared.delete(pool); throw error; });
        prepared.set(pool, p);
    }
    return prepared.get(pool);
}
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const caseKeys = ['platform','title','firstSeen','accountName','accountUrl','posts','contacts','classification','basis','handling','lastSeen','flags'];
function fail(http, code) { throw Object.assign(new Error(code), { http, code }); }
function object(body, keys) {
    if (!body || typeof body !== 'object' || Array.isArray(body) || Object.keys(body).some(k=>!keys.includes(k))) fail(400,'INVALID');
}
function idOf(id) { if (!uuid.test(id)) fail(404,'NOT_FOUND'); return id; }
const privateText = /https?:|www\.|@|\b(?:line|telegram|wechat|whatsapp)\s*(?:id|[:：]|帳號|連結)|(?:\d[ ()+.-]*){7,}|[A-Z][12]\d{8}|(?:sk-|ghp_|github_pat_|wmcp_|Bearer\s+)[A-Za-z0-9_-]{8,}/iu;
function text(v, max, screen = true) {
    if (typeof v !== 'string' || !v.trim() || v.length > max || /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/u.test(v)) fail(400,'INVALID');
    v = v.trim();
    if (screen && privateText.test(v.normalize('NFKC'))) fail(400,'PRIVATE_TEXT');
    return v;
}
function day(v) {
    if (typeof v !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(v)) fail(400,'INVALID');
    const d = new Date(v);
    if (!Number.isFinite(d.getTime()) || d.toISOString().slice(0,10) !== v) fail(400,'INVALID');
    return v;
}
const forbiddenEvidence = /[A-Z][12]\d{8}|(?:\+886[\s-]?|0)9(?:[\s-]?\d){8}\b|[\w.+-]+@[\w.-]+\.[A-Za-z]{2,}|\b(?:sk-|ghp_|github_pat_|wmcp_|Bearer\s+)[A-Za-z0-9_-]{8,}/iu;
function evidenceText(value, max) {
    const v = text(value,max,false);
    if (forbiddenEvidence.test(v.normalize('NFKC'))) fail(400,'PRIVATE_TEXT');
    return v;
}
const handle = /^[\p{L}\p{N}_.@-]{1,80}$/u;
const blockedSegment = /^(?:login|l\.php|share|sharer|redirect|oauth|accounts|help|explore|settings)$/i;
function socialUrl(v, use) {
    try {
        const u = new URL(v);
        if (typeof v !== 'string' || v.length > 500 || u.protocol !== 'https:' || u.username || u.password || u.port ||
            !/^(?:(?:www\.)?(?:threads\.(?:com|net)|instagram\.com)|(?:(?:www|m)\.)?facebook\.com)$/i.test(u.hostname) ||
            /%(?:2f|5c|00|0a|0d)/i.test(u.pathname)) fail(400,'INVALID');
        const parts = u.pathname.split('/').filter(Boolean).map(decodeURIComponent);
        if (!parts.length || parts.some(x=>!handle.test(x)||blockedSegment.test(x))) fail(400,'INVALID');
        const host = u.hostname.replace(/^(?:www|m)\./,'');
        if (host==='facebook.com' && use==='post' && parts.length===1 && ['story.php','permalink.php'].includes(parts[0])) {
            const story=u.searchParams.get('story_fbid'), profile=u.searchParams.get('id');
            if (!/^[A-Za-z0-9]{1,100}$/.test(story||'') || !/^\d{1,30}$/.test(profile||'')) fail(400,'INVALID');
            return 'https://www.facebook.com/permalink.php?story_fbid='+story+'&id='+profile;
        }
        const valid = host.startsWith('threads.') ?
            parts[0].startsWith('@') && (use==='profile' ? parts.length===1 : parts.length===3 && parts[1]==='post') :
            host==='instagram.com' ?
                (use==='profile' ? parts.length===1 && !/^(?:p|reel|stories)$/i.test(parts[0]) : parts.length===2 && /^(?:p|reel)$/.test(parts[0])) :
                (use==='profile' ? (parts.length===1 && !['story.php','permalink.php'].includes(parts[0].toLowerCase()) && (parts[0]!=='profile.php'||/^\d{1,30}$/.test(u.searchParams.get('id')||''))) || (parts.length===3 && parts[0]==='people' && /^\d{1,30}$/.test(parts[2])) :
                    (parts.length===3 && parts[1]==='posts') || (parts.length===4 && parts[0]==='groups' && ['posts','permalink'].includes(parts[2])));
        if (!valid) fail(400,'INVALID');
        const path = '/'+parts.map(x=>encodeURIComponent(x).replace(/^%40/,'@')).join('/');
        return u.origin + path + (host==='facebook.com' && path==='/profile.php' ? '?id='+u.searchParams.get('id') : '');
    } catch { fail(400,'INVALID'); }
}
function contactUrl(v) {
    try {
        const u = new URL(v);
        if (typeof v!=='string' || v.length>500 || u.protocol!=='https:' || u.username || u.password || u.port ||
            !((u.hostname==='line.me' && /^\/ti\/p\/[~@%A-Za-z0-9_.-]+\/?$/.test(u.pathname)) ||
                (u.hostname==='lin.ee' && /^\/[A-Za-z0-9_-]+\/?$/.test(u.pathname)))) fail(400,'INVALID');
        return u.origin+u.pathname;
    } catch { fail(400,'INVALID'); }
}
const identifier = value => String(value || '').normalize('NFKC').trim().replace(/^@+/,'').toLowerCase();
function normalizeSearch(value) {
    if (typeof value!=='string' || !value.trim() || value.length>500 || /[\u0000-\u001f\u007f]/u.test(value)) return [];
    const raw=value.trim().normalize('NFKC');
    if (!/^(?:[a-z][a-z0-9+.-]*:|(?:(?:www|m)\.)?(?:threads\.(?:net|com)|facebook\.com|instagram\.com|line\.me|lin\.ee)\/)/i.test(raw)) {
        return /[/\\?#]/u.test(raw)?[]:['name:'+identifier(raw)];
    }
    const url=/^https?:\/\//i.test(raw)?raw:'https://'+raw;
    try {
        const u=new URL(url);
        if (u.protocol==='http:') u.protocol='https:';
        const host=u.hostname.toLowerCase().replace(/^(?:www|m)\./,'').replace(/^threads\.net$/,'threads.com');
        if (u.username || u.password || u.port) return [];
        if (host==='line.me'||host==='lin.ee') {
            const cleaned=new URL(contactUrl(u.href));
            const handleId=host==='line.me' ? /^\/ti\/p\/[~@]([A-Za-z0-9_.@-]+)\/?$/i.exec(decodeURIComponent(cleaned.pathname))?.[1] : null;
            return ['contact:'+host+decodeURIComponent(cleaned.pathname).replace(/\/$/,'').toLowerCase(),...(handleId?['line:'+identifier(handleId)]:[])];
        }
        for (const use of ['post','profile']) {
            try {
                const cleaned=new URL(socialUrl(u.href,use));
                const pathname=decodeURIComponent(cleaned.pathname).toLowerCase();
                const results=[use+':'+host+pathname+cleaned.search.toLowerCase()];
                if(use==='post'&&host==='threads.com')results.push('profile:'+host+'/'+pathname.split('/')[1]);
                if(use==='post'&&host==='facebook.com'&&pathname.split('/')[2]==='posts')results.push('profile:'+host+'/'+pathname.split('/')[1]);
                return results;
            } catch { /* Try the other supported URL shape. */ }
        }
    } catch { /* Unrecognized input does not match. */ }
    return [];
}
function caseSearchKeys(d) {
    return [...new Set([
        ...[d.accountName,...(d.posts||[]).map(p=>p.accountName)].flatMap(name=>normalizeSearch(name)),
        ...[d.accountUrl,...(d.posts||[]).map(p=>p.url)].flatMap(normalizeSearch),
        ...(d.contacts||[]).flatMap(c=>c.type==='lineId'?['line:'+identifier(c.value),'name:'+identifier(c.value)]:normalizeSearch(c.value)),
    ])];
}
function lookup(value) {
    return normalizeSearch(value).flatMap(key=>key.startsWith('name:')?[key,'line:'+key.slice(5)]:[key]);
}
function filtersOf(params) {
    object(params,['platform','flag','classification','sort']);
    if ((params.platform!==undefined&&!PLATFORM.includes(params.platform)) ||
        (params.flag!==undefined&&!FLAGS.includes(params.flag)) ||
        (params.classification!==undefined&&!STATES.includes(params.classification)) ||
        (params.sort!==undefined&&!['last','first'].includes(params.sort))) fail(400,'INVALID');
    return [params.platform||null,params.flag||null,params.classification||null,params.sort==='first'?'first':'last'];
}
async function visibleCases(db, params, keys = null) {
    const [platform,flag,classification,sort]=filtersOf(params);
    if (keys && !keys.length) return [];
    const order=sort==='first'?"details->>'firstSeen'":"COALESCE(details->>'lastSeen',details->>'firstSeen')";
    const {rows}=await db.query(`SELECT id,details FROM scam_record_cases WHERE state='public'
        AND ($1::text IS NULL OR details->>'platform'=$1)
        AND ($2::text IS NULL OR COALESCE(details->'flags','[]'::jsonb) ? $2)
        AND ($3::text IS NULL OR COALESCE(details->>'classification','suspected')=$3)
        AND ($4::text[] IS NULL OR details->'searchKeys' ?| $4 OR NOT (details ? 'searchKeys'))
        ORDER BY ${order} DESC NULLS LAST,reviewed_at DESC,id ${keys?'':'LIMIT 100'}`,
    [platform,flag,classification,keys]);
    return (keys ? rows.filter(row=>caseSearchKeys(row.details).some(key=>keys.includes(key))) : rows).slice(0,100).map(row=>publicView(row));
}
function detailsOf(body) {
    object(body, caseKeys);
    if (!PLATFORM.includes(body.platform) || !STATES.includes(body.classification) ||
        !Array.isArray(body.posts) || body.posts.length<2 || body.posts.length>6 ||
        !Array.isArray(body.contacts) || body.contacts.length>6) fail(400,'INVALID');
    const posts = body.posts.map(p=>{
        object(p,['accountName','url','text']);
        return {accountName:evidenceText(p.accountName,100),url:socialUrl(p.url,'post'),text:evidenceText(p.text,12000)};
    });
    if (new Set(posts.map(p=>p.url)).size!==posts.length) fail(400,'INVALID');
    const contacts = body.contacts.map(c=>{
        object(c,['type','value']);
        if (c.type==='link') return {type:c.type,value:contactUrl(c.value)};
        if (c.type!=='lineId' || !/^[A-Za-z0-9_.@-]{1,60}$/.test(c.value||'')) fail(400,'INVALID');
        return {type:c.type,value:evidenceText(c.value,60)};
    });
    const firstSeen=day(body.firstSeen), lastSeen=day(body.lastSeen);
    if (lastSeen<firstSeen || !Array.isArray(body.flags) || body.flags.length>FLAGS.length ||
        body.flags.some(flag=>!FLAGS.includes(flag))) fail(400,'INVALID');
    const details={platform:body.platform,title:text(body.title,100),firstSeen,lastSeen,flags:[...new Set(body.flags)],
        accountName:evidenceText(body.accountName,100),accountUrl:body.platform==='LINE'?contactUrl(body.accountUrl):socialUrl(body.accountUrl,'profile'),
        posts,contacts,classification:body.classification,basis:text(body.basis,1500),handling:text(body.handling,1000)};
    return {...details,searchKeys:caseSearchKeys(details)};
}
function publicView(row, detail = false) {
    const {platform,title,firstSeen,accountName,accountUrl,posts,contacts,classification,comparison,basis,handling}=row.details;
    const card = {id:row.id,platform,title,firstSeen,accountName,accountUrl,lastSeen:row.details.lastSeen || firstSeen,
        flags:row.details.flags || [],lineIds:(contacts || []).filter(c=>c.type==='lineId').map(c=>c.value),
        evidenceCount:(posts || comparison || []).length,classification:classification || 'suspected'};
    return detail ? {...card,posts:posts || [],comparison:posts ? undefined : comparison,contacts:contacts || [],basis,handling,
        reviewedAt:row.reviewed_at,reviewer:row.review_actor==='commander'?'總指揮':'網站管理者',
        images:(row.images || []).map(i=>({id:i.id,capturedAt:i.capturedAt,sourceUrl:posts ? i.sourceUrl : undefined}))} : card;
}
function reportDetails(body) {
    object(body,['platform','account','posts','description','image']);
    if (!PLATFORM.includes(body.platform) || !Array.isArray(body.posts) || body.posts.length>6) fail(400,'INVALID');
    let account=evidenceText(body.account,500);
    if (/^https:\/\//i.test(account)) {
        account=body.platform==='LINE'?contactUrl(account):socialUrl(account,'profile');
    } else if (account.length>100 || /[\\/<>:]|^@+$/u.test(account)) fail(400,'INVALID');
    return {platform:body.platform,account,posts:[...new Set(body.posts.map(v=>socialUrl(v,'post')))],
        description:evidenceText(body.description,3000)};
}
async function safeImage(image) {
    if (typeof image!=='string' || image.length>1_500_000 || !/^[A-Za-z0-9+/]+={0,2}$/.test(image)) fail(400,'INVALID');
    try {
        const raster=sharp(Buffer.from(image,'base64'),{limitInputPixels:4_000_000,failOn:'error'});
        if (!['jpeg','png','webp'].includes((await raster.metadata()).format)) fail(400,'INVALID');
        // No EXIF/profile metadata, SVG or active formats. Adaptive filters keep photo-heavy screenshots about as small as the
        // browser's own PNG, so what the form already shrank to fit is not refused here after conversion.
        const png=await raster.png({adaptiveFiltering:true}).toBuffer();
        if (png.length>2_000_000) fail(400,'INVALID');
        return png;
    } catch { fail(400,'INVALID'); }
}
async function tx(pool, operation) {
    const client = await pool.connect();
    try {
        await client.query('BEGIN');
        const result = await operation(client);
        await client.query('COMMIT');
        return result;
    } catch (error) {
        await client.query('ROLLBACK').catch(()=>{});
        throw error;
    } finally { client.release(); }
}
async function event(c,id,actor,action,changed = [],reason = null) {
    await c.query('INSERT INTO scam_record_events(case_id,actor,action,changed,reason) VALUES ($1,$2,$3,$4,$5)',[id,actor,action,changed,reason]);
}
const sameCase = 'SELECT * FROM scam_record_cases WHERE id = $1';
async function find(db,id,locked = false) {
    const row = (await db.query(sameCase + (locked ? ' FOR UPDATE' : ''),[id])).rows[0];
    if (!row) fail(404,'NOT_FOUND');
    return row;
}

function createRouter({ getPool,isReady,isAdmin,secret,getHolder = () => commander.currentHolder(getPool()), origins = ['https://eclawbot.com','https://www.eclawbot.com'], log = console }) {
    const r = express.Router();
    const json = express.json({limit:'2mb'});
    const appealJson = express.json({limit:'12kb'});
    const searchLimit=rateLimit({keyGenerator:visitorOf,limit:30,windowMs:60_000,standardHeaders:'draft-8',legacyHeaders:false,
        handler:(_req,res)=>res.status(429).json({error:'SEARCH_LIMIT'})});
    const reportLimit=rateLimit({keyGenerator:visitorOf,limit:3,windowMs:60*60_000,standardHeaders:'draft-8',legacyHeaders:false,
        handler:(_req,res)=>res.status(429).json({error:'REPORT_LIMIT'})});
    const limited = rateLimit({keyGenerator:visitorOf,limit:3,windowMs:60*60*1000,standardHeaders:'draft-8',legacyHeaders:false,
        handler:(_req,res)=>res.status(429).json({ error:'APPEAL_LIMIT' })});
    const guard = f => async (req,res,next) => {
        try { await f(req,res,next); }
        catch (error) {
            if (!error.http) log.error('[ScamRecords] request failed');
            res.status(error.http || 503).json({error:error.http ? error.code : 'UNAVAILABLE'});
        }
    };
    const openPool = async () => {
        if (!isReady()) fail(503,'UNAVAILABLE');
        const pool = getPool(); await prepare(pool);
        return pool;
    };
    const authenticate = guard(async (req,res,next) => {
        const h = /^Bearer (\S+)$/i.exec(req.get('authorization') || '');
        const actor = h ? identify(secret,h[1]) : ((await isAdmin(req,res)) ? 'admin' : null);
        if (!actor || !(['admin','commander'].includes(actor) || MUSE_IDS.includes(actor))) fail(403,'FORBIDDEN');
        req.scamActor = actor; next();
    });
    const manager = guard(async (req,_res,next) => {
        if (!['admin','commander'].includes(req.scamActor)) fail(403,'FORBIDDEN');
        next();
    });
    // Draft evidence images (看板 #50): the current duty muse may delete too — draft only (the route
    // still refuses non-draft with 409) and the event log records who deleted. Published stays manager-only.
    const managerOrHolder = guard(async (req,_res,next) => {
        if (['admin','commander'].includes(req.scamActor)) return next();
        let holder = null;
        try { holder = await getHolder(); } catch (_) { holder = null; }
        if (!holder || req.scamActor !== holder) fail(403,'FORBIDDEN');
        next();
    });
    r.use((req,res,next) => {
        res.set({'Cache-Control':'no-store','X-Robots-Tag':'noindex, nofollow','X-Content-Type-Options':'nosniff',
            'Referrer-Policy':'no-referrer','Content-Security-Policy':"default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self'; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'"});
        const origin = req.get('origin');
        if (origin && !origins.includes(origin)) return res.status(403).json({error:'ORIGIN'});
        if (!['GET','HEAD'].includes(req.method) && !origins.includes(origin) &&
            !(req.path.startsWith('/api/manage') && !origin && req.get('authorization'))) return res.status(403).json({error:'ORIGIN'});
        next();
    });
    r.get('/', (req,res) => req.originalUrl.split('?')[0].endsWith('/') ? res.sendFile(path.join(__dirname,'scam-records/index.html')) : res.redirect(308,'/scam-records/'));
    for (const file of ['style.css','app.js']) r.get('/'+file,(_req,res)=>res.sendFile(path.join(__dirname,'scam-records',file)));
    r.get('/api/cases',guard(async (req,res)=>{
        res.json({cases:await visibleCases(await openPool(),req.query)});
    }));
    // POST keeps private search terms out of access-log URLs and share links. No query storage or echo.
    r.post('/api/search',searchLimit,express.json({limit:'2kb'}),guard(async (req,res)=>{
        object(req.body,['q','filters']);
        if (typeof req.body.q!=='string'||!req.body.q.trim()||req.body.q.length>500) fail(400,'INVALID');
        res.json({cases:await visibleCases(await openPool(),req.body.filters??{},lookup(req.body.q))});
    }));
    r.post('/api/reports',reportLimit,json,guard(async (req,res)=>{
        const details=reportDetails(req.body);
        const image=req.body.image==null?null:await safeImage(req.body.image);
        const id=crypto.randomUUID();
        const fingerprint=crypto.createHash('sha256').update(JSON.stringify([
            details.platform,normalizeSearch(details.account)[0]||identifier(details.account),
            details.posts.map(v=>normalizeSearch(v)[0]||v).sort(),identifier(details.description).replace(/\s+/g,' '),
        ])).digest('hex');
        const p=await openPool();
        await inbox.prepare(p);
        await tx(p,async c=>{
            await c.query('SELECT pg_advisory_xact_lock(hashtext($1))',['scam-report:'+fingerprint]);
            const dupe=(await c.query("SELECT id FROM scam_record_reports WHERE fingerprint=$1 AND created_at > NOW()-INTERVAL '24 hours' LIMIT 1",[fingerprint])).rows[0];
            if (dupe) return;
            await c.query('INSERT INTO scam_record_reports(id,details,fingerprint,image) VALUES ($1,$2::jsonb,$3,$4)',[id,JSON.stringify(details),fingerprint,image]);
            await c.query(`INSERT INTO aihankapps_hub_notes(ref,state,title,note,ask,standalone,by_who)
                VALUES ($1,'auto','反詐紀錄收到待審回報',$2,NULL,TRUE,'scam-records')`,
            ['human-scam-report-'+id,'回報編號：'+id+'。請到反詐紀錄管理頁查看。']);
        });
        res.status(201).json({received:true});
    }));
    r.get('/api/cases/:id',guard(async (req,res)=>{
        const p = await openPool();
        const row = (await p.query(sameCase+" AND state='public'",[idOf(req.params.id)])).rows[0];
        if (!row) fail(404,'NOT_FOUND');
        row.images = (await p.query('SELECT id,captured_at AS "capturedAt",source_url AS "sourceUrl" FROM scam_record_images WHERE case_id=$1 ORDER BY captured_at,id',[row.id])).rows;
        res.json({case:publicView(row,true)});
    }));
    r.get('/api/cases/:id/images/:image',guard(async (req,res)=>{
        const p = await openPool();
        const row = (await p.query("SELECT i.image FROM scam_record_images i JOIN scam_record_cases c ON c.id=i.case_id WHERE c.state='public' AND i.case_id=$1 AND i.id=$2",[idOf(req.params.id),idOf(req.params.image)])).rows[0];
        if (!row) fail(404,'NOT_FOUND');
        res.type('png').send(row.image);
    }));
    r.post('/api/cases/:id/appeals',limited,appealJson,guard(async (req,res)=>{
        const id = idOf(req.params.id), aid = crypto.randomUUID();
        object(req.body,['topic','reason']);
        const topic = req.body.topic;
        if (!['mistaken','compromised','other'].includes(topic)) fail(400,'INVALID');
        const reason = text(req.body.reason,1000);
        const p = await openPool();
        await inbox.prepare(p);
        await tx(p,async c=>{
            const row = await find(c,id,true);
            if (row.state !== 'public') fail(404,'NOT_FOUND');
            const open = (await c.query("SELECT id FROM scam_record_appeals WHERE case_id=$1 AND at > NOW()-INTERVAL '1 hour' LIMIT 20",[id])).rows;
            if (open.length>=20) fail(429,'APPEAL_LIMIT');
            const recent = (await c.query("SELECT 1 FROM scam_record_appeals WHERE case_id=$1 AND topic=$2 AND reason=$3 AND at > NOW()-INTERVAL '24 hours'",[id,topic,reason])).rows[0];
            if (recent) fail(409,'DUPLICATE');
            await c.query('INSERT INTO scam_record_appeals(id,case_id,topic,reason) VALUES ($1,$2,$3,$4)',[aid,id,topic,reason]);
            // The existing hub alert builder exposes pending human notes. Do not copy appeal text or user data into alerts.
            await c.query(`INSERT INTO aihankapps_hub_notes(ref,state,title,note,ask,standalone,by_who)
                VALUES ($1,'human','反詐案例收到更正申請',$2,$3,TRUE,'scam-records')`,
            ['human-scam-'+aid,'案件編號：'+id,'請到反詐紀錄管理頁核對更正申請。']);
        });
        res.status(201).json({received:true});
    }));
    const m = express.Router();
    m.use(authenticate,json);
    m.get('/',guard(async (req,res)=>{
        const p = await openPool();
        const { rows } = await p.query('SELECT id,state,details,changed_at FROM scam_record_cases ORDER BY changed_at DESC,id LIMIT 100');
        const reports=(await p.query('SELECT id,details,created_at,draft_id FROM scam_record_reports ORDER BY created_at DESC,id LIMIT 100')).rows;
        res.json({cases:rows.map(r=>({id:r.id,state:r.state,title:r.details.title})),
            reports:reports.map(r=>({id:r.id,account:r.details.account,platform:r.details.platform,createdAt:r.created_at,draftId:r.draft_id})),
            canReview:['admin','commander'].includes(req.scamActor)});
    }));
    m.get('/reports/:id',guard(async (req,res)=>{
        const p=await openPool();
        const row=(await p.query('SELECT id,details,created_at,draft_id,(image IS NOT NULL) AS has_image FROM scam_record_reports WHERE id=$1',[idOf(req.params.id)])).rows[0];
        if (!row) fail(404,'NOT_FOUND');
        res.json({report:{id:row.id,...row.details,createdAt:row.created_at,draftId:row.draft_id,hasImage:row.has_image}});
    }));
    m.get('/reports/:id/image',guard(async (req,res)=>{
        const p=await openPool();
        const row=(await p.query('SELECT image FROM scam_record_reports WHERE id=$1',[idOf(req.params.id)])).rows[0];
        if (!row?.image) fail(404,'NOT_FOUND');
        res.type('png').send(row.image);
    }));
    m.get('/:id',guard(async (req,res)=>{
        const p = await openPool(), id = idOf(req.params.id), row = await find(p,id);
        const events = (await p.query('SELECT actor,action,changed,reason,at FROM scam_record_events WHERE case_id=$1 ORDER BY id',[id])).rows;
        const appeals = ['admin','commander'].includes(req.scamActor) ? (await p.query('SELECT id,topic,reason,at,resolved_at FROM scam_record_appeals WHERE case_id=$1 ORDER BY at DESC LIMIT 50',[id])).rows : [];
        const images = (await p.query('SELECT id,captured_at,source_url FROM scam_record_images WHERE case_id=$1 ORDER BY captured_at,id',[id])).rows;
        res.json({case:row,events,appeals,images});
    }));
    m.post('/',guard(async (req,res)=>{
        object(req.body,[...caseKeys,'reportId']);
        const {reportId,...body}=req.body;
        const details=detailsOf(body), id=crypto.randomUUID(), p=await openPool();
        const fromReport=reportId!==undefined?idOf(reportId):null;
        await tx(p,async c=>{
            if (fromReport) {
                const report=(await c.query('SELECT draft_id FROM scam_record_reports WHERE id=$1 FOR UPDATE',[fromReport])).rows[0];
                if (!report) fail(404,'NOT_FOUND');
                if (report.draft_id) fail(409,'STATE');
            }
            await c.query("INSERT INTO scam_record_cases(id,state,details) VALUES ($1,'draft',$2::jsonb)",[id,JSON.stringify(details)]);
            await event(c,id,req.scamActor,'created',caseKeys,fromReport?'整理自待審回報 '+fromReport:null);
            if (fromReport) {
                await c.query('UPDATE scam_record_reports SET draft_id=$2 WHERE id=$1',[fromReport,id]);
                await c.query("UPDATE aihankapps_hub_notes SET state='done',updated_at=NOW() WHERE ref=$1",['human-scam-report-'+fromReport]);
            }
        });
        res.status(201).json({id,state:'draft'});
    }));
    m.put('/:id',guard(async (req,res)=>{
        const details = detailsOf(req.body), id = idOf(req.params.id), p = await openPool();
        await tx(p,async c=>{
            const row = await find(c,id,true);
            if (row.state !== 'draft') fail(409,'STATE');
            const changed = caseKeys.filter(k=>JSON.stringify(row.details[k])!==JSON.stringify(details[k]));
            if (!changed.length) return;
            await c.query('UPDATE scam_record_cases SET details=$2::jsonb,changed_at=NOW() WHERE id=$1',[id,JSON.stringify(details)]);
            await event(c,id,req.scamActor,'edited',changed);
        });
        res.json({saved:true});
    }));
    m.get('/:id/images/:image',guard(async (req,res)=>{
        const p = await openPool();
        const row = (await p.query('SELECT image FROM scam_record_images WHERE case_id=$1 AND id=$2',[idOf(req.params.id),idOf(req.params.image)])).rows[0];
        if (!row) fail(404,'NOT_FOUND');
        res.type('png').send(row.image);
    }));
    m.post('/:id/images',guard(async (req,res)=>{
        const id = idOf(req.params.id), iid = crypto.randomUUID();
        object(req.body,['redacted','image','capturedAt','sourceUrl']);
        const provenance = socialUrl(req.body.sourceUrl,'post');
        if (req.body.redacted!==true || typeof req.body.capturedAt!=='string') fail(400,'INVALID');
        const at=new Date(req.body.capturedAt);
        if (!Number.isFinite(at.getTime()) || at.getTime()>Date.now()+60000) fail(400,'INVALID');
        const png=await safeImage(req.body.image);
        const p = await openPool();
        await tx(p,async c=>{
            const draft = await find(c,id,true);
            if (draft.state !== 'draft') fail(409,'STATE');
            if (!draft.details.posts?.some(post=>post.url===provenance)) fail(400,'INVALID');
            if ((await c.query('SELECT id FROM scam_record_images WHERE case_id=$1 LIMIT 6',[id])).rows.length >= 6) fail(409,'IMAGE_LIMIT');
            await c.query('INSERT INTO scam_record_images(id,case_id,image,captured_at,source_url) VALUES ($1,$2,$3,$4,$5)',[iid,id,png,at,provenance]);
            await event(c,id,req.scamActor,'image-added',['images']);
        });
        res.status(201).json({id:iid});
    }));
    m.delete('/:id/images/:image',managerOrHolder,guard(async (req,res)=>{
        const id = idOf(req.params.id), iid = idOf(req.params.image), p = await openPool();
        await tx(p,async c=>{
            const row = await find(c,id,true);
            if (row.state !== 'draft') fail(409,'STATE');
            const deleted = (await c.query('DELETE FROM scam_record_images WHERE case_id=$1 AND id=$2 RETURNING id',[id,iid])).rows[0];
            if (!deleted) fail(404,'NOT_FOUND');
            await event(c,id,req.scamActor,'image-deleted',['images'],'刪除草稿證據圖 '+iid);
        });
        res.json({deleted:true,id:iid});
    }));
    m.post('/:id/review',manager,guard(async (req,res)=>{
        const id = idOf(req.params.id), p = await openPool(), { action }=req.body || {};
        object(req.body,['action','redactionReviewed','confirmationReviewed','reason']);
        await tx(p,async c=>{
            const row = await find(c,id,true);
            if (action==='publish') {
                if (row.state!=='draft') fail(409,'STATE');
                const captures=(await c.query('SELECT source_url FROM scam_record_images WHERE case_id=$1',[id])).rows;
                if (req.body.redactionReviewed!==true || !row.details.posts || !captures.length ||
                    (row.details.classification==='confirmed' && req.body.confirmationReviewed!==true) ||
                    captures.some(img=>!row.details.posts.some(post=>post.url===img.source_url))) fail(409,'REVIEW_REQUIRED');
                await c.query("UPDATE scam_record_cases SET state='public',review_actor=$2,reviewed_at=NOW(),changed_at=NOW() WHERE id=$1",[id,req.scamActor]);
                await event(c,id,req.scamActor,'published',['state']);
            } else if (action==='withdraw') {
                if (row.state!=='public') fail(409,'STATE');
                const reason = text(req.body.reason,600);
                await c.query("UPDATE scam_record_cases SET state='withdrawn',changed_at=NOW() WHERE id=$1",[id]);
                await event(c,id,req.scamActor,'withdrawn',['state'],reason);
            } else fail(400,'INVALID');
        });
        res.json({saved:true});
    }));
    m.post('/:id/appeals/:aid/resolve',manager,guard(async (req,res)=>{
        const id=idOf(req.params.id), aid=idOf(req.params.aid), p=await openPool();
        object(req.body,['reason','upheld']);
        const reason=text(req.body.reason,600);
        if (typeof req.body.upheld!=='boolean') fail(400,'INVALID');
        await inbox.prepare(p);
        await tx(p,async c=>{
            const record=await find(c,id,true);
            const row=(await c.query('UPDATE scam_record_appeals SET resolved_at=NOW() WHERE id=$1 AND case_id=$2 AND resolved_at IS NULL RETURNING id',[aid,id])).rows[0];
            if(!row) fail(404,'NOT_FOUND');
            await c.query("UPDATE aihankapps_hub_notes SET state='done',updated_at=NOW() WHERE ref=$1",['human-scam-'+aid]);
            await event(c,id,req.scamActor,req.body.upheld?'appeal-upheld':'appeal-resolved',['appeals'],reason);
            if (req.body.upheld) {
                const withdrawal='更正申請成立，帳號可能被盜用。';
                if (record.state==='public') {
                    await c.query("UPDATE scam_record_cases SET state='withdrawn',changed_at=NOW() WHERE id=$1",[id]);
                    await event(c,id,req.scamActor,'withdrawn',['state'],withdrawal);
                } else {
                    await event(c,id,req.scamActor,'appeal-note',['appeals'],withdrawal);
                }
            }
        });
        res.json({saved:true});
    }));
    r.use('/api/manage',m);
    r.use((_req,res)=>res.status(404).json({error:'NOT_FOUND'}));
    r.use((error,_req,res,_next)=>res.status(error.status===413?413:400).json({error:'INVALID'}));
    return r;
}
module.exports = { createRouter, publicView, detailsOf, normalizeSearch, lookup, caseSearchKeys, SCHEMA };
