// Agent 動態 3D 宇宙視角（看板 #311；Hank 12/19 15:38 確認第四版目標圖：原子式多軌道、B 細弧用量、星球不能靠太近、手機直立原子）。
// 畫法照目標圖原始碼（qa-playbook commander/seat docs/design/targets/agent-dynamics/mock/universe.js）原樣移植，
// 只把示意資料換成真資料：modelFrom(data) 吃 HubAgents.mount 的同一份資料（中樞 /data 的 agents、公開端點轉過的形狀）。
// HubUniverse.mount(canvas, { data, mode, holder, onPick, onBattery })；回傳卸載函式。公開頁沒有個別用量：不畫用量弧、額外符元、搭檔弧。
(function (root) {
  const TAU = Math.PI * 2;

  function rng(seed) {
    return () => {
      seed |= 0; seed = (seed + 0x6D2B79F5) | 0;
      let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }
  // 左右可以接起來的雜訊（C＝一圈有幾格），星球轉起來看不到接縫
  function noise(seed) {
    const r = rng(seed), P = new Float32Array(65536);
    for (let i = 0; i < P.length; i++) P[i] = r();
    const s = t => t * t * (3 - 2 * t);
    return (x, y, C) => {
      const xi = Math.floor(x), yi = Math.floor(y), u = s(x - xi), v = s(y - yi);
      const g = (a, b) => P[((b & 255) << 8) | (((a % C) + C) % C & 255)];
      const a = g(xi, yi) + (g(xi + 1, yi) - g(xi, yi)) * u;
      const b = g(xi, yi + 1) + (g(xi + 1, yi + 1) - g(xi, yi + 1)) * u;
      return a + (b - a) * v;
    };
  }
  function fbm(N, x, y, oct, C) {
    let sum = 0, amp = 0.5, norm = 0, f = 1;
    for (let o = 0; o < oct; o++) { sum += amp * N(x * f, y * f, C * f); norm += amp; amp *= 0.5; f *= 2; }
    return sum / norm;
  }

  const PAL = {
    gas: [[58, 36, 22], [146, 96, 58], [212, 168, 118], [242, 226, 196]],
    rust: [[48, 24, 16], [122, 60, 36], [188, 104, 62], [226, 164, 116]],
    ice: [[34, 62, 104], [104, 154, 202], [186, 218, 240], [246, 250, 255]],
    teal: [[8, 46, 66], [26, 106, 136], [76, 176, 198], [178, 234, 240]],
    rose: [[56, 28, 58], [126, 68, 118], [198, 128, 168], [240, 202, 222]],
    green: [[8, 50, 34], [28, 118, 78], [86, 194, 132], [196, 242, 210]],
    sand: [[70, 58, 36], [150, 128, 86], [208, 188, 140], [240, 228, 196]],
    lava: [[18, 3, 2], [84, 14, 6], [226, 66, 18], [255, 214, 96]],
    sun: [[255, 112, 18], [255, 164, 36], [255, 212, 104], [255, 246, 204]],
    moon: [[64, 64, 70], [112, 112, 120], [164, 164, 170], [206, 206, 212]],
  };
  function ramp(p, t) {
    t = Math.max(0, Math.min(1, t)) * (p.length - 1);
    const i = Math.min(p.length - 2, Math.floor(t)), f = t - i, a = p[i], b = p[i + 1];
    return [a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f, a[2] + (b[2] - a[2]) * f];
  }

  const texCache = new Map();
  function texture(kind, seed, spot) {
    const key = kind + ':' + seed + ':' + (spot ? 1 : 0);
    if (texCache.has(key)) return texCache.get(key);
    const W = 256, H = 128, c = document.createElement('canvas');
    c.width = W; c.height = H;
    const g = c.getContext('2d'), img = g.createImageData(W, H), d = img.data;
    const N = noise(seed), N2 = noise(seed * 31 + 7), R = rng(seed * 13 + 3);
    const craters = (kind === 'rust' || kind === 'moon' || kind === 'sand')
      ? Array.from({ length: kind === 'moon' ? 16 : 10 }, () => [R() * W, 14 + R() * (H - 28), 3 + R() * 11]) : [];
    for (let y = 0; y < H; y++) {
      for (let x = 0; x < W; x++) {
        const u = x / W, v = y / H;
        let col;
        if (kind === 'gas' || kind === 'ice' || kind === 'teal' || kind === 'rose' || kind === 'green') {
          const warp = fbm(N, u * 4, v * 6, 4, 4);
          const freq = kind === 'gas' ? 20 : kind === 'rose' ? 13 : kind === 'green' ? 11 : 9;
          const t = 0.5 + 0.5 * Math.sin(v * freq + warp * 4.2 + (kind === 'gas' ? Math.sin(v * 46) * 0.5 : 0));
          col = ramp(PAL[kind], t * 0.78 + fbm(N2, u * 16, v * 24, 3, 16) * 0.26);
        } else if (kind === 'earth') {
          const n = fbm(N, u * 5, v * 5, 5, 5);
          if (n > 0.54) col = ramp([[52, 92, 40], [96, 128, 60], [150, 132, 88], [196, 180, 140]], (n - 0.54) * 3.2 + fbm(N2, u * 12, v * 12, 2, 12) * 0.3);
          else col = ramp([[6, 24, 62], [16, 58, 120], [40, 104, 168]], n * 1.7);
          if (v < 0.08 || v > 0.92) col = [232, 240, 248];
          const cl = fbm(N2, u * 6, v * 10, 4, 6);
          if (cl > 0.56) { const a = Math.min(0.85, (cl - 0.56) * 3.4); col = col.map(c0 => c0 + (250 - c0) * a); }
        } else if (kind === 'lava') {
          const n = fbm(N, u * 6, v * 6, 5, 6);
          const ridge = Math.pow(1 - Math.abs(n - 0.5) * 2, 7);
          col = ramp(PAL.lava, Math.min(1, fbm(N2, u * 20, v * 20, 2, 20) * 0.28 + ridge * 1.15));
        } else if (kind === 'sun') {
          col = ramp(PAL.sun, 0.3 + fbm(N, u * 28, v * 28, 4, 28) * 0.72);
        } else {
          col = ramp(PAL[kind], fbm(N, u * 8, v * 8, 5, 8) * 1.15 - 0.06);
        }
        let shade = 1;
        for (const [cx, cy, cr] of craters) {
          const dx = Math.min(Math.abs(x - cx), W - Math.abs(x - cx)), dist = Math.hypot(dx, y - cy) / cr;
          if (dist < 1) shade *= 0.8; else if (dist < 1.28) shade *= 1.1;
        }
        if (spot) { // 大紅斑：Dot 是最大的氣體巨星
          const dx = Math.min(Math.abs(x - W * 0.32), W - Math.abs(x - W * 0.32)), e = Math.hypot(dx / 20, (y - H * 0.64) / 9);
          if (e < 1) col = ramp([[150, 58, 36], [200, 96, 60], [226, 150, 110]], 1 - e);
        }
        const i = (y * W + x) * 4;
        d[i] = Math.min(255, col[0] * shade); d[i + 1] = Math.min(255, col[1] * shade); d[i + 2] = Math.min(255, col[2] * shade); d[i + 3] = 255;
      }
    }
    g.putImageData(img, 0, 0);
    texCache.set(key, c);
    return c;
  }

  // 球面：把紋理切成直條，照經度壓縮，看起來是圓球在自轉
  function sphereTexture(ctx, tex, x, y, r, rot) {
    const W = tex.width, H = tex.height, half = W / 2;
    const n = Math.max(10, Math.min(44, Math.round(r * 1.3)));
    for (let i = 0; i < n; i++) {
      const u0 = -1 + (2 * i) / n, u1 = -1 + (2 * (i + 1)) / n;
      const l0 = Math.asin(u0), l1 = Math.asin(u1);
      let sx = (rot + (l0 / Math.PI + 0.5) * half) % W; if (sx < 0) sx += W;
      const sw = Math.max(0.5, ((l1 - l0) / Math.PI) * half);
      const dx = x + u0 * r, dw = (u1 - u0) * r + 0.7;
      if (sx + sw <= W) ctx.drawImage(tex, sx, 0, sw, H, dx, y - r, dw, 2 * r);
      else {
        const a = W - sx, f = a / sw;
        ctx.drawImage(tex, sx, 0, a, H, dx, y - r, dw * f, 2 * r);
        ctx.drawImage(tex, 0, 0, sw - a, H, dx + dw * f, y - r, dw * (1 - f), 2 * r);
      }
    }
  }

  function drawSphere(ctx, tex, x, y, r, rot, lx, ly, o) {
    ctx.save();
    ctx.beginPath(); ctx.arc(x, y, r, 0, TAU); ctx.clip();
    sphereTexture(ctx, tex, x, y, r, rot);
    // 朝太陽那面亮、背面暗（發熱的星球自己會發光，背面不會全黑）
    const dark = o.emissive ? 0.55 : 0.95;
    const g = ctx.createRadialGradient(x + lx * r * 0.55, y + ly * r * 0.55, r * 0.05, x + lx * r * 0.25, y + ly * r * 0.25, r * 1.6);
    g.addColorStop(0, 'rgba(255,250,236,0.30)');
    g.addColorStop(0.3, 'rgba(255,250,236,0)');
    g.addColorStop(0.66, `rgba(2,4,12,${dark * 0.55})`);
    g.addColorStop(1, `rgba(2,4,12,${dark})`);
    ctx.fillStyle = g; ctx.fillRect(x - r, y - r, 2 * r, 2 * r);
    const limb = ctx.createRadialGradient(x, y, r * 0.62, x, y, r);
    limb.addColorStop(0, 'rgba(0,0,0,0)'); limb.addColorStop(1, 'rgba(0,0,0,0.38)');
    ctx.fillStyle = limb; ctx.fillRect(x - r, y - r, 2 * r, 2 * r);
    ctx.restore();
    if (o.atm) { // 亮面一圈大氣
      const lg = ctx.createLinearGradient(x + lx * r, y + ly * r, x - lx * r, y - ly * r);
      lg.addColorStop(0, `rgba(${o.atm},0.75)`); lg.addColorStop(0.5, `rgba(${o.atm},0.12)`); lg.addColorStop(1, `rgba(${o.atm},0)`);
      ctx.strokeStyle = lg; ctx.lineWidth = Math.max(1, r * 0.07);
      ctx.beginPath(); ctx.arc(x, y, r * 1.01, 0, TAU); ctx.stroke();
    }
  }

  // ---- 意義 ----
  // 顏色＝現在做哪一類工作（寫程式 藍、驗證審查 綠、上架營運 金、美術影片 紫）；閒著＝灰色岩石；卡住＝熔岩發紅
  // 軌道面＝工作線：同一類工作在同一個傾斜的軌道面上（像原子，幾個面在太陽交叉）；閒著的在最外圈、接近水平的面
  // 離太陽遠近＝近 1 小時跟總指揮聯絡多少（越近越多）；大小＝24 小時工作量；小衛星＝平均每小時完成幾件；有環的＝Dot
  const LINES = {
    code: { label: '寫程式', tex: 'ice', rgb: '110,170,255', i: 0.86, node: 0.25 },
    verify: { label: '驗證審查', tex: 'green', rgb: '90,225,150', i: -0.8, node: 1.45 },
    ops: { label: '上架營運', tex: 'gas', rgb: '255,200,100', i: 0.42, node: 2.5 },
    art: { label: '美術影片', tex: 'rose', rgb: '230,140,230', i: -0.46, node: -0.55 },
    idle: { label: '閒著', tex: 'moon', rgb: '150,158,175', i: 0.1, node: 0.7 },
  };
  // 手機直立版：每個軌道面在畫面上的長軸方向（跟直線差幾度）和扁的程度，整體是瘦長的原子
  const PHONE = { code: { a: -0.42, k: 0.42 }, verify: { a: 0.42, k: 0.36 }, ops: { a: 0.1, k: 0.62 }, art: { a: -0.16, k: 0.2 }, idle: { a: 0.02, k: 0.5 } };
  const STUCK_RGB = '255,90,50';
  const ATM = { gas: '255,214,160', ice: '190,225,255', green: '150,240,190', rose: '240,180,220', lava: '255,120,60' };

  // 真資料 → 星圖要的形狀（欄位意義見目標圖 README 與 backend/aihankapps-hub-agents.js）
  const CLOSED = new Set(['accepted', 'cancelled', 'rejected', 'closed', 'done', 'merged', 'archived']);
  const hash = s => { let h = 2166136261; for (const ch of String(s)) { h ^= ch.codePointAt(0); h = Math.imul(h, 16777619); } return h >>> 0; };
  const shortName = (label, id) => { const s = String(label || id || ''); const m = /^muse[\s-]?(\d+)$/i.exec(s) || /^muse[\s-]?(\d+)$/i.exec(String(id || ''));
    return m ? 'M' + m[1] : /^dot$/i.test(s) ? 'Dot' : s; };
  const md = ms => { const d = new Date(ms + 8 * 3600e3); return (d.getUTCMonth() + 1) + '/' + d.getUTCDate(); };
  const extraText = n => (!(n > 0) ? '' : n >= 1e7 ? (Math.round(n / 1e7) / 10).toString().replace(/\.0$/, '') + '億' : Math.max(1, Math.round(n / 1e4)) + '萬');
  function kindLine(t) {
    const k = String(t.kind || '') + (t.routine ? ' routine' : '');
    return /art|video|design|image|美術|影片/i.test(k) ? 'art' : /ops|listing|routine|營運|上架/i.test(k) ? 'ops' : 'code';
  }
  function modelFrom(data, o) {
    o = o || {};
    const SP = Object.assign({ rb: 1.55, rs: 1.6, gap: 0.36, idle: 3.2, ig: 0.32, pa: 2, pi: 4 }, o.tune || {});
    const HA = root.HubAgents || {};
    const snap = (data && data.snapshot) || { nodes: [], links: [] }, nodes = snap.nodes || [], links = snap.links || [];
    const pub = o.mode === 'public';
    const holder = o.holder !== undefined && o.holder !== null ? o.holder : data && data.holder != null ? data.holder : snap.holder || null;
    const items = data && data.tasks && Array.isArray(data.tasks.items) ? data.tasks.items : [];
    // 顏色／軌道面＝在做哪類工作：驗證中的驗的人＞寫程式中的寫的人（照卡的種類分寫程式／上架營運／美術影片）＞審查中的驗的人＞在平台上架的；
    //   都沒有：工作中＝上架營運（例行工作），其他＝閒著
    const role = new Map(), put = (id, line, pr) => { if (!id) return; const c = role.get(id); if (!c || c.pr < pr) role.set(id, { line, pr }); };
    const live = items.filter(t => t && !CLOSED.has(t.status));
    for (const t of live) {
      const coder = t.coder || t.claimedBy, rev = t.reviewer;
      if (t.status === 'verifying') put(rev, 'verify', 4);
      if (t.status === 'claimed' || t.status === 'coding') put(coder, kindLine(t), 3);
      if (t.status === 'reviewing') put(rev, 'verify', 2);
    }
    for (const l of links) if (l.kind === 'assign') put(l.from, 'ops', 1);
    const per = (from, to, kind) => links.filter(l => l.from === from && l.to === to && (!kind || l.kind === kind))
      .reduce((s, l) => s + (typeof l.perHour === 'number' && isFinite(l.perHour) ? l.perHour : 0), 0);
    const hNode = nodes.find(n => n.id === holder) || null;
    const list = nodes.filter(n => n && n.kind === 'agent' && n.id !== holder);
    const agents = list.map(n => {
      const id = n.id, dot = /^dot$/i.test(id), r = rng(hash(id)), w = n.work || {};
      const stuck = n.status === 'stuck' || n.status === 'offline';
      const resting = n.status === 'resting';
      const got = role.get(id);
      const line = got ? got.line : dot ? 'code' : (n.status === 'working' && !resting) ? 'ops' : 'idle';
      const idle = line === 'idle';
      const size = dot ? 1 : typeof w.done24h === 'number' && isFinite(w.done24h) ? 0.12 + 0.72 * Math.min(1, Math.sqrt(Math.max(0, w.done24h) / 40))
        : typeof n.tier === 'number' ? [0.14, 0.42, 0.78][Math.max(0, Math.min(2, Math.round(n.tier)))] : 0.4;
      const perHour = Math.min(6, Math.max(0, Math.round(Number(w.donePerHour) || 0)));
      let out = per('commander', id) + (holder ? per(holder, id) : 0), inn = per(id, 'commander') + (holder ? per(id, holder) : 0);
      if (!out && !inn && n.comm && typeof n.comm.perHour === 'number' && n.comm.perHour > 0) { out = Math.ceil(n.comm.perHour / 2); inn = Math.floor(n.comm.perHour / 2); }
      out = Math.min(12, Math.round(out)); inn = Math.min(12, Math.round(inn));
      let usage = null;
      const u = n.usage;
      if (!pub && !dot && u && typeof u.leftPct === 'number') {
        const x = HA.extraOf ? HA.extraOf(u) : null;
        usage = { left: Math.max(0, Math.min(100, Math.round(u.leftPct))), extra: x && !x.out && x.left ? x.left : 0, extraText: x && !x.out ? extraText(x.left) : '',
          resting, revive: n.revive && typeof n.revive.pct === 'number' ? Math.max(0, Math.min(1, n.revive.pct / 100)) : 0 };
      }
      return { id, name: shortName(n.label, id), dot, stuck, idle, line, kind: stuck ? 'lava' : LINES[line].tex, size, perHour, out, inn,
        spin: 8 + r() * 10, seed: 101 + (hash(id) % 9973), jit: r(), usage };
    });
    // 離太陽遠近：聯絡越多越內圈。每個軌道面裡最多 3 顆一圈（手機 2 顆，Hank 12/19「星球彼此不能靠太近」）
    const active = agents.filter(a => !a.idle).sort((p, q) => (q.out + q.inn) - (p.out + p.inn) || p.seed - q.seed);
    active.forEach((a, k) => { a.rank = k / Math.max(1, active.length - 1); });
    const rings = [];
    for (const line of Object.keys(LINES)) {
      const mine = agents.filter(a => a.line === line && (line === 'idle') === a.idle).sort((p, q) => (q.out + q.inn) - (p.out + p.inn) || p.seed - q.seed);
      let prev = 0;
      const per1 = line === 'idle' ? (o.phone ? SP.pi : 4) : (o.phone ? SP.pa : 3);
      for (let k = 0; k * per1 < mine.length; k++) {
        const grp = mine.slice(k * per1, k * per1 + per1);
        const P = o.phone ? SP : { rb: 1.45, rs: 1.25, gap: 0.3, idle: 2.9, ig: 0.3 };
        let R = line === 'idle' ? P.idle + k * P.ig : P.rb + P.rs * grp.reduce((s, a) => s + (a.rank || 0), 0) / grp.length;
        if (prev && R < prev + P.gap) R = prev + P.gap;
        prev = R;
        const ring = { line, R, n: grp.length };
        rings.push(ring);
        grp.forEach((a, j) => { a.ringRef = ring; a.R = R; a.a0 = (j / grp.length) * TAU + k * 0.9 + LINES[line].node * 1.7 + (a.jit - 0.5) * 0.4; });
      }
    }
    // 搭檔：同一張卡在審查／驗證，寫的人和驗的人都在星圖上（公開頁不畫）
    const byId = new Map(agents.map(a => [a.id, a])), pairs = [], seen = new Set();
    if (!pub) for (const t of live) {
      if (t.status !== 'reviewing' && t.status !== 'verifying') continue;
      const A = byId.get(t.coder || t.claimedBy), B = byId.get(t.reviewer);
      if (!A || !B || A === B) continue;
      const key = [A.id, B.id].sort().join('|'); if (seen.has(key)) continue; seen.add(key);
      pairs.push({ a: A, b: B, n: 2 });
      if (pairs.length >= 8) break;
    }
    const hu = !pub && hNode && hNode.usage && typeof hNode.usage.leftPct === 'number' ? hNode.usage : null;
    const boss = hu ? { left: Math.max(0, Math.min(100, Math.round(hu.leftPct))), extra: 0, resting: false } : null;   // 值班（太陽）自己的每週用量
    const hn = hNode ? shortName(hNode.label, hNode.id) : '';
    const sunName = hNode ? String(hNode.label || hNode.id) + ' · 總指揮／值班' : '總指揮';
    const sunShort = hNode ? hn + ' 總指揮／值班' : '總指揮';
    // 右上角電池＝跟中樞同一個總電量（公開頁吃後端彙總，中樞由節點現算）
    const batt = data && data.battery !== undefined ? data.battery : HA.batteryOf ? HA.batteryOf(nodes) : null;
    const battPct = batt && typeof batt.pct === 'number' && isFinite(batt.pct) ? Math.round(Math.max(0, Math.min(100, batt.pct))) : null;
    let battNote = '點這裡看全體用量明細';
    try {
      const f = !pub && HA.batteryForecast ? HA.batteryForecast(nodes, batt, snap.asOf) : null;
      if (f && f.hoursLeft != null && isFinite(f.hoursLeft) && f.nextResetAt && snap.asOf) {
        const end = snap.asOf + f.hoursLeft * 3600e3;
        battNote = end >= f.nextResetAt ? '照目前速度撐得到 ' + md(f.nextResetAt) + ' 重設' : '照目前速度約 ' + md(end) + ' 用完';
      }
    } catch (e) { /* 預估失敗就只寫點看明細 */ }
    return { agents, rings, pairs, boss, holder, sunName, sunShort, battPct, battNote };
  }
  // 每週剩餘用量的顏色：白＝夠、黃＝剩 30% 以下、紅＝剩 10% 以下（不用綠，免得跟驗證審查的星球撞色）
  const USE_RGB = left => (left > 30 ? '236,242,255' : left > 10 ? '255,206,92' : '255,96,74');
  const REV_RGB = '190,140,255';

  // 圖例（目標圖第四版 B 細弧的文字）；公開頁沒有個別用量、額外符元、搭檔弧，那幾條不列
  function legendHtml(mode) {
    const pub = mode === 'public';
    const li = (h) => '<li>' + h + '</li>';
    return '<ul class="ag-uni-legend">' + [
      li('<span class="sw sun"></span>太陽＝總指揮／值班'),
      li('<span class="sw big"></span>星球大小＝24 小時工作量'),
      '<li class="colors">顏色＝在做哪類工作：<span><i class="c code"></i>寫程式</span><span><i class="c verify"></i>驗證審查</span><span><i class="c ops"></i>上架營運</span><span><i class="c art"></i>美術影片</span><span><i class="c idle"></i>閒著</span><span><i class="sw hot"></i>發紅發熱＝卡住</span></li>',
      li('<span class="sw orb"></span><span>同一類工作同一個傾斜的軌道面（像原子）；閒著的在最外圈</span>'),
      li('<span class="sw near"></span>離太陽越近＝近 1 小時跟總指揮聯絡越多'),
      li('<span class="sw beam"></span><span>光束越亮越粗＝聯絡越頻繁；<b class="gold">金光點往外</b>＝派工、催，<b class="blue">藍光點往內</b>＝回報</span>'),
      pub ? '' : li('<span class="sw pair"></span><span>星球之間的虛線弧＝同一張卡寫程式和驗證的兩位在溝通</span>'),
      li('<span class="sw moon"></span>小衛星＝平均每小時完成幾件'),
      li('<span class="sw ring"></span>' + (pub ? '有環的＝Dot' : '有環的＝Dot（沒有用量上限，不畫用量弧）')),
      pub ? '' : li('<span class="sw use"></span><span class="sw use low"></span><span>星球、太陽外圈的細弧＝每週剩餘用量：淡白＝夠、黃＝剩 30% 以下、紅＝剩 10% 以下（紅的名字旁寫剩幾 %）</span>'),
      pub ? '' : li('<span class="sw rest"></span><span>變暗＋紫弧＝用量用完、充電中（紫弧＝這週過了多少，滿圈就重設）</span>'),
      pub ? '' : li('<b class="gold">＋10億</b>＝還有額外符元'),
      li('<span class="sw batt"></span>右上角電池＝全體 muse 剩多少用量（含額外符元）'),
    ].join('') + '</ul>';
  }
  const KEEP = { sig: '', a0: new Map(), startT: 0, wall0: 0, az: 0, phi: 0.47, dragged: false };
  function mountUniverse(canvas, opts) {
    opts = opts || {};
    const ctx = canvas.getContext('2d');
    const phone0 = ((canvas.parentElement && canvas.parentElement.getBoundingClientRect().width) || 1000) < 640;
    const M = modelFrom(opts.data || {}, { phone: phone0, tune: opts.tune, mode: opts.mode, holder: opts.holder });
    const { agents, rings, pairs, boss } = M;
    const RWP = (opts.tune && opts.tune.rw) || 0.9;
    const showPairs = opts.pairs !== false && opts.mode !== 'public';
    const sigOf = () => (phone0 ? 'p|' : 'd|') + agents.map(a => a.id + ':' + a.line + ':' + a.R.toFixed(2)).join(',');
    const bright = opts.usage === 'bright';   // 方案 A：星球亮度＝每週剩餘用量；預設方案 B：外圈細弧
    const reduce = window.matchMedia('(prefers-reduced-motion: reduce)');
    const F = 9, FP = 12, SUN_R = 0.42;
    let W = 0, H = 0, dpr = 1, S = 1, cx = 0, cy = 0, phi = 0.47, az = 0, bg = null, mobile = false, roll = false;
    let raf = 0, t0 = performance.now(), tNow = 0, frozen = opts.t != null;
    const stars = (() => { const r = rng(77); return Array.from({ length: 560 }, () => ({ x: r(), y: r(), s: r(), p: r() * TAU, w: 0.6 + r() * 2.4 })); })();

    // 軌道面上的一點 → 世界座標（Y 朝上）：先照軌道面傾斜、再轉到它的方位、最後整體轉 az
    function orbitPoint(line, R, ang) {
      if (roll) { const PH = (opts.tune && opts.tune.ph) || PHONE; // 手機：直接在畫面座標裡放軌道（u＝長軸方向，v＝跟它垂直、往畫面裡外斜），再繞直的軸轉 az
        const P = PH[line], sa = Math.sin(P.a), ca = Math.cos(P.a), sk = Math.sqrt(1 - P.k * P.k);
        const c = R * Math.cos(ang), d = R * Math.sin(ang);
        const X = c * sa + d * ca * P.k, Y = c * ca - d * sa * P.k, Z = d * sk;
        return [X * Math.cos(az) + Z * Math.sin(az), Y, -X * Math.sin(az) + Z * Math.cos(az)];
      }
      const L = LINES[line], ci = Math.cos(L.i), si = Math.sin(L.i), cn = Math.cos(L.node), sn = Math.sin(L.node);
      const px = R * Math.cos(ang), pz = R * Math.sin(ang);
      const y = -pz * si, z1 = pz * ci;
      const x2 = px * cn - z1 * sn, z2 = px * sn + z1 * cn;
      return [x2 * Math.cos(az) - z2 * Math.sin(az), y, x2 * Math.sin(az) + z2 * Math.cos(az)];
    }
    function project(x, Y, z) {
      if (roll) { const p = FP / (FP - z); return { sx: cx + x * S * p, sy: cy + Y * S * p, p, zv: z }; }
      const zv = z * Math.cos(phi) + Y * Math.sin(phi), yv = z * Math.sin(phi) - Y * Math.cos(phi), p = F / (F - zv);
            return { sx: cx + x * S * p, sy: cy + yv * S * p, p, zv };
    }
    // 星系在畫面上佔多大（不含 S）：照現在的方位算
    function bbox() {
      let x0 = -SUN_R, x1 = SUN_R, y0 = -SUN_R, y1 = SUN_R;
      {
        for (const ring of rings) for (let i = 0; i < 48; i++) {
          const [x, y, z] = orbitPoint(ring.line, ring.R, (i / 48) * TAU);
          let hx, hy;
          if (roll) { const p = FP / (FP - z); hx = x * p; hy = y * p; }
          else { const zv = z * Math.cos(phi) + y * Math.sin(phi), yv = z * Math.sin(phi) - y * Math.cos(phi), p = F / (F - zv); hx = x * p; hy = yv * p; }
          x0 = Math.min(x0, hx); x1 = Math.max(x1, hx); y0 = Math.min(y0, hy); y1 = Math.max(y1, hy);
        }
      }
      return { x0, x1, y0, y1 };
    }
    const pad = () => ({ top: mobile ? 62 : 30, bottom: mobile ? 34 : 44, side: mobile ? 8 : 30, m: 0.3 });
    function layout() {
      const box = canvas.parentElement.getBoundingClientRect();
      W = Math.max(300, Math.round(box.width));
      mobile = W < 640; roll = mobile;
      if (!dragged) phi = mobile ? 0.5 : 0.47;
      const b = bbox(), { top, bottom, side, m } = pad();
      if (mobile) { S = (W - 2 * side) / (b.x1 - b.x0 + 2 * m); H = Math.ceil(top + bottom + (b.y1 - b.y0 + 2 * m) * S); }
      else H = Math.round(Math.min(860, Math.max(600, W * 0.66)));
      if (opts.height) H = opts.height;
      fit(b);
      dpr = Math.min(2, window.devicePixelRatio || 1);
      canvas.width = Math.round(W * dpr); canvas.height = Math.round(H * dpr);
      canvas.style.height = H + 'px';
      canvas.style.touchAction = mobile ? 'pan-y' : 'none';
      bg = makeBg();
    }
    function fit(b) {
      b = b || bbox();
      const { top, bottom, side, m } = pad();
      S = Math.min((W - 2 * side) / (b.x1 - b.x0 + 2 * m), (H - top - bottom) / (b.y1 - b.y0 + 2 * m));
      cx = W / 2 - ((b.x0 + b.x1) / 2) * S;
      cy = top + (H - top - bottom) / 2 - ((b.y0 + b.y1) / 2) * S;
    }
    function makeBg() {
      const c = document.createElement('canvas'); c.width = W * dpr; c.height = H * dpr;
      const g = c.getContext('2d'); g.scale(dpr, dpr);
      g.fillStyle = '#04060c'; g.fillRect(0, 0, W, H);
      const neb = [[0.18, 0.3, 0.55, '86,52,140', 0.22], [0.82, 0.7, 0.6, '28,74,140', 0.22], [0.6, 0.15, 0.4, '120,60,110', 0.12], [0.35, 0.85, 0.45, '20,90,110', 0.14]];
      for (const [x, y, rr, col, a] of neb) {
        const gr = g.createRadialGradient(x * W, y * H, 0, x * W, y * H, rr * Math.max(W, H));
        gr.addColorStop(0, `rgba(${col},${a})`); gr.addColorStop(1, `rgba(${col},0)`);
        g.fillStyle = gr; g.fillRect(0, 0, W, H);
      }
      for (const s of stars) {
        const a = 0.2 + s.s * 0.6, rr = s.s > 0.97 ? 1.4 : s.s > 0.85 ? 0.9 : 0.55;
        g.fillStyle = `rgba(${s.s > 0.9 ? '255,240,220' : '200,215,255'},${a})`;
        g.beginPath(); g.arc(s.x * W, s.y * H, rr, 0, TAU); g.fill();
      }
      return c;
    }
    function lightDir(sx, sy) {
      const dx = cx - sx, dy = cy - sy, l = Math.hypot(dx, dy) || 1;
      return [dx / l, dy / l];
    }
    // 軌道線：太陽前面的半圈亮、後面的暗；帶一點工作線的顏色
    function orbit(ring, front) {
      ctx.beginPath();
      let pen = false;
      for (let i = 0; i <= 180; i++) {
        const [x, y, z] = orbitPoint(ring.line, ring.R, (i / 180) * TAU), q = project(x, y, z);
        if ((q.zv >= 0) === front) { if (!pen) { ctx.moveTo(q.sx, q.sy); pen = true; } else ctx.lineTo(q.sx, q.sy); }
        else pen = false;
      }
      const idle = ring.line === 'idle';
      ctx.strokeStyle = `rgba(${LINES[ring.line].rgb},${idle ? (front ? 0.16 : 0.07) : (front ? 0.46 : 0.2)})`;
      ctx.lineWidth = idle ? 0.9 : front ? 1.4 : 1; ctx.stroke();
    }
    function bodyState(a, t) {
      const ang = a.a0 + (0.11 / Math.pow(a.R, 1.5)) * t;
      const [x, y, z] = orbitPoint(a.line, a.R, ang), q = project(x, y, z);
      const rW = (0.075 + 0.125 * a.size) * (mobile ? RWP : 1);
      return { a, ang, x, y, z, q, rW, r: rW * S * q.p };
    }
    function moonPos(b, k, n, t) {
      const rmW = b.rW * 1.85 + 0.05, ang = t * (0.7 + (b.a.seed % 5) * 0.06) + (k / n) * TAU;
      return project(b.x + rmW * Math.cos(ang), b.y + rmW * 0.28 * Math.sin(ang + 0.7), b.z + rmW * Math.sin(ang));
    }
    function moons(b, t, behind) {
      const n = Math.min(6, b.a.perHour);
      if (!n) return;
      const mr = Math.max(1.6, Math.max(0.016, b.rW * 0.2) * S * b.q.p), tex = texture('moon', 9);
      for (let k = 0; k < n; k++) {
        const m = moonPos(b, k, n, t);
        if ((m.zv < b.q.zv) !== behind) continue;
        const [lx, ly] = lightDir(m.sx, m.sy);
        drawSphere(ctx, tex, m.sx, m.sy, mr * (m.p / b.q.p), t * 4 + k * 40, lx, ly, {});
      }
    }
    function moonRing(b) {
      if (!b.a.perHour) return;
      ctx.beginPath();
      for (let i = 0; i <= 48; i++) { const m = moonPos(b, i, 48, 0); i ? ctx.lineTo(m.sx, m.sy) : ctx.moveTo(m.sx, m.sy); }
      ctx.strokeStyle = 'rgba(200,215,255,0.13)'; ctx.lineWidth = 0.8; ctx.stroke();
    }
    // Dot 的環（像土星）：後半圈畫在星球前、前半圈畫在星球後
    function dotRing(b, front) {
      for (const [k, al] of [[1.32, 0.32], [1.5, 0.42], [1.68, 0.24]]) {
        ctx.beginPath(); let pen = false;
        for (let i = 0; i <= 72; i++) {
          const ang = (i / 72) * TAU, rr = b.rW * k;
          const m = project(b.x + rr * Math.cos(ang), b.y + rr * 0.42 * Math.sin(ang), b.z + rr * Math.sin(ang));
          if ((m.zv >= b.q.zv) === front) { pen ? ctx.lineTo(m.sx, m.sy) : ctx.moveTo(m.sx, m.sy); pen = true; } else pen = false;
        }
        ctx.strokeStyle = `rgba(214,226,255,${al})`; ctx.lineWidth = Math.max(1, b.rW * 0.16 * S * b.q.p); ctx.stroke();
      }
    }
    // 外圈細弧：每週剩餘用量（從正上方順時針）；用完充電中改畫紫弧＝這週過了多少，滿圈就重設
    function usageArc(x, y, rr, lw, u) {
      ctx.save(); ctx.lineCap = 'round'; ctx.lineWidth = lw;
      ctx.beginPath(); ctx.arc(x, y, rr, 0, TAU); ctx.strokeStyle = 'rgba(255,255,255,0.08)'; ctx.lineWidth = lw * 0.7; ctx.stroke();
      const f = u.resting ? u.revive : u.left / 100, calm = !u.resting && u.left > 30;   // 夠用的淡淡一圈，要注意的才亮
      if (f > 0) {
        const rgb = u.resting ? REV_RGB : USE_RGB(u.left);
        ctx.beginPath(); ctx.arc(x, y, rr, -Math.PI / 2, -Math.PI / 2 + TAU * f);
        ctx.lineWidth = calm ? lw * 0.7 : lw * 1.15;
        ctx.strokeStyle = `rgba(${rgb},${calm ? 0.42 : 0.98})`;
        if (!calm) { ctx.shadowColor = `rgba(${rgb},0.7)`; ctx.shadowBlur = 6; }
        ctx.stroke();
      }
      ctx.restore();
    }
    function drawBody(b, t) {
      const { a, q, r } = b, [lx, ly] = lightDir(q.sx, q.sy);
      if (a.stuck) { // 卡住：整顆發熱發紅、外圈熱光慢慢脈動
        const pulse = 0.72 + 0.28 * Math.sin(t * 2.2 + a.seed);
        const g = ctx.createRadialGradient(q.sx, q.sy, r * 0.8, q.sx, q.sy, r * 2.6);
        g.addColorStop(0, `rgba(255,80,24,${0.55 * pulse})`); g.addColorStop(0.45, `rgba(255,40,10,${0.2 * pulse})`); g.addColorStop(1, 'rgba(255,40,10,0)');
        ctx.fillStyle = g; ctx.beginPath(); ctx.arc(q.sx, q.sy, r * 2.6, 0, TAU); ctx.fill();
      }
      if (bright && a.usage && !a.stuck && !a.usage.resting) { // 亮度方案：剩越多，外面的光暈越亮
        const k = a.usage.left / 100, rgb = a.idle ? '200,210,230' : LINES[a.line].rgb;
        const g = ctx.createRadialGradient(q.sx, q.sy, r * 0.9, q.sx, q.sy, r * 2.1);
        g.addColorStop(0, `rgba(${rgb},${0.42 * k})`); g.addColorStop(1, `rgba(${rgb},0)`);
        ctx.fillStyle = g; ctx.beginPath(); ctx.arc(q.sx, q.sy, r * 2.1, 0, TAU); ctx.fill();
      }
      moonRing(b);
      moons(b, t, true);
      if (a.dot) dotRing(b, false);
      drawSphere(ctx, texture(a.kind, a.seed, false), q.sx, q.sy, r, t * a.spin + a.seed, lx, ly, { atm: ATM[a.kind], emissive: a.stuck });
      const shade = bright ? (a.usage && !a.stuck ? (a.usage.resting ? 0.86 : 0.6 * (1 - a.usage.left / 100)) : 0)   // 亮度跟剩餘用量成正比
        : a.idle ? (a.usage && a.usage.resting ? 0.5 : 0.18) : 0;
      if (shade) { ctx.fillStyle = `rgba(4,6,12,${shade})`; ctx.beginPath(); ctx.arc(q.sx, q.sy, r, 0, TAU); ctx.fill(); }
      if (a.usage && (!bright || a.usage.resting)) usageArc(q.sx, q.sy, r * 1.3 + 2.5, Math.max(1.6, Math.min(3.2, r * 0.13)), a.usage);
      if (a.dot) dotRing(b, true);
      moons(b, t, false);
    }
    // 沿著一串點，照長度比例取位置
    function along(pts, f) {
      const L = [0];
      for (let i = 1; i < pts.length; i++) L.push(L[i - 1] + Math.hypot(pts[i].sx - pts[i - 1].sx, pts[i].sy - pts[i - 1].sy));
      const want = f * L[L.length - 1];
      let i = 1; while (i < pts.length - 1 && L[i] < want) i++;
      const u = (want - L[i - 1]) / ((L[i] - L[i - 1]) || 1), A = pts[i - 1], B = pts[i];
      return { sx: A.sx + (B.sx - A.sx) * u, sy: A.sy + (B.sy - A.sy) * u, p: A.p + (B.p - A.p) * u };
    }
    function glowDot(x, y, rr, rgb, a) {
      const g = ctx.createRadialGradient(x, y, 0, x, y, rr * 3.2);
      g.addColorStop(0, `rgba(255,255,255,${a})`); g.addColorStop(0.22, `rgba(${rgb},${a * 0.9})`); g.addColorStop(1, `rgba(${rgb},0)`);
      ctx.fillStyle = g; ctx.beginPath(); ctx.arc(x, y, rr * 3.2, 0, TAU); ctx.fill();
    }
    // 溝通光束：從太陽沿著那顆星球的軌道面彎出去（像被拖著的光流）。
    //   粗細、亮度＝近 1 小時訊息數；金色光點往外＝總指揮派工／催，藍色光點往內＝回報；沒聯絡就沒有光束
    function beam(b, t) {
      const { a } = b, c = a.out + a.inn;
      if (!c) return;
      const s0 = (SUN_R * 1.25) / a.R, s1 = 1 - (b.rW * 1.05) / a.R, pts = [];
      for (let i = 0; i <= 36; i++) {
        const s = s0 + (s1 - s0) * (i / 36);
        const [x, y, z] = orbitPoint(a.line, a.R * s, b.ang - 1.15 * (1 - s));
        pts.push(project(x, y, z));
      }
      const end = a.stuck ? STUCK_RGB : LINES[a.line].rgb, k = Math.sqrt(c), pm = (pts[0].p + pts[pts.length - 1].p) / 2;
      ctx.save(); ctx.globalCompositeOperation = 'lighter'; ctx.lineCap = 'round';
      const A = pts[0], B = pts[pts.length - 1];
      for (const [wid, al] of [[2 + 2.2 * k, 0.022 + 0.011 * k], [0.6 + 0.26 * k, 0.07 + 0.035 * k]]) {
        const g = ctx.createLinearGradient(A.sx, A.sy, B.sx, B.sy);
        g.addColorStop(0, `rgba(255,196,110,0)`); g.addColorStop(0.3, `rgba(255,196,110,${al})`); g.addColorStop(1, `rgba(${end},${al * 1.2})`);
        ctx.strokeStyle = g; ctx.lineWidth = wid * pm * (mobile ? 0.85 : 1);
        ctx.beginPath(); pts.forEach((q, i) => (i ? ctx.lineTo(q.sx, q.sy) : ctx.moveTo(q.sx, q.sy))); ctx.stroke();
      }
      const sp = 0.2, ph = (a.seed % 13) / 13;
      // 光點：每 2 則訊息 1 顆（最多 5 顆），一來一回不擠成一串
      const nO = Math.min(5, Math.ceil(a.out / 2)), nI = Math.min(5, Math.ceil(a.inn / 2)), pr = 1.25 * (mobile ? 0.9 : 1);
      for (let j = 0; j < nO; j++) { const f = (t * sp + j / nO + ph) % 1, q = along(pts, f); glowDot(q.sx, q.sy, pr * q.p, '255,206,120', 0.85 * Math.min(1, f * 4)); }
      for (let j = 0; j < nI; j++) { const f = (t * sp + j / nI + ph * 0.5) % 1, q = along(pts, 1 - f); glowDot(q.sx, q.sy, pr * q.p, '130,215,255', 0.85 * Math.min(1, (1 - f) * 4)); }
      ctx.restore();
    }
    // 搭檔弧線：同一張卡寫程式和驗證的兩位之間，往上拱的細光線＋來回的光點
    function pairArc(P, Q, n, t) {
      const dx = Q.x - P.x, dy = Q.y - P.y, dz = Q.z - P.z, dist = Math.hypot(dx, dy, dz) || 1;
      const h = 0.18 + 0.16 * dist, s0 = (P.rW * 1.1) / dist, s1 = 1 - (Q.rW * 1.1) / dist, pts = [];
      for (let i = 0; i <= 28; i++) {
        const s = s0 + (s1 - s0) * (i / 28);
        pts.push(project(P.x + dx * s, P.y + dy * s + h * Math.sin(Math.PI * s), P.z + dz * s));
      }
      ctx.save(); ctx.globalCompositeOperation = 'lighter'; ctx.lineCap = 'round';
      ctx.strokeStyle = 'rgba(170,255,215,0.2)'; ctx.lineWidth = 1.1;
      ctx.setLineDash([3, 5]);
      ctx.beginPath(); pts.forEach((q, i) => (i ? ctx.lineTo(q.sx, q.sy) : ctx.moveTo(q.sx, q.sy))); ctx.stroke();
      ctx.setLineDash([]);
      for (let j = 0; j < n; j++) {
        const f = (t * 0.16 + j / n) % 1, q = along(pts, j % 2 ? 1 - f : f);
        glowDot(q.sx, q.sy, 1.2 * q.p, '170,255,215', 0.75);
      }
      ctx.restore();
    }
    function drawSun(t) {
      const R = SUN_R * S;
      const pulse = 1 + 0.025 * Math.sin(t * 1.3);
      const g = ctx.createRadialGradient(cx, cy, R * 0.7, cx, cy, R * 3.4 * pulse);
      g.addColorStop(0, 'rgba(255,206,110,0.55)'); g.addColorStop(0.25, 'rgba(255,150,50,0.22)'); g.addColorStop(0.6, 'rgba(255,110,30,0.06)'); g.addColorStop(1, 'rgba(255,110,30,0)');
      ctx.fillStyle = g; ctx.beginPath(); ctx.arc(cx, cy, R * 3.4 * pulse, 0, TAU); ctx.fill();
      ctx.save(); ctx.beginPath(); ctx.arc(cx, cy, R, 0, TAU); ctx.clip();
      sphereTexture(ctx, texture('sun', 5), cx, cy, R, t * 3);
      const limb = ctx.createRadialGradient(cx, cy, 0, cx, cy, R);
      limb.addColorStop(0, 'rgba(255,255,230,0.55)'); limb.addColorStop(0.55, 'rgba(255,230,160,0.12)'); limb.addColorStop(0.85, 'rgba(255,120,20,0.18)'); limb.addColorStop(1, 'rgba(190,60,0,0.55)');
      ctx.fillStyle = limb; ctx.fillRect(cx - R, cy - R, 2 * R, 2 * R);
      ctx.restore();
      if (!bright && boss) usageArc(cx, cy, R * 1.12 + 4, mobile ? 2.6 : 3.2, boss);
    }
    function labels(bs) {
      const FONT = '-apple-system, "PingFang TC", "Noto Sans TC", sans-serif';
      const placed = [], draws = [];
      const hit = (x, y, w, h) => placed.some(p => x < p.x + p.w && x + w > p.x && y < p.y + p.h && y + h > p.y);
      const onDisc = (x, y, w, h, d) => { const nx = Math.max(x, Math.min(d.x, x + w)), ny = Math.max(y, Math.min(d.y, y + h)); return Math.hypot(nx - d.x, ny - d.y) < d.r * 0.9; };
      // 太陽＝總指揮／值班：名字放太陽正下方
      const R = SUN_R * S, sfs = mobile ? 10.5 : 13;
      ctx.font = `700 ${sfs}px ${FONT}`;
      const st = (mobile ? M.sunShort : M.sunName) + (bright && boss ? (mobile ? ' ' : ' · 用量 ') + boss.left + '%' : ''), sw = ctx.measureText(st).width + 20, sh = sfs + 10;
      const discs = bs.map(b => ({ x: b.q.sx, y: b.q.sy, r: b.r * 1.15 + 3, zv: b.q.zv, b }));
      const keepIn = (x, y, w, h) => [Math.max(4, Math.min(x, W - 4 - w)), Math.max(4, Math.min(y, H - 4 - h))];   // 超出畫面就推回來
      // 名牌放太陽正下方；那裡有星球就改正上方、右邊、左邊
      const sunCand = [[cx - sw / 2, cy + R + 8], [cx - sw / 2, cy - R - 8 - sh], [cx + R + 10, cy - sh / 2], [cx - R - 10 - sw, cy - sh / 2]].map(([x, y]) => keepIn(x, y, sw, sh));
      const sp0 = sunCand.find(([x, y]) => !discs.some(d => onDisc(x, y, sw, sh, d))) || sunCand[0];
      const sun = { x: sp0[0], y: sp0[1], w: sw, h: sh };
      placed.push(sun);
      placed.push(battery(false));
      const u0 = a => a.usage || {};
      const prio = b => (b.a.stuck ? 3 : b.a.dot ? 2 : (u0(b.a).resting || (b.a.usage && b.a.usage.left <= (bright ? 30 : 10))) ? 1 : 0);
      const order = bs.slice().sort((p, q) => (prio(q) - prio(p)) || (q.q.zv - p.q.zv)); // 卡住的、Dot 的名字一定看得到
      for (const b of order) {
        const { a, q, r } = b;
        if (q.zv < 0 && Math.hypot(q.sx - cx, q.sy - cy) < R - r * 0.3) continue;   // 整顆躲在太陽後面
        const fs = Math.max(mobile ? 9.5 : 10, Math.min(mobile ? 12 : 14, (mobile ? 10.5 : 12.5) * q.p));
        ctx.font = `600 ${fs}px ${FONT}`;
        const u = u0(a);
        const text = a.stuck ? a.name + ' 卡住' : u.resting ? a.name + ' 充電中' : a.name;
        const tail = [];   // 名字後面的小字：剩幾 %（10% 以下才寫）、額外符元
        if (a.usage && !u.resting && u.left <= (bright ? 30 : 10)) tail.push([' 剩 ' + u.left + '%', u.left <= 10 ? '#ff8f7c' : '#ffd36b']);
        if (u.extraText) tail.push([' ＋' + u.extraText, '#ffd27a']);
        const tw = tail.reduce((s2, [tt]) => s2 + ctx.measureText(tt).width, 0);
        const w = ctx.measureText(text).width + tw + fs * 0.9, h = fs + 5;
        const blockers = discs.filter(d => d.b !== b);
        if (q.zv < 0) blockers.push({ x: cx, y: cy, r: R });
        const out = (x, y) => x < 4 || y < 4 || x + w > W - 4 || y + h > H - 4;   // 名字不出畫面
        const bad = (x, y) => out(x, y) || hit(x, y, w, h) || blockers.some(d => onDisc(x, y, w, h, d));
        const moonDrop = a.perHour ? (b.rW * 1.85 + 0.05) * S * q.p * 0.62 : 0;
        const x0 = q.sx - w / 2, below = q.sy + Math.max(r, moonDrop) + 5;
        const up = q.sy - r - h - 4, dg = r * 0.75 + 3;
        const cand = [[x0, below], [x0, up], [q.sx + r + 4, q.sy - h / 2], [q.sx - r - 4 - w, q.sy - h / 2],
          [q.sx + dg, q.sy + dg], [q.sx - dg - w, q.sy + dg], [q.sx + dg, q.sy - dg - h], [q.sx - dg - w, q.sy - dg - h], [x0, below + h]];
        let pick = cand.find(([cx0, cy0]) => !bad(cx0, cy0)), faded = false;
        if (!pick) pick = cand.find(([cx0, cy0]) => !out(cx0, cy0) && !hit(cx0, cy0, w, h));   // 至少不跟別的名字疊
        if (!pick) { pick = cand.find(([cx0, cy0]) => !out(cx0, cy0)) || keepIn(...cand[0], w, h); faded = true; }
        const [x, y] = pick;
        placed.push({ x, y, w, h });
        draws.push({ a, x, y, w, h, fs, text, tail, alpha: faded ? 0.3 : Math.min(1, 0.55 + q.p * 0.35) });
      }
      for (const d of draws) {
        ctx.globalAlpha = d.alpha;
        ctx.font = `600 ${d.fs}px ${FONT}`;
        ctx.fillStyle = `rgb(${d.a.stuck ? STUCK_RGB : LINES[d.a.line].rgb})`;
        ctx.beginPath(); ctx.arc(d.x + d.fs * 0.32, d.y + d.h / 2, d.fs * 0.22, 0, TAU); ctx.fill();
        ctx.fillStyle = d.a.stuck ? '#ffb39e' : d.a.usage && d.a.usage.resting ? '#cdb2ff' : d.a.idle ? '#a3acbf' : '#e6ecf8';
        ctx.textBaseline = 'middle'; ctx.fillText(d.text, d.x + d.fs * 0.7, d.y + d.h / 2 + 0.5);
        let tx = d.x + d.fs * 0.7 + ctx.measureText(d.text).width;
        for (const [tt, col] of d.tail) { ctx.fillStyle = col; ctx.fillText(tt, tx, d.y + d.h / 2 + 0.5); tx += ctx.measureText(tt).width; }
      }
      ctx.globalAlpha = 1;
      ctx.font = `700 ${sfs}px ${FONT}`;
      ctx.fillStyle = 'rgba(12,9,4,0.62)';
      ctx.beginPath(); ctx.roundRect(sun.x, sun.y, sun.w, sun.h, 8); ctx.fill();
      ctx.fillStyle = '#ffd98a'; ctx.textBaseline = 'middle'; ctx.fillText(st, sun.x + 10, sun.y + sun.h / 2 + 1);
    }
    // 右上角電池（同中樞現在的總電量）：51–100 充足綠、21–50 留意黃、11–20 低電量橘、0–10 危急紅；狀態字一直顯示
    const battPct = M.battPct;
    let lastBatt = null, lastBs = [];
    function battery(draw) {
      const FONT = '-apple-system, "PingFang TC", "Noto Sans TC", sans-serif';
      const fs = mobile ? 11.5 : 13, tone = battPct == null ? ['150,158,175', '讀不到'] : battPct > 50 ? ['110,220,140', '充足'] : battPct > 20 ? ['255,206,92', '留意'] : battPct > 10 ? ['255,150,70', '低電量'] : ['255,90,70', '危急'];
      ctx.font = `700 ${fs}px ${FONT}`;
      const l1 = '全體用量 ' + (battPct == null ? '—' : battPct + '%') + '・' + tone[1], l2 = M.battNote;
      const bw = fs * 2.3, bh = fs * 1.1, gap = 8;
      const w1 = ctx.measureText(l1).width; ctx.font = `500 ${fs - 2}px ${FONT}`; const w2 = ctx.measureText(l2).width;
      const w = bw + gap + Math.max(w1, w2) + 22, h = fs * 2.6 + 12;
      const x = W - w - (mobile ? 8 : 16), y = mobile ? 8 : 14;
      if (!draw) return { x, y, w, h };
      lastBatt = { x, y, w, h };
      ctx.fillStyle = 'rgba(8,12,24,0.72)'; ctx.beginPath(); ctx.roundRect(x, y, w, h, 10); ctx.fill();
      ctx.strokeStyle = 'rgba(140,170,230,0.22)'; ctx.lineWidth = 1; ctx.stroke();
      const bx = x + 10, by = y + (h - bh) / 2;
      ctx.strokeStyle = `rgba(${tone[0]},0.95)`; ctx.lineWidth = 1.5; ctx.beginPath(); ctx.roundRect(bx, by, bw, bh, 3); ctx.stroke();
      ctx.fillStyle = `rgba(${tone[0]},0.95)`; ctx.fillRect(bx + bw + 1, by + bh * 0.3, 2.5, bh * 0.4);
      ctx.fillRect(bx + 2.5, by + 2.5, (bw - 5) * (battPct || 0) / 100, bh - 5);
      ctx.textBaseline = 'middle';
      ctx.font = `700 ${fs}px ${FONT}`; ctx.fillStyle = `rgb(${tone[0]})`; ctx.fillText(l1, bx + bw + gap + 4, y + h * 0.36);
      ctx.font = `500 ${fs - 2}px ${FONT}`; ctx.fillStyle = '#9aa6bf'; ctx.fillText(l2, bx + bw + gap + 4, y + h * 0.7);
    }
    function frame(t) {
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.drawImage(bg, 0, 0, W, H);
      for (let i = 0; i < stars.length; i += 9) {
        const s = stars[i], a = 0.25 + 0.35 * (0.5 + 0.5 * Math.sin(t * s.w + s.p));
        ctx.fillStyle = `rgba(255,250,240,${a})`; ctx.beginPath(); ctx.arc(s.x * W, s.y * H, 0.9, 0, TAU); ctx.fill();
      }
      const bs = agents.map(a => bodyState(a, t)).sort((p, q) => p.q.zv - q.q.zv);
      lastBs = bs;
      const byAgent = new Map(bs.map(b => [b.a, b]));
      for (const ring of rings) orbit(ring, false);
      for (const b of bs) if (b.q.zv < 0) beam(b, t);
      for (const b of bs) if (b.q.zv < 0) drawBody(b, t);
      drawSun(t);
      for (const ring of rings) orbit(ring, true);
      for (const b of bs) if (b.q.zv >= 0) beam(b, t);
      for (const b of bs) if (b.q.zv >= 0) drawBody(b, t);
      if (showPairs) for (const p of pairs) pairArc(byAgent.get(p.a), byAgent.get(p.b), p.n, t);
      labels(bs);
      battery(true);
    }
    // 星球彼此、跟太陽重疊得最少的時刻：t:'auto' 的效果圖用這一刻，動畫也從這一刻開始
    // 擠不擠：每顆星球連外圈用量弧算一個圈，兩圈之間至少留 GAP px；不夠的差距平方加總（越近罰越重）
    const GAP = () => (mobile ? ((opts.tune && opts.tune.g) || 24) : 16);   // 手機星球之間還要放得下名字（真資料 30 顆：目標手機 ≥18px、電腦 ≥13px，留一點餘裕）
    function crowd(t) {
      const bs = agents.map(a => bodyState(a, t)), ring = b => b.r * 1.3 + 3, sunR = SUN_R * S * 1.12 + 6;
      let score = 0, minGap = Infinity, tight = 0;
      for (let i = 0; i < bs.length; i++) {
        const A = bs[i];
        const ds = Math.hypot(A.q.sx - cx, A.q.sy - cy) - sunR - ring(A);
        if (!(A.q.zv < 0 && ds < -ring(A))) score += 2 * Math.max(0, GAP() - ds) ** 2;   // 整顆躲在太陽後面的不算
        for (let j = i + 1; j < bs.length; j++) {
          const B = bs[j], g = Math.hypot(A.q.sx - B.q.sx, A.q.sy - B.q.sy) - ring(A) - ring(B);
          minGap = Math.min(minGap, g); if (g < GAP()) tight++;
          score += Math.max(0, GAP() - g) ** 2;
        }
      }
      return { score, minGap, tight };
    }
    function calmest() {
      let best = 30, bestScore = Infinity;
      for (let t = 0; t <= 600; t += 0.5) {
        const sc = crowd(t).score;
        if (sc < bestScore) { bestScore = sc; best = t; }
      }
      return best;
    }
    // 滑鼠移到星圖上就停轉（星球一直在動很難點），移開接著轉
    let hold = false;
    function loop(now) {
      if (hold) t0 = now - (tNow - startT) * 1000;
      tNow = (now - t0) / 1000 + startT;
      frame(tNow);
      raf = requestAnimationFrame(loop);
    }
    function start() { cancelAnimationFrame(raf); if (frozen || reduce.matches) frame(tNow || 30); else raf = requestAnimationFrame(loop); }

    // 拖曳：左右轉方向；電腦版上下改俯角（手機上下留給捲動頁面）。沒拖動的一下＝點：點星球開詳情、點太陽看值班、點右上角電池看全體用量
    let drag = null, dragged = KEEP.sig[0] === sigOf()[0] && KEEP.dragged;   // 轉過的角度一直留著：看詳情時資料換了一輪，回來還是原本的方向
    if (dragged) { az = KEEP.az; phi = KEEP.phi; }
    const pick = (x, y) => {
      if (lastBatt && x >= lastBatt.x && x <= lastBatt.x + lastBatt.w && y >= lastBatt.y && y <= lastBatt.y + lastBatt.h) return { battery: true };
      let best = null, bd = Infinity;
      for (const b of lastBs) { const d = Math.hypot(x - b.q.sx, y - b.q.sy); if (d <= Math.max(b.r * 1.5, 16) && d - b.r < bd) { bd = d - b.r; best = b; } }
      if (best) return { id: best.a.id };
      if (Math.hypot(x - cx, y - cy) <= SUN_R * S * 1.1) return { id: M.holder || 'commander' };
      return null;
    };
    const at = e => { const r = canvas.getBoundingClientRect(); return [e.clientX - r.left, e.clientY - r.top]; };
    const down = e => { drag = { x: e.clientX, y: e.clientY, az, phi, moved: false }; try { canvas.setPointerCapture(e.pointerId); } catch (err) { /* 略 */ } };
    const enter = e => { if (e.pointerType === 'mouse') hold = true; };
    const leave = () => { hold = false; };
    const move = e => {
      if (!drag) { const h = pick(...at(e)); canvas.style.cursor = h ? 'pointer' : 'grab'; return; }
      if (!drag.moved && Math.hypot(e.clientX - drag.x, e.clientY - drag.y) < 5) return;
      drag.moved = true; dragged = true; canvas.style.cursor = 'grabbing';
      az = drag.az + (e.clientX - drag.x) * 0.006;
      if (!mobile) { phi = Math.max(0.22, Math.min(1.15, drag.phi + (e.clientY - drag.y) * 0.004)); fit(); }
      KEEP.az = az; KEEP.phi = phi; KEEP.dragged = true;
      if (frozen || reduce.matches) frame(tNow || 30);
    };
    const up = e => {
      const d = drag; drag = null; canvas.style.cursor = 'grab';
      if (!d || d.moved || !e || e.type === 'pointercancel') return;
      const h = pick(...at(e));
      if (h && h.battery && typeof opts.onBattery === 'function') opts.onBattery();
      else if (h && h.id && typeof opts.onPick === 'function') opts.onPick(h.id);
    };
    canvas.style.cursor = 'grab';
    canvas.addEventListener('pointerdown', down); canvas.addEventListener('pointermove', move);
    canvas.addEventListener('pointerup', up); canvas.addEventListener('pointercancel', up);
    canvas.addEventListener('pointerenter', enter); canvas.addEventListener('pointerleave', leave);
    const ro = new ResizeObserver(() => { layout(); if (frozen || reduce.matches) frame(tNow || 30); });
    ro.observe(canvas.parentElement);
    const onReduce = () => start();
    reduce.addEventListener('change', onReduce);
    layout();
    // 每分鐘重讀資料會重新掛載：星系排法沒變就接著轉（不跳回起點），變了才重找最不擠的時刻
    const reuse = opts.t == null && KEEP.sig === sigOf();
    const startT = reuse ? KEEP.startT + (performance.now() - KEEP.wall0) / 1000 : opts.t === 'auto' || opts.t == null ? calmest() : opts.t;
    // 再把每條軌道上的星球一起轉一個角度（軌道上的位置本來就沒有意義），一條一條試，留最不擠的
    if (reuse) agents.forEach(a => { if (KEEP.a0.has(a.id)) a.a0 = KEEP.a0.get(a.id); });
    else if (opts.t === 'auto' || opts.t == null) {
      for (let pass = 0; pass < 3; pass++) for (const ring of rings) {
        const mine = agents.filter(a => a.ringRef === ring), base = mine.map(a => a.a0);
        let bestD = 0, bestS = crowd(startT).score;
        for (let k = 1; k < 24; k++) {
          const d = (k / 24) * TAU; mine.forEach((a, i) => { a.a0 = base[i] + d; });
          const sc = crowd(startT).score; if (sc < bestS - 1e-6) { bestS = sc; bestD = d; }
        }
        mine.forEach((a, i) => { a.a0 = base[i] + bestD; });
      }
      // 真資料的星球數和軌道分布每次不同：整條轉完還擠，再一顆一顆小幅前後挪（同一條軌道上的鄰居至少隔平均間距的六成）
      for (let pass = 0; pass < 4; pass++) for (const a of agents) {
        const mates = agents.filter(b => b !== a && b.ringRef === a.ringRef), base = a.a0, minSep = mates.length ? (TAU / (mates.length + 1)) * 0.6 : 0;
        const ok = v => mates.every(b => { const d = Math.abs(((v - b.a0) % TAU + TAU * 1.5) % TAU - TAU / 2); return d >= minSep; });
        let bestV = base, bestS = crowd(startT).score;
        for (let k = -6; k <= 6; k++) {
          if (!k) continue;
          const v = base + k * 0.07; if (!ok(v)) continue;
          a.a0 = v; const sc = crowd(startT).score; if (sc < bestS - 1e-6) { bestS = sc; bestV = v; }
        }
        a.a0 = bestV;
      }
    }
    tNow = startT;
    if (opts.t == null) { KEEP.sig = sigOf(); KEEP.a0 = new Map(agents.map(a => [a.id, a.a0])); KEEP.startT = startT; KEEP.wall0 = performance.now(); }
    { const c = crowd(startT); canvas.dataset.crowd = `最近兩顆的間距 ${Math.round(c.minGap)}px，不到 ${GAP()}px 的 ${c.tight} 組`; }
    start();
    return () => {
      cancelAnimationFrame(raf); ro.disconnect(); reduce.removeEventListener('change', onReduce);
      canvas.removeEventListener('pointerdown', down); canvas.removeEventListener('pointermove', move);
      canvas.removeEventListener('pointerup', up); canvas.removeEventListener('pointercancel', up);
      canvas.removeEventListener('pointerenter', enter); canvas.removeEventListener('pointerleave', leave);
    };
  }
  root.HubUniverse = { mount: mountUniverse, model: modelFrom, legendHtml, LINES };
})(window);
