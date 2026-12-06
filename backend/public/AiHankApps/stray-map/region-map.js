/* Photo thumbnails at the centre of each region. Regions whose thumbnails would overlap at the
   current zoom share one thumbnail; tapping it zooms in until they separate. */
(() => {
    'use strict';
    const TILES = 'https://tile.openstreetmap.org/{z}/{x}/{y}.png';
    const ATTRIBUTION = '© <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener noreferrer">OpenStreetMap</a> contributors';
    const MERGE_DISTANCE = 48;   // CSS pixels between two thumbnail centres; closer than this and they share one

    function create({ root, photoUrl, fallbackText, countText, zoomText, describe, onOpen, onBlankClick, onViewChange, onTiles, initialView, homeCountry }) {
        const L = window.L, Regions = window.StrayMapRegions;
        if (!(root instanceof HTMLElement) || !L || !Regions) return null;
        const map = L.map(root, { scrollWheelZoom: false, worldCopyJump: true, minZoom: 2, maxZoom: 11 }).setView([23.7, 121], 7);
        const tiles = L.tileLayer(TILES, { maxZoom: 19, referrerPolicy: 'strict-origin-when-cross-origin', attribution: ATTRIBUTION }).addTo(map);
        let tileErrors = 0, tilesFailed = false;
        tiles.on('loading', () => { tileErrors = 0; });
        tiles.on('tileerror', () => { tileErrors++; if (!tilesFailed) { tilesFailed = true; onTiles(false); } });
        tiles.on('load', () => { if (!tileErrors && tilesFailed) { tilesFailed = false; onTiles(true); } });

        let cards = [], groups = new Map(), unknown = 0, markers = new Map(), placed = false, openKeys = [];
        let auto = !initialView;   // true while the page, not the visitor, has chosen what the map shows

        function regroup() {
            groups = new Map(); unknown = 0;
            for (const card of cards) {
                const key = Regions.key(card), centre = key ? Regions.centre(key) : null;
                if (!centre) { unknown++; continue; }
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
        function separable(members) {
            const zoom = map.getMaxZoom(), first = map.project(members[0].centre, zoom);
            return members.some(member => map.project(member.centre, zoom).distanceTo(first) >= MERGE_DISTANCE);
        }
        function activate(cluster, keys, button) {
            if (cluster.members.length > 1 && map.getZoom() < map.getMaxZoom() && separable(cluster.members)) {
                map.flyToBounds(L.latLngBounds(cluster.members.map(member => member.centre)).pad(0.35), { maxZoom: Math.min(map.getMaxZoom(), map.getZoom() + 3), duration: 0.5 });
                return;
            }
            onOpen(keys, button);
        }
        function build(cluster, keys, lead) {
            const icon = L.divIcon({ className: 'pin-icon', html: '', iconSize: [58, 58], iconAnchor: [29, 29] });
            const marker = L.marker(cluster.centre, { icon, keyboard: false, riseOnHover: true }).addTo(map);
            const button = document.createElement('button'); button.type = 'button'; button.className = 'pin';
            const frame = document.createElement('span'); frame.className = 'pin-photo';
            const count = document.createElement('span'); count.className = 'pin-count';
            const useFallback = () => { frame.replaceChildren(document.createTextNode(fallbackText(lead))); };
            const url = photoUrl(lead);
            if (url) {
                const img = document.createElement('img'); img.alt = ''; img.decoding = 'async'; img.referrerPolicy = 'no-referrer';
                img.addEventListener('error', useFallback, { once: true }); img.src = url; frame.append(img);
            } else useFallback();
            button.append(frame, count);
            L.DomEvent.disableClickPropagation(button);
            button.addEventListener('click', () => activate(cluster, keys, button));
            marker.getElement().append(button);
            return { marker, button, count };
        }
        function draw() {
            const next = new Map();
            for (const cluster of clusters()) {
                const keys = cluster.members.map(member => member.key), lead = cluster.members[0].cards[0];
                const signature = `${keys.join('|')}#${cluster.count}#${lead.id}`;
                const entry = markers.get(signature) || build(cluster, keys, lead);
                entry.keys = keys; entry.total = cluster.count;
                entry.count.textContent = countText(cluster.count);
                entry.button.setAttribute('aria-label', describe({ keys, count: cluster.count }));
                entry.button.setAttribute('aria-expanded', String(keys.some(key => openKeys.includes(key))));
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

        return {
            setItems(list) {
                cards = list; regroup();
                if (!placed) {
                    if (initialView) { map.setView([initialView.lat, initialView.lng], initialView.zoom, { animate: false }); placed = true; }
                    else placed = home();
                }
                draw();
            },
            setOpen(keys) { openKeys = keys; for (const entry of markers.values()) entry.button.setAttribute('aria-expanded', String(entry.keys.some(key => keys.includes(key)))); },
            focus(key) { const centre = Regions.centre(key); if (centre) { auto = false; map.flyTo(centre, Math.max(map.getZoom(), 9), { duration: 0.5 }); } },
            relabel() { labelZoom(); for (const entry of markers.values()) { entry.count.textContent = countText(entry.total); entry.button.setAttribute('aria-label', describe({ keys: entry.keys, count: entry.total })); } },
            invalidate() { map.invalidateSize(); draw(); },
            unknownCount: () => unknown,
            getView,
        };
    }
    window.StrayRegionMap = Object.freeze({ create });
})();
