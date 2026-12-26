/**
 * The pictures of the Arena picture task (arena_vision), and what a taker has to name in each.
 *
 * Every question has a real picture in public/arena/assets. A question without one is not offered:
 * the scenes that still wait for a picture are in arena-text-scenes.js.
 *
 * `draw`: the picture is drawn from `data` by scripts/draw-arena-pictures.js, and the answers come from the
 *         same data, so they cannot disagree. After changing data, run that script again.
 * no `draw`: a photo-like picture. Its answers were written while looking at the picture.
 *
 * An answer is a text, or a list of ways to say the same thing ("gray" / "grey"). Ask only for what can be
 * seen: numbers, printed words, colors, counts. Not for words of the person who described it.
 */
'use strict';

const color = { red: 'red', green: 'green', blue: 'blue', gold: ['gold', 'golden', 'yellow', 'orange', 'amber'], gray: ['gray', 'grey'] };
const MONTHS = { Jan: ['Jan', 'January'], Mar: ['Mar', 'March'], Apr: ['Apr', 'April'], May: 'May' };
const money = (v) => [...new Set([v, v.replace(/\.00$/, '')])];

/** What has to be named, per kind of drawing. */
const ANSWERS = {
    bars: d => [d.title, ...d.bars.flatMap(([label, value]) => [label, String(value)]), d.color],
    line: d => [d.title, ...d.points.flatMap(([label, value]) => [label, [`${value}K`, `${value},000`, String(value)]])],
    pie: d => d.parts.flatMap(([label, value]) => [label, String(value)]),
    table: d => [...d.ask, ...(d.mark ? [color[d.mark.color]] : [])],
    cards: d => [...d.cards.flatMap(c => [c.label, c.value.replace(/^\$|%$/g, '')])],
    versus: d => [...d.sides.flatMap(s => [s.name, ...s.rows.map(r => r[1].replace(/%$/, ''))]), d.badge],
    pipeline: d => [...d.stages.map(s => s.name), 'skipped', d.alert],
    decision: d => [d.start, d.question, 'yes', 'no', d.yes, d.no],
    calendar: d => [d.month, String(d.circled), ['circle', 'circled', 'ring', 'ringed'], color.red],
    clock: d => [['clock', 'watch'], [`${d.hour}:${d.minute}`, 'quarter to eight']],
    venn: d => [d.left.name, d.right.name, ...d.left.items, ...d.right.items, ...d.both],
    tree: d => [String(d.root.value), ...[d.root.left, d.root.right].flatMap(n => [n.value, ...(n.children || [])]).map(String)],
    receipt: d => [d.shop, d.date, ...d.items.flatMap(([name, price]) => [name, money(price)]), money(d.total), ['barcode', 'bar code']],
    menu: d => [...d.dishes.flatMap(([name, price]) => [name, money(price)]), [d.badge, d.badge.replace('’', "'")]],
    stars: d => [['star', 'rating'], String(d.filled), [`${d.of} star`, `of ${d.of}`, `/${d.of}`, `/ ${d.of}`, `${d.of}-star`, 'one empty', '1 empty', '1 hollow', '1 outlined', '1 gray', '1 grey', '1 unfilled'], color.gold],
    progress: d => [String(d.percent), d.label, color.blue],
    seats: d => [String(d.rows), String(d.columns), String(d.absent.length), color.red, d.mark, 'yellow'],
    battery: d => [String(d.percent), color.red, d.title, d.text],
    star: d => [d.center, ...d.nodes],
    gantt: d => [...d.phases.map(p => p.name), ...d.phases.map(p => MONTHS[p.months])],
    weather: d => [...d.days.map(x => String(x[1])), ['sunny', 'sun'], ['rain', 'rainy'], ['cloud', 'cloudy']],
    kanban: d => [...d.columns.flatMap(([name, n]) => [name, String(n)]), String(d.days)],
    thermostat: d => [String(d.set), String(d.now), d.mode, ['flame', 'fire'], 'orange'],
    calculator: d => ['calculator', d.shows],
    player: d => [d.playing, ...d.songs.filter(s => s !== d.playing).slice(0, 3), d.at, d.length, ['pause', 'paused']],
};

const DRAWN = [
    { file: 'pic-11.png', draw: 'bars', data: { title: 'Orders by quarter', color: 'blue', bars: [['Q1', 34], ['Q2', 51], ['Q3', 78], ['Q4', 46]] } },
    { file: 'pic-12.png', draw: 'bars', data: { title: 'Monthly Sales', color: 'green', sideways: true, bars: [['January', 45], ['February', 38], ['March', 62]] } },
    { file: 'pic-13.png', draw: 'line', data: { title: 'Quarterly revenue', points: [['Q1', 10], ['Q2', 15], ['Q3', 8], ['Q4', 20]] } },
    { file: 'pic-14.png', draw: 'pie', data: { title: 'Revenue by region', parts: [['North America', 38], ['Europe', 27], ['Asia-Pacific', 22], ['Latin America', 8], ['Other', 5]] } },
    { file: 'pic-15.png', draw: 'table', data: { title: 'Sales by region', head: ['Region', 'Sales'], mark: { row: 2, color: 'green' },
        rows: [['Region A', '$142K'], ['Region B', '$98K'], ['Region C', '$227K'], ['Region D', '$65K'], ['Region E', '$183K']],
        ask: ['Region A', '142', '98', 'Region C', '227', '65', '183'] } },
    { file: 'pic-16.png', draw: 'table', data: { title: 'Top players', head: ['Rank', 'Player', 'Points'], stars: [0, 1],
        rows: [['1', 'Alice', '9,840'], ['2', 'Bob', '8,721'], ['3', 'Carol', '7,532'], ['4', 'Dave', '6,104'], ['5', 'Eve', '5,099']],
        ask: ['Alice', '9840', 'Bob', '8721', 'Carol', '7532', 'Dave', '6104', 'Eve', '5099', 'star'] } },
    { file: 'pic-17.png', draw: 'table', data: { title: 'Pods', dark: true, head: ['Name', 'Ready', 'Status', 'Age'], mark: { row: 2, color: 'red' },
        rows: [['nginx', '2/2', 'Running', '3d'], ['redis', '1/1', 'Running', '5d'], ['postgres', '0/1', 'CrashLoopBackOff', '2h'], ['prometheus', '1/1', 'Running', '1d'], ['grafana', '1/1', 'Running', '12h']],
        ask: ['nginx', 'redis', 'postgres', 'prometheus', 'grafana', 'Running', 'CrashLoopBackOff', '0/1'] } },
    { file: 'pic-18.png', draw: 'table', data: { title: 'Departures', dark: true, head: ['Flight', 'To', 'Gate', 'Status'],
        rows: [['QX 118', 'Denver', 'B7', 'On time'], ['QX 204', 'Atlanta', 'C2', 'Delayed'], ['QX 901', 'Miami', 'A5', 'Boarding'], ['QX 431', 'Frankfurt', '—', 'Cancelled'], ['QX 236', 'Dubai', 'D9', 'On time']],
        ask: ['Denver', 'B7', 'Atlanta', 'C2', 'Delayed', 'Miami', 'A5', 'Boarding', 'Frankfurt', ['Cancelled', 'Canceled'], 'Dubai', 'D9'] } },
    { file: 'pic-19.png', draw: 'table', data: { title: 'Grade report', head: ['Subject', 'Score'], foot: ['GPA', '3.41'],
        rows: [['Mathematics', '92'], ['English', '78'], ['Physics', '85'], ['History', '70']],
        ask: [['Mathematics', 'math'], '92', 'English', '78', 'Physics', '85', 'History', '70', 'GPA', '3.41'] } },
    { file: 'pic-20.png', draw: 'cards', data: { title: 'This month', cards: [{ label: 'Revenue', value: '$2.4M', change: '+12%' }, { label: 'Active users', value: '48K', change: '+7%' }, { label: 'Churn', value: '3.2%', change: '−0.5%' }, { label: 'NPS', value: '72', change: '+4' }] } },
    { file: 'pic-21.png', draw: 'versus', data: { badge: 'Winner', winner: 1, sides: [{ name: 'Variant A', rows: [['Visitors', '4,211'], ['Conversions', '312'], ['Rate', '7.4%']] }, { name: 'Variant B', rows: [['Visitors', '4,187'], ['Conversions', '471'], ['Rate', '11.2%']] }] } },
    { file: 'pic-22.png', draw: 'pipeline', data: { alert: 'Critical', stages: [{ name: 'Build', state: 'ok' }, { name: 'Unit tests', state: 'ok' }, { name: 'Security scan', state: 'bad' }, { name: 'Integration', state: 'skip' }, { name: 'Deploy', state: 'skip' }] } },
    { file: 'pic-23.png', draw: 'decision', data: { start: 'Read form', question: 'Is valid?', yes: 'Save', no: 'Show error' } },
    { file: 'pic-24.png', draw: 'calendar', data: { month: 'March', firstWeekday: 3, days: 31, circled: 15 } },
    { file: 'pic-25.png', draw: 'clock', data: { hour: 7, minute: 45 } },
    { file: 'pic-26.png', draw: 'venn', data: { left: { name: 'Fruits', items: ['apple', 'mango', 'kiwi'] }, right: { name: 'Round foods', items: ['donut', 'meatball', 'egg'] }, both: ['orange', 'grape'] } },
    { file: 'pic-27.png', draw: 'tree', data: { root: { value: 45, left: { value: 22, children: [10, 35] }, right: { value: 60, children: [55] } } } },
    { file: 'pic-28.png', draw: 'receipt', data: { shop: 'Corner Shop', date: '03/15', items: [['Coffee', '12.50'], ['Bread', '6.33'], ['Cheese', '29.00']], total: '47.83' } },
    { file: 'pic-29.png', draw: 'menu', data: { badge: 'Chef’s Special', special: 1, dishes: [['Caesar Salad', '12.95'], ['Grilled Salmon', '28.00'], ['Margherita Pizza', '15.50'], ['Beef Burger', '16.75'], ['Tiramisu', '8.00']] } },
    { file: 'pic-30.png', draw: 'stars', data: { filled: 4, of: 5 } },
    { file: 'pic-31.png', draw: 'progress', data: { percent: 73, label: 'Uploading' } },
    { file: 'pic-32.png', draw: 'seats', data: { rows: 5, columns: 6, absent: [[0, 1], [1, 4], [2, 0], [2, 5], [3, 2], [4, 3]], mark: 'Demo desk', markAt: [0, 3] } },
    { file: 'pic-33.png', draw: 'battery', data: { percent: 23, title: 'Low battery', text: 'Connect charger' } },
    { file: 'pic-34.png', draw: 'star', data: { center: 'SWITCH-01', nodes: ['PC-A', 'PC-B', 'PC-C', 'FILES', 'PRINTER', 'NAS'] } },
    { file: 'pic-35.png', draw: 'gantt', data: { months: ['Jan', 'Feb', 'Mar', 'Apr', 'May'], phases: [{ name: 'Planning', from: 0, to: 0.5, months: 'Jan' }, { name: 'Development', from: 0.5, to: 3, months: 'Mar' }, { name: 'Testing', from: 3, to: 3.7, months: 'Apr' }, { name: 'Launch', from: 4, to: 4.2, months: 'May' }] } },
    { file: 'pic-36.png', draw: 'weather', data: { days: [['Mon', 22, 'sun'], ['Tue', 19, 'cloud'], ['Wed', 15, 'rain'], ['Thu', 14, 'rain'], ['Fri', 18, 'cloud'], ['Sat', 24, 'sun'], ['Sun', 26, 'sun']] } },
    { file: 'pic-37.png', draw: 'kanban', data: { days: 6, columns: [['Backlog', 12], ['To do', 5], ['In progress', 3], ['Done', 28]] } },
    { file: 'pic-38.png', draw: 'thermostat', data: { set: 72, now: 68, mode: 'Heat' } },
    { file: 'pic-39.png', draw: 'calculator', data: { shows: '2048' } },
    { file: 'pic-40.png', draw: 'player', data: { songs: ['Morning Light', 'Paper Boats', 'Ocean Drive', 'Night Train', 'Blue Hour'], playing: 'Ocean Drive', at: '1:47', length: '3:42' } },
];

const PHOTOS = [
    { file: 'pic-01.png', answers: [['parking', 'car park'], ['car', 'vehicle'], '6', '2', '4', color.red, 'white'] },
    { file: 'pic-02.png', answers: [['beaker', 'glass', 'container', 'cup'], '3', color.blue, color.green, ['empty', 'nothing']] },
    { file: 'pic-03.png', answers: ['sign', 'speed limit', '65', 'white', 'black', ['sky', 'blue']] },
    { file: 'pic-04.png', answers: ['ring', '2', color.gold, color.blue, ['interlocked', 'interlocking', 'linked', 'intertwined', 'interlinked', 'entwined', 'overlapping', 'overlap', 'overlapped', 'joined', 'connected', 'crossed', 'crossing', 'partly over', 'on top of']] },
    { file: 'pic-05.png', answers: [['traffic light', 'traffic signal', 'stoplight', 'stop light'], color.red, ['lit', 'on', 'glowing', 'illuminated', 'lighted', 'shining', 'bright'], ['dark', 'black', 'night']] },
    { file: 'pic-06.png', answers: ['sign', 'stop', color.red, 'white', ['octagon', 'octagonal', 'eight-sided', '8-sided'], ['sky', 'blue']] },
    { file: 'pic-07.png', answers: ['sign', color.red, 'white', ['bar', 'stripe', 'rectangle', 'line', 'band', 'dash'], ['round', 'circle', 'circular', 'disc'], ['sky', 'blue']] },
    { file: 'pic-08.png', answers: ['umbrella', 'black', 'yellow', ['open', 'opened']] },
    { file: 'pic-09.png', answers: ['level 3', '47', 'spaces', 'arrow', 'left', color.blue, ['parking', 'garage', 'car park']] },
    { file: 'pic-10.png', answers: [['whiteboard', 'white board', 'dry-erase board', 'dry erase board'], ['mc²', 'mc2', 'mc^2', 'mc squared', 'mc^{2}'], color.blue, ['marker', 'pen']] },
];

const PICTURES = [...PHOTOS, ...DRAWN.map(p => ({ ...p, answers: ANSWERS[p.draw](p.data) }))];

module.exports = { PICTURES };
