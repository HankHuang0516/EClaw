#!/usr/bin/env node
/**
 * Draws the chart, screen and diagram pictures of the Arena picture task from the data in arena-pictures.js.
 *
 *   node backend/scripts/draw-arena-pictures.js            all of them
 *   node backend/scripts/draw-arena-pictures.js pic-24.png  one
 *
 * CHROME_CHANNEL=chrome uses the installed Chrome. Look at every picture afterwards: a label that does not fit
 * or two that overlap make the question unfair.
 */
'use strict';

const fs = require('fs');
const path = require('path');
const { PICTURES } = require('../arena-pictures');

const OUT = path.join(__dirname, '../public/arena/assets');
const W = 1200, H = 900;
const HUES = { red: '#dc2626', green: '#16a34a', blue: '#2563eb', gold: '#f59e0b', gray: '#9ca3af' };
const INK = '#1f2937';

const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;');
const text = (x, y, s, size = 36, more = '') => `<text x="${x}" y="${y}" font-size="${size}" text-anchor="middle" dominant-baseline="middle" ${more}>${esc(s)}</text>`;
const svg = (body, bg = '#fff', ink = INK) => `<body style="margin:0;background:${bg}"><svg width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" font-family="Helvetica,Arial,sans-serif" fill="${ink}">${body}</svg>`;
const page = (css, body) => `<style>*{box-sizing:border-box}body{margin:0;width:${W}px;height:${H}px;font-family:Helvetica,Arial,sans-serif;color:${INK};display:flex;align-items:center;justify-content:center}${css}</style><body>${body}</body>`;
const arrow = (x1, y1, x2, y2) => {
    const a = Math.atan2(y2 - y1, x2 - x1);
    const p = (t) => `${x2 - 22 * Math.cos(a + t)},${y2 - 22 * Math.sin(a + t)}`;
    return `<line x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}" stroke="#475569" stroke-width="5"/><polygon points="${x2},${y2} ${p(0.45)} ${p(-0.45)}" fill="#475569"/>`;
};
const star = (cx, cy, r, attrs) => `<polygon points="${[...Array(10)].map((_, i) => { const a = -Math.PI / 2 + i * Math.PI / 5, q = i % 2 ? r * 0.42 : r; return `${cx + q * Math.cos(a)},${cy + q * Math.sin(a)}`; }).join(' ')}" ${attrs}/>`;

const DRAW = {
    bars(d) {
        const max = Math.max(...d.bars.map(b => b[1]));
        const n = d.bars.length;
        const marks = d.bars.map(([label, value], i) => {
            const len = (value / max) * (d.sideways ? 720 : 540);
            if (d.sideways) {
                const y = 210 + i * 200;
                return `<rect x="290" y="${y}" width="${len}" height="120" fill="${HUES[d.color]}"/>${text(160, y + 60, label, 40)}${text(290 + len + 50, y + 60, value, 44, 'font-weight="700"')}`;
            }
            const x = 112 + (i + 0.5) * (976 / n) - 75;
            return `<rect x="${x}" y="${760 - len}" width="150" height="${len}" fill="${HUES[d.color]}"/>${text(x + 75, 805, label, 40)}${text(x + 75, 725 - len, value, 44, 'font-weight="700"')}`;
        }).join('');
        const axis = d.sideways ? '<line x1="290" y1="170" x2="290" y2="770" stroke="#475569" stroke-width="4"/>' : '<line x1="110" y1="760" x2="1090" y2="760" stroke="#475569" stroke-width="4"/>';
        return svg(text(600, 80, d.title, 52, 'font-weight="700"') + marks + axis);
    },
    line(d) {
        const max = Math.max(...d.points.map(p => p[1]));
        const at = d.points.map(([, v], i) => [210 + i * 270, 700 - (v / max) * 440]);
        const low = (i) => [at[i - 1], at[i + 1]].every(p => !p || p[1] < at[i][1]); // the label of a dip goes under it
        return svg(text(600, 80, d.title, 52, 'font-weight="700"')
            + '<path d="M110 170V760H1110" fill="none" stroke="#475569" stroke-width="4"/>'
            + `<polyline points="${at.map(p => p.join()).join(' ')}" fill="none" stroke="${HUES.blue}" stroke-width="8"/>`
            + at.map(([x, y], i) => `<circle cx="${x}" cy="${y}" r="13" fill="${HUES.blue}"/>${text(x, y + (low(i) ? 55 : -48), `$${d.points[i][1]}K`, 42, 'font-weight="700"')}${text(x, 805, d.points[i][0], 40)}`).join(''));
    },
    pie(d) {
        const hues = ['#2563eb', '#f59e0b', '#16a34a', '#dc2626', '#64748b'];
        let from = -Math.PI / 2;
        const slices = d.parts.map(([label, value], i) => {
            const to = from + (value / 100) * 2 * Math.PI;
            const path = `<path d="M390 500L${390 + 300 * Math.cos(from)} ${500 + 300 * Math.sin(from)}A300 300 0 ${value > 50 ? 1 : 0} 1 ${390 + 300 * Math.cos(to)} ${500 + 300 * Math.sin(to)}Z" fill="${hues[i]}" stroke="#fff" stroke-width="5"/>`;
            from = to;
            const y = 300 + i * 100;
            return `${path}<rect x="760" y="${y - 22}" width="44" height="44" fill="${hues[i]}"/><text x="825" y="${y}" font-size="36" dominant-baseline="middle">${esc(label)} <tspan font-weight="700">${value}%</tspan></text>`;
        }).join('');
        return svg(text(600, 90, d.title, 52, 'font-weight="700"') + slices);
    },
    table(d) {
        const line = d.dark ? '#334155' : '#cbd5e1';
        const rows = d.rows.map((r, i) => {
            const marked = d.mark && d.mark.row === i;
            const hue = marked ? HUES[d.mark.color] : '';
            return `<tr style="${marked ? `background:${hue};color:#fff;font-weight:700` : ''}">${r.map((c, j) => `<td>${esc(c)}${d.stars && d.stars.includes(i) && j === 1 ? ` <span style="color:${HUES.gold}">★</span>` : ''}</td>`).join('')}</tr>`;
        }).join('');
        return page(`body{background:${d.dark ? '#0f172a' : '#fff'};color:${d.dark ? '#e2e8f0' : INK}}main{width:1060px}h1{font-size:52px;margin:0 0 34px}table{width:100%;border-collapse:collapse;font-size:38px}td,th{padding:22px 24px;text-align:left;border-bottom:3px solid ${line}}th{opacity:.7}`,
            `<main><h1>${esc(d.title)}</h1><table><tr>${d.head.map(h => `<th>${esc(h)}</th>`).join('')}</tr>${rows}${d.foot ? `<tr style="font-weight:700;background:#e2e8f0">${d.foot.map(c => `<td>${esc(c)}</td>`).join('')}</tr>` : ''}</table></main>`);
    },
    cards(d) {
        return page('body{background:#f1f5f9}main{width:1060px}h1{font-size:48px}.g{display:grid;grid-template-columns:1fr 1fr;gap:30px}.c{background:#fff;border:3px solid #cbd5e1;border-radius:20px;padding:36px;font-size:34px}b{display:block;font-size:84px;margin:14px 0}',
            `<main><h1>${esc(d.title)}</h1><div class="g">${d.cards.map(c => `<div class="c">${esc(c.label)}<b>${esc(c.value)}</b>${esc(c.change)}</div>`).join('')}</div></main>`);
    },
    versus(d) {
        return page(`body{background:#f1f5f9}.g{display:grid;grid-template-columns:1fr 1fr;gap:40px;width:1060px}.c{background:#fff;border:4px solid #cbd5e1;border-radius:20px;padding:44px;font-size:34px}h1{font-size:50px;margin:0 0 20px;height:120px}p{display:flex;justify-content:space-between;margin:0;padding:26px 0;border-top:3px solid #e2e8f0}b{font-size:46px}.w{border-color:${HUES.green}}i{display:table;font-style:normal;font-size:32px;background:${HUES.green};color:#fff;border-radius:99px;padding:8px 26px;margin-top:10px}`,
            `<div class="g">${d.sides.map((s, i) => `<div class="c ${i === d.winner ? 'w' : ''}"><h1>${esc(s.name)}${i === d.winner ? `<i>${esc(d.badge)}</i>` : ''}</h1>${s.rows.map(r => `<p>${esc(r[0])}<b>${esc(r[1])}</b></p>`).join('')}</div>`).join('')}</div>`);
    },
    pipeline(d) {
        const look = { ok: ['green', '✓', 'Passed'], bad: ['red', '✕', d.alert], skip: ['gray', '–', 'Skipped'] };
        return svg(`<line x1="150" y1="400" x2="1050" y2="400" stroke="#cbd5e1" stroke-width="12"/>` + d.stages.map((s, i) => {
            const [hue, sign, word] = look[s.state], x = 130 + i * 235;
            return `<circle cx="${x}" cy="400" r="72" fill="${HUES[hue]}"/>${text(x, 404, sign, 76, 'fill="#fff" font-weight="700"')}${text(x, 530, s.name, 32, 'font-weight="700"')}${text(x, 585, word, 30, `fill="${hue === 'gray' ? '#4b5563' : HUES[hue]}"`)}`;
        }).join(''));
    },
    decision(d) {
        const box = (x, y, s, fill) => `<rect x="${x - 170}" y="${y - 55}" width="340" height="110" rx="16" fill="${fill}" stroke="#475569" stroke-width="4"/>${text(x, y, s, 40)}`;
        return svg(box(600, 110, d.start, '#e0f2fe') + arrow(600, 165, 600, 262)
            + `<polygon points="600,265 830,430 600,595 370,430" fill="#fef3c7" stroke="#475569" stroke-width="4"/>${text(600, 430, d.question, 44, 'font-weight="700"')}`
            + '<path d="M370 430H230V590M830 430H970V590" fill="none" stroke="#475569" stroke-width="5"/>' + arrow(230, 590, 230, 700) + arrow(970, 590, 970, 700)
            + text(300, 395, 'Yes', 38, 'font-weight="700"') + text(900, 395, 'No', 38, 'font-weight="700"') + box(230, 760, d.yes, '#dcfce7') + box(970, 760, d.no, '#fee2e2'));
    },
    calendar(d) {
        const cell = (i) => [165 + (i % 7) * 145, 330 + Math.floor(i / 7) * 118];
        return svg(`<rect x="60" y="40" width="1080" height="820" rx="24" fill="#fff" stroke="#cbd5e1" stroke-width="5"/>` + text(600, 120, d.month, 68, 'font-weight="700"')
            + ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].map((n, i) => text(165 + i * 145, 225, n, 32, 'fill="#64748b"')).join('')
            + [...Array(d.days)].map((_, k) => { const [x, y] = cell(k + d.firstWeekday); return text(x, y, k + 1, 42) + (k + 1 === d.circled ? `<circle cx="${x}" cy="${y - 2}" r="48" fill="none" stroke="${HUES.red}" stroke-width="9"/>` : ''); }).join(''), '#f1f5f9');
    },
    clock(d) {
        const hand = (turn, len, w) => `<line x1="600" y1="450" x2="${600 + len * Math.sin(turn * 2 * Math.PI)}" y2="${450 - len * Math.cos(turn * 2 * Math.PI)}" stroke="${INK}" stroke-width="${w}" stroke-linecap="round"/>`;
        return svg(`<circle cx="600" cy="450" r="390" fill="#fff" stroke="${INK}" stroke-width="20"/>`
            + [...Array(60)].map((_, i) => { const a = i * Math.PI / 30, r = i % 5 ? 360 : 345; return `<line x1="${600 + r * Math.sin(a)}" y1="${450 - r * Math.cos(a)}" x2="${600 + 372 * Math.sin(a)}" y2="${450 - 372 * Math.cos(a)}" stroke="${INK}" stroke-width="${i % 5 ? 4 : 9}"/>`; }).join('')
            + [...Array(12)].map((_, i) => text(600 + 295 * Math.sin((i + 1) * Math.PI / 6), 452 - 295 * Math.cos((i + 1) * Math.PI / 6), i + 1, 62, 'font-weight="700"')).join('')
            + hand((d.hour + d.minute / 60) / 12, 180, 20) + hand(d.minute / 60, 270, 11) + `<circle cx="600" cy="450" r="17" fill="${INK}"/>`, '#e2e8f0');
    },
    venn(d) {
        const list = (x, items, top) => items.map((s, i) => text(x, top + i * 80, s, 40)).join('');
        return svg('<circle cx="430" cy="500" r="330" fill="#2563eb" fill-opacity=".22" stroke="#2563eb" stroke-width="6"/><circle cx="770" cy="500" r="330" fill="#f59e0b" fill-opacity=".25" stroke="#f59e0b" stroke-width="6"/>'
            + text(300, 90, d.left.name, 48, 'font-weight="700"') + text(900, 90, d.right.name, 48, 'font-weight="700"') + list(270, d.left.items, 420) + list(930, d.right.items, 420) + list(600, d.both, 460));
    },
    tree(d) {
        const node = (x, y, v) => `<circle cx="${x}" cy="${y}" r="72" fill="#2563eb"/>${text(x, y + 2, v, 56, 'fill="#fff" font-weight="700"')}`;
        const link = (a, b) => `<line x1="${a[0]}" y1="${a[1]}" x2="${b[0]}" y2="${b[1]}" stroke="#475569" stroke-width="6"/>`;
        const { root } = d, top = [600, 140], left = [330, 420], right = [870, 420];
        const kids = [[left, root.left, [170, 700]], [left, root.left, [490, 700]], [right, root.right, [710, 700]]];
        const values = [root.left.children[0], root.left.children[1], root.right.children[0]];
        return svg(link(top, left) + link(top, right) + kids.map(k => link(k[0], k[2])).join('') + node(...top, root.value) + node(...left, root.left.value) + node(...right, root.right.value) + kids.map((k, i) => node(...k[2], values[i])).join(''));
    },
    receipt(d) {
        const bars = [...Array(46)].map((_, i) => `<i style="width:${[4, 9, 5, 12][(i * 7) % 4]}px"></i>`).join('');
        return page('body{background:#94a3b8}main{background:#fff;width:640px;padding:44px 52px;font:36px "Courier New",monospace}h1{font-size:46px;margin:0;text-align:center}.d{text-align:center;margin:10px 0 22px}p{display:flex;justify-content:space-between;margin:0;padding:14px 0}.t{border-top:4px dashed #475569;font-weight:700;font-size:46px;margin-top:14px;padding-top:22px}.b{display:flex;gap:5px;height:120px;margin-top:26px;justify-content:center}i{background:#111}',
            `<main><h1>${esc(d.shop)}</h1><div class="d">${esc(d.date)}</div>${d.items.map(([n, p]) => `<p><span>${esc(n)}</span><span>$${p}</span></p>`).join('')}<p class="t"><span>Total</span><span>$${d.total}</span></p><div class="b">${bars}</div></main>`);
    },
    menu(d) {
        return page(`body{background:#292524;color:#fafaf9}main{width:940px}h1{text-align:center;font:700 68px Georgia,serif;margin:0 0 24px}p{display:flex;justify-content:space-between;align-items:center;margin:0;padding:28px 0;border-bottom:3px solid #57534e;font-size:42px}em{font-style:normal;font-size:28px;background:${HUES.gold};color:#1c1917;border-radius:99px;padding:8px 20px;margin-left:22px}`,
            `<main><h1>Menu</h1>${d.dishes.map(([n, p], i) => `<p><span>${esc(n)}${i === d.special ? `<em>★ ${esc(d.badge)}</em>` : ''}</span><b>$${p}</b></p>`).join('')}</main>`);
    },
    stars: (d) => svg([...Array(d.of)].map((_, i) => star(180 + i * 210, 460, 98, i < d.filled ? `fill="${HUES.gold}"` : `fill="none" stroke="${HUES.gray}" stroke-width="7"`)).join('')),
    progress: (d) => svg(text(600, 330, d.label, 56) + `<rect x="100" y="410" width="1000" height="96" rx="48" fill="#e2e8f0"/><rect x="100" y="410" width="${d.percent * 10}" height="96" rx="48" fill="${HUES.blue}"/>` + text(600, 460, `${d.percent}%`, 52, 'fill="#fff" font-weight="700"')),
    seats(d) {
        const cells = [];
        for (let r = 0; r < d.rows; r++) {
            for (let c = 0; c < d.columns; c++) {
                const x = 90 + c * 175, y = 170 + r * 142, marked = d.markAt[0] === r && d.markAt[1] === c;
                cells.push(`<rect x="${x}" y="${y}" width="145" height="108" rx="12" fill="${marked ? '#facc15' : '#e2e8f0'}" stroke="#64748b" stroke-width="4"/>`);
                if (marked) cells.push(d.mark.split(' ').map((w, i) => text(x + 72, y + 38 + i * 36, w, 32, 'font-weight="700"')).join(''));
                if (d.absent.some(a => a[0] === r && a[1] === c)) cells.push(`<path d="M${x + 42} ${y + 24}l60 60m0 -60l-60 60" stroke="${HUES.red}" stroke-width="13" stroke-linecap="round"/>`);
            }
        }
        return svg('<rect x="300" y="50" width="600" height="60" rx="8" fill="#334155"/>' + text(600, 82, 'Front', 34, 'fill="#fff"') + cells.join(''));
    },
    battery: (d) => svg(`<rect x="340" y="30" width="520" height="840" rx="60" fill="#0f172a"/><rect x="430" y="180" width="310" height="150" rx="22" fill="none" stroke="#e2e8f0" stroke-width="9"/><rect x="745" y="225" width="22" height="60" rx="6" fill="#e2e8f0"/><rect x="442" y="192" width="${286 * d.percent / 100}" height="126" rx="12" fill="${HUES.red}"/>`
        + text(600, 400, `${d.percent}%`, 76, 'fill="#fff" font-weight="700"') + '<rect x="385" y="510" width="430" height="230" rx="26" fill="#f8fafc"/>' + text(600, 590, d.title, 44, 'font-weight="700"') + text(600, 660, d.text, 36), '#cbd5e1'),
    star(d) {
        const at = d.nodes.map((_, i) => { const a = -Math.PI / 2 + i * 2 * Math.PI / d.nodes.length; return [600 + 400 * Math.cos(a), 450 + 330 * Math.sin(a)]; });
        const box = ([x, y], s, fill, ink) => `<rect x="${x - 125}" y="${y - 50}" width="250" height="100" rx="16" fill="${fill}" stroke="#475569" stroke-width="4"/>${text(x, y, s, 36, `fill="${ink}" font-weight="700"`)}`;
        return svg(at.map(([x, y]) => `<line x1="600" y1="450" x2="${x}" y2="${y}" stroke="#475569" stroke-width="6"/>`).join('') + box([600, 450], d.center, '#2563eb', '#fff') + at.map((p, i) => box(p, d.nodes[i], '#f1f5f9', INK)).join(''));
    },
    gantt(d) {
        const x = (m) => 330 + m * 160;
        return svg(d.months.map((m, i) => text(x(i + 0.5), 130, m, 40, 'font-weight="700"')).join('') + [...Array(d.months.length + 1)].map((_, i) => `<line x1="${x(i)}" y1="170" x2="${x(i)}" y2="800" stroke="#cbd5e1" stroke-width="3"/>`).join('')
            + d.phases.map((p, i) => `<text x="50" y="${260 + i * 150}" font-size="38" dominant-baseline="middle">${esc(p.name)}</text><rect x="${x(p.from)}" y="${220 + i * 150}" width="${(p.to - p.from) * 160}" height="80" rx="10" fill="${['#2563eb', '#16a34a', '#f59e0b', '#dc2626'][i]}"/>`).join(''));
    },
    weather(d) {
        const icon = {
            sun: (x) => `<circle cx="${x}" cy="440" r="36" fill="#f59e0b"/>` + [...Array(8)].map((_, i) => `<line x1="${x + 46 * Math.cos(i * Math.PI / 4)}" y1="${440 + 46 * Math.sin(i * Math.PI / 4)}" x2="${x + 62 * Math.cos(i * Math.PI / 4)}" y2="${440 + 62 * Math.sin(i * Math.PI / 4)}" stroke="#f59e0b" stroke-width="8" stroke-linecap="round"/>`).join(''),
            cloud: (x) => `<g fill="#94a3b8"><circle cx="${x - 26}" cy="452" r="28"/><circle cx="${x + 6}" cy="432" r="38"/><circle cx="${x + 36}" cy="456" r="24"/><rect x="${x - 28}" y="450" width="66" height="30"/></g>`,
            rain: (x) => icon.cloud(x) + [-24, 6, 36].map(o => `<line x1="${x + o}" y1="496" x2="${x + o - 12}" y2="528" stroke="#2563eb" stroke-width="8" stroke-linecap="round"/>`).join(''),
        };
        return svg(d.days.map(([day, t, w], i) => { const x = 105 + i * 165; return `<rect x="${x - 74}" y="230" width="148" height="430" rx="20" fill="#fff"/>${text(x, 300, day, 40, 'font-weight="700"')}${icon[w](x)}${text(x, 595, `${t}°C`, 42, 'font-weight="700"')}`; }).join(''), '#bae6fd');
    },
    kanban(d) {
        return page('body{background:#f1f5f9}main{width:1120px}header{text-align:right;font-size:36px;margin-bottom:26px}.g{display:grid;grid-template-columns:repeat(4,1fr);gap:20px}.c{background:#e2e8f0;border-radius:16px;padding:22px;height:600px;font-size:32px}h2{font-size:32px;margin:0 0 20px;display:flex;justify-content:space-between}i{display:block;height:88px;background:#fff;border:3px solid #cbd5e1;border-radius:10px;margin-bottom:16px}',
            `<main><header><b>${d.days} days left</b></header><div class="g">${d.columns.map(([n, k]) => `<div class="c"><h2><span>${esc(n)}</span><span>${k}</span></h2>${'<i></i>'.repeat(Math.min(k, 4))}${k > 4 ? `<span>+${k - 4} more</span>` : ''}</div>`).join('')}</div></main>`);
    },
    thermostat: (d) => svg(`<circle cx="600" cy="450" r="380" fill="#0f172a" stroke="#64748b" stroke-width="24"/>` + text(600, 230, d.mode, 56, 'fill="#e2e8f0"') + text(600, 415, `${d.set}°F`, 170, 'fill="#fff" font-weight="700"') + text(600, 555, `Now ${d.now}°F`, 54, 'fill="#cbd5e1"')
        + '<path d="M600 625c14 40 52 56 52 100a52 52 0 0 1-104 0c0-28 18-38 24-58 10 14 16 18 20 26 8-22 12-40 8-68z" fill="#f97316"/>', '#e2e8f0'),
    calculator(d) {
        const keys = ['7', '8', '9', '÷', '4', '5', '6', '×', '1', '2', '3', '−', '0', '.', '=', '+'];
        return svg('<rect x="330" y="20" width="540" height="860" rx="36" fill="#334155"/><rect x="370" y="60" width="460" height="150" rx="14" fill="#d9f99d"/>' + `<text x="805" y="142" font-size="104" text-anchor="end" dominant-baseline="middle" font-family="Courier New,monospace" font-weight="700">${d.shows}</text>`
            + keys.map((k, i) => { const x = 370 + (i % 4) * 118, y = 250 + Math.floor(i / 4) * 150; return `<rect x="${x}" y="${y}" width="104" height="128" rx="14" fill="${k === '=' ? '#f59e0b' : '#e2e8f0'}"/>${text(x + 52, y + 66, k, 58, 'font-weight="700"')}`; }).join(''), '#cbd5e1');
    },
    player(d) {
        const [m, s] = d.at.split(':').map(Number), [lm, ls] = d.length.split(':').map(Number);
        const done = 100 * (m * 60 + s) / (lm * 60 + ls);
        return page(`body{background:#111827;color:#f9fafb}main{width:900px;font-size:40px}p{margin:0;padding:24px 28px;border-radius:14px}.on{background:#16a34a;font-weight:700}.b{height:14px;background:#4b5563;border-radius:9px;margin:44px 0 16px}.b i{display:block;height:14px;border-radius:9px;background:#fff;width:${done}%}.t{display:flex;justify-content:space-between;align-items:center}`,
            `<main>${d.songs.map((n, i) => `<p class="${n === d.playing ? 'on' : ''}">${i + 1}&nbsp; ${esc(n)}</p>`).join('')}<div class="b"><i></i></div><div class="t"><span>${d.at}</span><span>Paused</span><span>${d.length}</span></div></main>`);
    },
};

async function main(only) {
    const { chromium } = require('playwright');
    const sharp = require('sharp');
    const browser = await chromium.launch(process.env.CHROME_CHANNEL ? { channel: process.env.CHROME_CHANNEL } : {});
    try {
        const tab = await browser.newPage({ viewport: { width: W, height: H } });
        for (const p of PICTURES.filter(x => x.draw && (!only.length || only.includes(x.file)))) {
            await tab.setContent(`<!doctype html><meta charset="utf-8">${DRAW[p.draw](p.data)}`);
            await sharp(await tab.screenshot()).png({ palette: true, compressionLevel: 9 }).toFile(path.join(OUT, p.file));
            console.log(p.file, p.draw, fs.statSync(path.join(OUT, p.file)).size);
        }
    } finally { await browser.close(); }
}

main(process.argv.slice(2)).catch(e => { console.error(e); process.exitCode = 1; });
