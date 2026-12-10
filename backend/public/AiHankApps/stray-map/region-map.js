/* Photo thumbnails at the centre of each region. Regions whose thumbnails would overlap at the
   current zoom share one thumbnail; tapping it zooms in until they separate. The map itself zooms in to
   street level for the animals Stray Map users marked at exact spots (marks.js); a region thumbnail stands
   for a whole region, so past REGION_MAX_ZOOM the thumbnails step aside. */
(() => {
    'use strict';
    const TILES = 'https://tile.openstreetmap.org/{z}/{x}/{y}.png';
    const ATTRIBUTION = '© <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener noreferrer">OpenStreetMap</a> contributors';
    const MERGE_DISTANCE = 48;   // CSS pixels between two thumbnail centres; closer than this and they share one
    const REGION_MAX_ZOOM = 11, STREET_MAX_ZOOM = 18;
    const created = [], waiting = new Set();

    function create({ root, photoUrl, loadPhoto, fallbackText, countText, zoomText, describe, onOpen, onBlankClick, onViewChange, onTiles, initialView, homeCountry, reduceMotion = () => false }) {
        const L = window.L, Regions = window.StrayMapRegions;
        if (!(root instanceof HTMLElement) || !L || !Regions) return null;
        const still = reduceMotion();
        const map = L.map(root, { scrollWheelZoom: false, worldCopyJump: true, minZoom: 2, maxZoom: STREET_MAX_ZOOM, zoomAnimation: !still, fadeAnimation: !still, markerZoomAnimation: !still }).setView([23.7, 121], 7);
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
        // Region thumbnails work in the zoom range where they are shown, whatever the map's own limit is.
        function separable(members) {
            const zoom = REGION_MAX_ZOOM, first = map.project(members[0].centre, zoom);
            return members.some(member => map.project(member.centre, zoom).distanceTo(first) >= MERGE_DISTANCE);
        }
        // What a tap does: open the photos, or first zoom in because the thumbnail still stands for several regions.
        function opens(cluster) { return !(cluster.members.length > 1 && map.getZoom() < REGION_MAX_ZOOM && separable(cluster.members)); }
        function activate(entry) {
            if (opens(entry.cluster)) { onOpen(entry.keys, entry.button); return; }
            // Whole zoom levels only: a second tap while the map is still flying reads a zoom between two levels.
            const bounds = L.latLngBounds(entry.cluster.members.map(member => member.centre)).pad(0.35), current = Math.round(map.getZoom());
            // Always at least one step closer, so every tap visibly does something, however narrow the map is.
            const zoom = Math.min(REGION_MAX_ZOOM, Math.max(current + 1, Math.min(current + 3, map.getBoundsZoom(bounds))));
            map.flyTo(bounds.getCenter(), zoom, { animate: !reduceMotion(), duration: 0.5 });
        }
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
            entry.button.setAttribute('aria-label', describe({ keys: entry.keys, count: entry.total, opens: opens(entry.cluster) }));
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
        // Start on the visitor's own country when it has animals, otherwise on the country with the most.
        function home() {
            const totals = new Map();
            for (const group of groups.values()) { const country = Regions.split(group.key).country; totals.set(country, (totals.get(country) || 0) + group.cards.length); }
            if (!totals.size) return false;
            const country = totals.has(homeCountry) ? homeCountry : [...totals].sort((a, b) => b[1] - a[1])[0][0];
            const centres = [...groups.values()].filter(group => Regions.split(group.key).country === country).map(group => group.centre);
            if (centres.length === 1) map.setView(centres[0], 8, { animate: false });
            else map.fitBounds(L.latLngBounds(centres).pad(0.18), { maxZoom: 9, animate: false });
            return true;
        }
        function labelZoom() {
            const [zoomIn, zoomOut] = zoomText();
            for (const [selector, text] of [['.leaflet-control-zoom-in', zoomIn], ['.leaflet-control-zoom-out', zoomOut]]) {
                const control = root.querySelector(selector);
                if (control) { control.title = text; control.setAttribute('aria-label', text); }
            }
        }
        // Only a view the visitor chose is worth remembering; an automatic one is worked out again from the cards.
        function getView() { if (auto) return null; const centre = map.getCenter(); return { lat: centre.lat, lng: centre.lng, zoom: map.getZoom() }; }

        labelZoom();
        map.on('zoomend', draw);
        map.on('moveend', () => { if (placed && !auto) onViewChange(getView()); });
        for (const type of ['pointerdown', 'touchstart', 'wheel', 'keydown']) root.addEventListener(type, () => { auto = false; }, { capture: true, passive: true });
        // Phone browsers resize the page without a window resize event (toolbars, the first moments after launch).
        // Without this the map keeps the size it first saw: tiles stop short and the starting view is wrong.
        if ('ResizeObserver' in window) {
            new ResizeObserver(() => {
                if (!root.clientWidth || !root.clientHeight) return;   // hidden while the list is showing
                map.invalidateSize({ animate: false });
                if (auto && placed) home();
                draw();
            }).observe(root);
        }
        map.on('click', onBlankClick);

        const api = Object.freeze({
            setItems(list) {
                cards = list; regroup();
                if (!placed) {
                    if (initialView) { map.setView([initialView.lat, initialView.lng], initialView.zoom, { animate: false }); placed = true; }
                    else placed = home();
                }
                draw();
            },
            setOpen(keys) { openKeys = keys; for (const entry of markers.values()) entry.button.setAttribute('aria-expanded', String(entry.keys.some(key => keys.includes(key)))); },
            focus(key) { const centre = Regions.centre(key); if (centre) { auto = false; map.flyTo(centre, Math.min(REGION_MAX_ZOOM, Math.max(map.getZoom(), 9)), { animate: !reduceMotion(), duration: 0.5 }); } },
            // Shows one exact spot at street level, as the App does for a record's last sighting.
            showSpot(latitude, longitude) { auto = false; map.flyTo([latitude, longitude], 17, { animate: !reduceMotion(), duration: 0.6 }); },
            // Hands keyboard focus back to the thumbnail a closed sheet belonged to.
            focusPin(keys) { const entry = [...markers.values()].find(item => item.keys.some(key => keys.includes(key))); if (entry) entry.button.focus({ preventScroll: true }); },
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
