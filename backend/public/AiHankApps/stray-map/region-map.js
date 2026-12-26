/* Photo thumbnails at the centre of each region. Regions whose thumbnails would overlap at the
   current zoom share one thumbnail. One tap on any thumbnail opens its photos in place; it never zooms. The map
   itself zooms in to street level for the animals Stray Map users marked at exact spots (marks.js); a region
   thumbnail stands for a whole region, so past REGION_MAX_ZOOM the thumbnails step aside. */
(() => {
    'use strict';
    const TILES = 'https://tile.openstreetmap.org/{z}/{x}/{y}.png';
    const ATTRIBUTION = '© <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener noreferrer">OpenStreetMap</a> contributors';
    const MERGE_DISTANCE = 48;   // CSS pixels between two thumbnail centres; closer than this and they share one
    const REGION_MAX_ZOOM = 11, STREET_MAX_ZOOM = 18;
    const created = [], waiting = new Set();

    function create({ root, photoUrl, loadPhoto, fallbackText, countText, zoomText, describe, onOpen, onBlankClick, onViewChange, onTiles, onMove = () => {}, initialView, homeCountry, reduceMotion = () => false, topRoom = () => 0 }) {
        const L = window.L, Regions = window.StrayMapRegions;
        if (!(root instanceof HTMLElement) || !L || !Regions) return null;
        const still = reduceMotion();
        const map = L.map(root, { scrollWheelZoom: false, worldCopyJump: true, minZoom: 2, maxZoom: STREET_MAX_ZOOM, zoomAnimation: !still, fadeAnimation: !still, markerZoomAnimation: !still });
        const tiles = L.tileLayer(TILES, { maxZoom: 19, referrerPolicy: 'strict-origin-when-cross-origin', attribution: ATTRIBUTION }).addTo(map);
        // Say the background is missing only when a whole screen of it failed; one lost tile is not worth a notice.
        let tileLoads = 0, tileErrors = 0, tilesFailed = false;
        tiles.on('loading', () => { tileLoads = 0; tileErrors = 0; });
        tiles.on('tileload', () => { tileLoads++; });
        tiles.on('tileerror', () => { tileErrors++; });
        tiles.on('load', () => { const failed = tileErrors > 0 && tileLoads === 0; if (failed !== tilesFailed) { tilesFailed = failed; onTiles(!failed); } });

        let cards = [], groups = new Map(), unplaced = 0, markers = new Map(), placed = false, openKeys = [];
        let auto = !initialView;   // true while the page, not the visitor, has chosen what the map shows

        function regroup() {
            groups = new Map(); unplaced = 0;
            for (const card of cards) {
                const key = Regions.key(card), centre = key ? Regions.centre(key) : null;
                if (!centre) { unplaced++; continue; }
                let group = groups.get(key);
                if (!group) groups.set(key, group = { key, centre, cards: [] });
                group.cards.push(card);
            }
        }
        // Largest region first, so a shared thumbnail sits on the region most of its animals are in.
        function clusters() {
            const zoom = map.getZoom();
            const points = [...groups.values()].map(group => ({ group, point: map.project(group.centre, zoom) }))
                .sort((a, b) => b.group.cards.length - a.group.cards.length || a.group.key.localeCompare(b.group.key));
            const out = [];
            for (const item of points) {
                const hit = out.find(cluster => cluster.point.distanceTo(item.point) < MERGE_DISTANCE);
                if (hit) { hit.members.push(item.group); hit.count += item.group.cards.length; }
                else out.push({ point: item.point, centre: item.group.centre, members: [item.group], count: item.group.cards.length });
            }
            return out;
        }
        // One tap opens every photo the thumbnail stands for, however many regions that is. Zooming in step by step
        // until the regions separate took three or four taps on the same thumbnail from a zoomed-out map.
        function activate(entry) { onOpen(entry.keys, entry.button); }
        function build(cluster, lead) {
            const icon = L.divIcon({ className: 'pin-icon', html: '', iconSize: [58, 58], iconAnchor: [29, 29] });
            const marker = L.marker(cluster.centre, { icon, keyboard: false }).addTo(map);
            const button = document.createElement('button'); button.type = 'button'; button.className = 'pin';
            const frame = document.createElement('span'); frame.className = 'pin-photo';
            const count = document.createElement('span'); count.className = 'pin-count';
            const entry = { marker, button, count, keys: [], cluster, total: 0 };
            const useFallback = () => { frame.replaceChildren(document.createTextNode(fallbackText(lead))); };
            const url = photoUrl(lead);
            button.append(frame, count);
            L.DomEvent.disableClickPropagation(button);
            button.addEventListener('click', () => activate(entry));
            marker.getElement().append(button);
            // Ask for the photo only once the thumbnail is on the page: the page's loader skips anything that is not.
            if (url) { const img = document.createElement('img'); img.alt = ''; frame.append(img); loadPhoto(img, url, useFallback); }
            else useFallback();
            return entry;
        }
        function label(entry) {
            entry.count.textContent = countText(entry.total);
            entry.button.setAttribute('aria-label', describe({ keys: entry.keys, count: entry.total }));
            entry.button.setAttribute('aria-expanded', String(entry.keys.some(key => openKeys.includes(key))));
        }
        // A thumbnail is kept for as long as it stands for the same regions and shows the same photo; a changed count
        // only rewrites its number, so the photo is not asked for again.
        function draw() {
            // Closer than region level a thumbnail would sit on one street as if its animals were found there. The
            // thumbnails are only hidden, not rebuilt, so zooming back out does not ask for their photos again.
            const shown = map.getZoom() <= REGION_MAX_ZOOM;
            root.classList.toggle('regions-stepped-aside', !shown);
            if (!shown) return;
            const next = new Map();
            for (const cluster of clusters()) {
                const keys = cluster.members.map(member => member.key), lead = cluster.members[0].cards[0];
                const signature = `${keys.join('|')}#${lead.id}`;
                const entry = markers.get(signature) || build(cluster, lead);
                entry.keys = keys; entry.cluster = cluster; entry.total = cluster.count;
                label(entry);
                next.set(signature, entry);
            }
            for (const [signature, entry] of markers) if (!next.has(signature)) map.removeLayer(entry.marker);
            markers = next;
        }
        const countryOf = group => Regions.split(group.key).country;
        // The closest zoom that still shows every place animals are marked in, from Hawaii to New Zealand. A phone is too
        // narrow for whole zoom steps, so there the world is drawn a little smaller, with room for the thumbnails at its
        // edges; that is also as far out as the map goes.
        let worldZoom = 2;
        function measure() {
            const [[, west], [, east]] = Regions.bounds('001');
            worldZoom = Math.max(0, Math.min(2, Math.floor(Math.log2((root.clientWidth - 64) * 360 / (256 * (east - west))) * 100) / 100));
            if (root.clientWidth && map.options.minZoom !== worldZoom) map.setMinZoom(worldZoom);
        }
        // Leaflet rounds zooms to whole steps; the world on a phone lies between two of them, and is to be come back to.
        function go(centre, zoom, options) {
            const snap = map.options.zoomSnap;
            map.options.zoomSnap = 0; map.flyTo(centre, zoom, options); map.options.zoomSnap = snap;
        }
        // While the list is on screen the map is only put in place: nobody would see it fly, and the list goes by where it is.
        const seenMoving = moving => moving && root.clientWidth > 0 && !reduceMotion();
        function lookAtWorld(moving) {
            go([24, L.latLngBounds(Regions.bounds('001')).getCenter().lng], worldZoom, seenMoving(moving) ? { duration: 0.9 } : { animate: false });
            return true;
        }
        // On a wide screen the page opens with the lower part of the map below the window, so a country in the middle of the
        // map has its south cut off. There it goes into the part a visitor sees first, as large as that allows (not in
        // whole zoom steps) and by its own middle, not that of its outlying islands. Null on a phone: nothing changes there.
        const WIDE = 700, EDGE = 24, LEAST = 240;
        const belowWindow = () => Math.max(0, root.getBoundingClientRect().bottom + window.scrollY - window.innerHeight);
        let fittedBelow = null;   // how much of the map was below the window when the page last chose the view
        function openPart(room) {
            fittedBelow = null;
            if (root.clientWidth < WIDE) return null;
            const box = root.getBoundingClientRect(), below = fittedBelow = belowWindow(), top = room + 6;
            return { top, bottom: box.height - top - below - EDGE >= LEAST ? below + EDGE : EDGE };
        }
        function goInto(country, area, { top, bottom }, move) {
            const snap = map.options.zoomSnap, bounds = L.latLngBounds(area);
            map.options.zoomSnap = 0; const zoom = Math.min(REGION_MAX_ZOOM, map.getBoundsZoom(bounds, false, L.point(EDGE * 2, top + bottom))); map.options.zoomSnap = snap;
            const middle = map.project(bounds.getCenter(), zoom), own = Regions.centre(`${country}/`);
            const north = map.project(bounds.getNorthWest(), zoom), south = map.project(bounds.getSouthEast(), zoom), spare = (root.clientWidth - (south.x - north.x)) / 2 - EDGE;
            const x = own ? Math.max(middle.x - spare, Math.min(middle.x + spare, map.project(own, zoom).x)) : middle.x;
            go(map.unproject(L.point(x, (north.y + south.y) / 2 + (bottom - top) / 2), zoom), zoom, move);
        }
        // Shows a country: its animals, or the whole of it when it has none yet. False when the page knows neither.
        function look(country, moving) {
            if (country === '001') return lookAtWorld(moving);
            const centres = [...groups.values()].filter(group => countryOf(group) === country).map(group => group.centre);
            const move = seenMoving(moving) ? { duration: 0.8 } : { animate: false };
            if (centres.length === 1) { map.flyTo(centres[0], 8, move); return true; }
            if (centres.length) { map.flyToBounds(L.latLngBounds(centres).pad(0.18), { maxZoom: 9, ...move }); return true; }
            const area = Regions.bounds(country);
            if (!area) return false;
            // The page's note lies over the top of the map: the country goes below it, unless that leaves next to nothing.
            const room = topRoom(), part = Regions.isArea(country) ? null : openPart(room);   // a continent keeps its whole steps
            if (part) { goInto(country, area, part, move); return true; }
            map.flyToBounds(area, { maxZoom: REGION_MAX_ZOOM, paddingTopLeft: [0, root.clientHeight > room * 2 ? room : 0], ...move });
            return true;
        }
        // Start on the visitor's own country, also when nobody has put an animal there yet: a map that opens on another
        // continent looks broken. The other countries are one press away (the page's note). A country the page has no
        // outline of starts on its continent, or on the world. True once there are animals to go by.
        function home(moving = false) {
            if (!look(homeCountry, moving)) look('001', moving);
            return groups.size > 0;
        }
        const broad = Regions.isArea(homeCountry);   // a continent or the world, where a closer look is still "at home"
        function labelZoom() {
            const [zoomIn, zoomOut] = zoomText();
            for (const [selector, text] of [['.leaflet-control-zoom-in', zoomIn], ['.leaflet-control-zoom-out', zoomOut]]) {
                const control = root.querySelector(selector);
                if (control) { control.title = text; control.setAttribute('aria-label', text); }
            }
        }
        // Only a view the visitor chose is worth remembering; an automatic one is worked out again from the cards.
        function getView() { if (auto) return null; const centre = map.getCenter(); return { lat: centre.lat, lng: centre.lng, zoom: map.getZoom() }; }

        measure();
        if (initialView) go([initialView.lat, initialView.lng], initialView.zoom, { animate: false }); else home();
        labelZoom();
        // Between whole steps the tiles are scaled, and thin white lines would show where they meet: there they overlap a little.
        const scaled = () => root.classList.toggle('between-steps', map.getZoom() % 1 !== 0);
        scaled(); map.on('zoomend', scaled);
        // Whatever is drawn over the map from its positions hides while a zoom is in flight and follows every move.
        map.on('zoomstart', () => onMove(true));
        map.on('move', () => onMove(false));
        map.on('zoomend', () => { draw(); onMove(false); });
        map.on('moveend', () => { if (placed && !auto) onViewChange(getView()); });
        for (const type of ['pointerdown', 'touchstart', 'wheel', 'keydown']) root.addEventListener(type, () => { auto = false; }, { capture: true, passive: true });
        // Phone browsers resize the page without a window resize event (toolbars, the first moments after launch).
        // Without this the map keeps the size it first saw: tiles stop short and the starting view is wrong.
        if ('ResizeObserver' in window) {
            new ResizeObserver(() => {
                if (!root.clientWidth || !root.clientHeight) return;   // hidden while the list is showing
                map.invalidateSize({ animate: false }); measure();
                if (auto) home();
                draw();
            }).observe(root);
            // The kinds to choose from arrive with the first answer and push the map down, without changing its size.
            new ResizeObserver(() => { if (auto && fittedBelow !== null && root.clientWidth && Math.abs(belowWindow() - fittedBelow) > 8) home(); }).observe(document.body);
        }
        map.on('click', onBlankClick);

        const api = Object.freeze({
            setItems(list) {
                cards = list; regroup();
                if (!placed) {
                    // A visitor who moved the map before the cards came keeps what they moved it to.
                    if (auto) placed = home(); else placed = true;
                }
                draw();
            },
            setOpen(keys) { openKeys = keys; for (const entry of markers.values()) entry.button.setAttribute('aria-expanded', String(entry.keys.some(key => keys.includes(key)))); },
            focus(key) { const centre = Regions.centre(key); if (centre) { auto = false; map.flyTo(centre, Math.min(REGION_MAX_ZOOM, Math.max(map.getZoom(), 9)), { animate: !reduceMotion(), duration: 0.5 }); } },
            // The whole world, with every animal on it.
            visitWorld() { auto = false; placed = true; lookAtWorld(true); },
            worldInView: () => map.getZoom() <= worldZoom + 0.02,
            // Back to the visitor's own country, or to the part of it they had moved the map to.
            goHome(at = null) {
                if (!at) { auto = true; placed = home(true); return; }
                auto = false; go([at.lat, at.lng], at.zoom, seenMoving(true) ? { duration: 0.8 } : { animate: false });
            },
            // The note's height changed: fit the country below it again, unless the visitor has moved the map.
            refit() { if (auto) home(); },
            // Whether the visitor's own country is on screen, and whether any thumbnail's region is.
            homeInView() { const area = Regions.bounds(homeCountry); return Boolean(area) && map.getBounds().intersects(area); },
            // A little slack: a country that just fits may miss the edge of the map by a pixel or two.
            wholeHomeInView() {
                const area = Regions.bounds(homeCountry);
                if (!area) return false;
                // A continent may not fit a phone at any zoom: as much of it as the map starts with counts as all of it.
                return map.getBounds().pad(0.03).contains(area) || (broad && map.getBounds().intersects(area) && map.getZoom() <= map.getBoundsZoom(area));
            },
            regionInView() { const view = map.getBounds(); return [...groups.values()].some(group => view.contains(group.centre)); },
            // The photo cards that have a place but no thumbnail on screen: out of view, or stepped aside for street level.
            cardsOffScreen() {
                const view = map.getBounds(), aside = map.getZoom() > REGION_MAX_ZOOM;
                return [...groups.values()].filter(group => aside || !view.contains(group.centre)).flatMap(group => group.cards);
            },
            // Shows one exact spot at street level, as the App does for a record's last sighting.
            showSpot(latitude, longitude) { auto = false; map.flyTo([latitude, longitude], 17, { animate: !reduceMotion(), duration: 0.6 }); },
            // Hands keyboard focus back to the thumbnail a closed sheet belonged to.
            focusPin(keys) { const entry = [...markers.values()].find(item => item.keys.some(key => keys.includes(key))); if (entry) entry.button.focus({ preventScroll: true }); },
            // Slides the map (never zooms it), so a thumbnail under the open photos comes out beside them.
            panBy(offset) { map.panBy(offset, { animate: !reduceMotion(), duration: 0.35 }); },
            // Where on the screen the thumbnail standing for these regions is now, for photos to fly back into; none
            // while the thumbnails have stepped aside for street level.
            pinRect(keys) {
                const entry = [...markers.values()].find(item => item.keys.some(key => keys.includes(key))), box = entry?.button.getBoundingClientRect();
                return box && box.width ? box : null;
            },
            // A region's centre in screen coordinates, for the line from a photo to where it is.
            regionPoint(key) {
                const centre = Regions.centre(key);
                if (!centre) return null;
                const point = map.latLngToContainerPoint(centre), box = root.getBoundingClientRect();
                return { x: box.left + point.x, y: box.top + point.y };
            },
            relabel() { labelZoom(); for (const entry of markers.values()) label(entry); },
            invalidate() { map.invalidateSize({ animate: false }); draw(); },
            unplacedCount: () => unplaced,
            regionsShown: () => map.getZoom() <= REGION_MAX_ZOOM,
            getView,
            leaflet: map,
        });
        created.push(api);
        for (const listener of waiting) listener(api);
        return api;
    }
    // Other layers (the animals users marked) attach themselves to the map whenever the page creates it.
    function onCreate(listener) { waiting.add(listener); for (const api of created) listener(api); }
    window.StrayRegionMap = Object.freeze({ create, onCreate, REGION_MAX_ZOOM });
})();
