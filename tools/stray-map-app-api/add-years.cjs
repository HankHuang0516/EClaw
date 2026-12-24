'use strict';
// Adds the years that were looked up for notices that say "12月21日" and no year to backend/aihankapps-stray-map-years.json.
//   node tools/stray-map-app-api/add-years.cjs <file with {"<record id>": 2026, "<record id>": null, ...}>
// The file may be a page of notes: every "<id>": <year> in it is taken. null, for a year nobody could find, is left out.
// A year that differs from the one already kept is an error: somebody has to look again.
const fs = require('node:fs');
const path = require('node:path');

const KEPT = path.join(__dirname, '../../backend/aihankapps-stray-map-years.json');
const FOUND = /"([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})"\s*:\s*(\d+|null)/g;

function merged(kept, text, thisYear = new Date().getUTCFullYear()) {
    const years = { ...kept };
    let added = 0, unknown = 0;
    for (const [, id, value] of text.matchAll(FOUND)) {
        if (value === 'null') { unknown += 1; continue; }
        const year = Number(value);
        if (year < 1990 || year > thisYear) throw new Error(`${id}: ${year} is no year an animal was lost in`);
        if (years[id] !== undefined && years[id] !== year) throw new Error(`${id}: ${years[id]} is kept, ${year} was found`);
        if (years[id] === undefined) added += 1;
        years[id] = year;
    }
    return { years: Object.fromEntries(Object.entries(years).sort(([a], [b]) => (a < b ? -1 : 1))), added, unknown };
}
module.exports = { merged };
if (require.main === module) {
    const { years, added, unknown } = merged(JSON.parse(fs.readFileSync(KEPT, 'utf8')), fs.readFileSync(process.argv[2], 'utf8'));
    fs.writeFileSync(KEPT, `${JSON.stringify(years, null, 2)}\n`);
    console.log(`added ${added}, not found ${unknown}, kept in all ${Object.keys(years).length}`);
}
