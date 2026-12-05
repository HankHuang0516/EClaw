/* Public-facility projection only; no native App identity or inferred animal coordinates. */
(() => {
    'use strict';
    const API = '/api/aihankapps/stray-map/facility-map';
    const MEDIA = 'https://api-production-8bc1.up.railway.app';
    const PHOTO = '/external-intake/v1/facility-map/photo/';
    const ID = /^photo_[a-f0-9]{32}$/;
    const BBOX = '?west=-123&south=47&east=-122&north=48&limit=100';
    const FACILITY_ID = 'KING_COUNTY_PET_ADOPTION_CENTER';
    const SEMANTICS = 'CURRENT_PUBLIC_FACILITY_NOT_SIGHTING_OR_FOUND_LOCATION';
    const OSM = 'https://tile.openstreetmap.org/{z}/{x}/{y}.png';
    const MAX_AGE = 15 * 60 * 1000;
    const kinds = {DOG:'dog', CAT:'cat'};
    const fallback = {dog:'狗',cat:'貓',mapNoMap:'地圖目前無法載入。',mapAnimals:'收容所動物',mapCloseList:'收合動物清單',mapPrev:'上一頁',mapNext:'下一頁',mapPanel:'照片詳情',mapClosePhoto:'收合照片詳情',mapViewAnimal:'查看 {name}',mapZoomIn:'放大地圖',mapZoomOut:'縮小地圖',mapTileFail:'底圖目前無法顯示。',mapPhotoFail:'照片資料目前無法確認，正在重新讀取…',mapExpiry:'資料已到期，正在重新讀取…',mapOffline:'目前沒有網路連線，連上網路後會自動讀取。',mapUnavailable:'收容所資料目前無法確認，正在重新讀取…',mapDataCount:'已顯示 {count} 隻（已查核資料的一部分）· 收容所約略位置，非拾獲地點',mapDetailTitle:'{kind} · 收容所動物',mapDetailSubtitle:'收容所約略位置，非拾獲地點 · 公開編號：{id}',mapCluster:'收容所 {count} 隻動物，展開照片',mapNoAnimals:'目前沒有可顯示的收容所動物。',mapLoading:'正在重新讀取…'};
    function tr(key, args={}) {if(window.StrayMapLanguage)return window.StrayMapLanguage.t(key,args);return fallback[key].replace(/\{(\w+)\}/g,(_,n)=>String(args[n]));}

    function validate(data, now) {
        if (!data || data.coverage !== 'CHECKED_SUBSET' || !Array.isArray(data.reports) || data.reports.length > 100 || data.nextCursor !== null) throw Error('invalid');
        if (!data.reports.length) { if (data.facility !== null) throw Error('invalid'); return []; }
        const f = data.facility, loc = f && f.location;
        if (!f || f.id !== FACILITY_ID || f.semantics !== SEMANTICS || !loc || loc.precision !== 'APPROXIMATE_FACILITY' || loc.latitude !== 47.4084 || loc.longitude !== -122.2548) throw Error('invalid');
        const seen = new Set();
        return data.reports.map(r => {
            const check = Date.parse(r.latestFacilityCheckAt), expiry = Date.parse(r.facilityValidUntil), visible = Date.parse(r.visibleUntil);
            if (!r || !ID.test(r.id) || seen.has(r.id) || !kinds[r.animalKind] || r.photo?.url !== PHOTO + r.id ||
                !Number.isFinite(check) || !Number.isFinite(expiry) || !Number.isFinite(visible) || check > now ||
                expiry <= now || expiry > visible || expiry > check + MAX_AGE) throw Error('invalid');
            seen.add(r.id);
            return {id:r.id, kind:r.animalKind, expires:expiry, photoUrl:MEDIA + PHOTO + r.id};
        });
    }
    function create({root, status, tileUrl = OSM, initialState = null, onStateChange = () => {}}) {
        if (!(root instanceof HTMLElement) || !(status instanceof HTMLElement)) throw TypeError('root and status required');
        if (!window.L || !window.StrayMapMarkerMotion) { status.textContent = tr('mapNoMap'); return {setLanguage(){status.textContent=tr('mapNoMap');},destroy(){}}; }
        // Configuration may change between deployments, but only HTTPS tile templates are accepted.
        if (typeof tileUrl !== 'string' || !/^https:\/\/[^\s?#]+\/[^\s?#]*\{z\}[^\s?#]*\{x\}[^\s?#]*\{y\}[^\s?#]*$/.test(tileUrl)) throw TypeError('invalid tile template');
        const map = L.map(root, {scrollWheelZoom:false}).setView([47.4084,-122.2548],12);
        const tiles = L.tileLayer(tileUrl, {maxZoom:19, keepBuffer:0, referrerPolicy:'strict-origin-when-cross-origin',
            attribution:'© <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors'}).addTo(map);
        let tileFailed = false, tileErrors = 0, dataStatus = ['mapLoading',{}], active = true, stopped = false, request = null, timer = null, expiryTimer = null, groupMarker = null, epoch = 0;
        const motion = window.StrayMapMarkerMotion.create(root,{panel:tr('mapPanel'),close:tr('mapClosePhoto'),view:name=>tr('mapViewAnimal',{name})});
        const group = document.createElement('section'); group.className='facility-group'; group.hidden=true;group.id=`facility-group-${crypto.randomUUID()}`;
        group.setAttribute('aria-label',tr('mapAnimals'));
        const header = document.createElement('div'); header.className='facility-group-header';
        const title = document.createElement('strong'); title.textContent=tr('mapAnimals');
        const close = document.createElement('button');close.type='button';close.className='facility-group-close';close.textContent='×';close.setAttribute('aria-label',tr('mapCloseList'));
        const grid = document.createElement('div');grid.className='facility-grid';
        const paging=document.createElement('div');paging.className='facility-paging';
        const prev=document.createElement('button'),next=document.createElement('button'),pageLabel=document.createElement('span');
        prev.type=next.type='button';prev.textContent=tr('mapPrev');next.textContent=tr('mapNext');paging.append(prev,pageLabel,next);
        header.append(title,close);group.append(header,grid,paging);root.append(group);
        L.DomEvent.disableClickPropagation(group);L.DomEvent.disableScrollPropagation(group);
        // Closing a photo must not bubble into Leaflet's map click and close the group too.
        L.DomEvent.disableClickPropagation(root.querySelector('.sm-motion-panel'));
        let trigger = null, currentReports=[], page=0, pageVersion=0, restoring=false, returnFocus=false;
        function cleanState(s) {return {groupOpen:s?.groupOpen===true,page:Number.isInteger(s?.page)&&s.page>=0&&s.page<25?s.page:0,selectedId:ID.test(s?.selectedId||'')?s.selectedId:null};}
        let desired=cleanState(initialState);
        function snapshot(){const selected=grid.querySelector('.sm-motion-marker[aria-expanded="true"]');return {groupOpen:!group.hidden,page,selectedId:selected?.dataset.receiptId||null};}
        function notify(options){if(restoring||!currentReports.length)return;desired=snapshot();if(typeof onStateChange==='function')onStateChange({...desired},options);}
        function closeGroup(restore = false, report = true) {group.hidden=true;if(trigger)trigger.setAttribute('aria-expanded','false');motion.collapse();if(restore && trigger?.isConnected)trigger.focus();if(report)notify();}
        function clear() {
            closeGroup(false,false); motion.clear(); grid.replaceChildren(); if(groupMarker){map.removeLayer(groupMarker);groupMarker=null;}
            trigger=null;currentReports=[];page=0;pageVersion++;clearTimeout(expiryTimer);expiryTimer=null;
        }
        function labelText() {const prefix=tr(...dataStatus);return tileFailed ? `${prefix} ${tr('mapTileFail')}` : prefix; }
        function setStatus(key,args={}) {dataStatus=[key,args];status.textContent=labelText();}
        tiles.on('loading',()=>{tileErrors=0;});
        tiles.on('tileerror',()=>{tileErrors++;tileFailed=true;status.textContent=labelText();});
        tiles.on('load',()=>{if(!tileErrors&&tileFailed){tileFailed=false;status.textContent=labelText();}});
        const detailImage=root.querySelector('.sm-motion-full');
        detailImage.addEventListener('error',()=>{if(detailImage.hasAttribute('src')){clear();setStatus('mapPhotoFail');}});
        function renderPage() {
            motion.clear();grid.replaceChildren();const token=epoch, version=++pageVersion, pages=Math.ceil(currentReports.length/4);
            for(const r of currentReports.slice(page*4,page*4+4)){
                const name=tr(kinds[r.kind]);const item=motion.register({title:tr('mapDetailTitle',{kind:name}),subtitle:tr('mapDetailSubtitle',{id:r.id}),photoUrl:r.photoUrl});
                item.dataset.receiptId=r.id;item.addEventListener('click',notify);
                item.setAttribute('aria-label',tr('mapViewAnimal',{name:`${name} · ${r.id}`}));
                const img=item.querySelector('img');img.referrerPolicy='no-referrer';img.addEventListener('error',()=>{if(token===epoch&&version===pageVersion){clear();setStatus('mapPhotoFail');}},{once:true});
                const wrapper=document.createElement('div');wrapper.className='facility-item';wrapper.append(item);
                const caption=document.createElement('span');caption.textContent=name;wrapper.append(caption);grid.append(wrapper);
            }
            pageLabel.textContent=`${page+1} / ${pages}`;prev.disabled=page===0;next.disabled=page>=pages-1;paging.hidden=pages<=1;
        }
        prev.addEventListener('click',()=>{if(page>0){page--;renderPage();notify({replace:true});}});
        next.addEventListener('click',()=>{if((page+1)*4<currentReports.length){page++;renderPage();notify({replace:true});}});
        function restore(state) {
            desired=cleanState(state);if(!currentReports.length)return;
            restoring=true;
            try {
                closeGroup(false,false);if(!desired.groupOpen)return;
                const selectedIndex=currentReports.findIndex(r=>r.id===desired.selectedId);
                page=selectedIndex>=0?Math.floor(selectedIndex/4):Math.min(desired.page,Math.ceil(currentReports.length/4)-1);
                renderPage();group.hidden=false;trigger.setAttribute('aria-expanded','true');
                if(selectedIndex>=0){const item=[...grid.querySelectorAll('.sm-motion-marker')].find(el=>el.dataset.receiptId===desired.selectedId);item?.click();}
                desired=snapshot();
            } finally {restoring=false;}
        }
        function render(reports) {
            if(!reports.length){desired=cleanState(null);setStatus('mapNoAnimals');return;}
            currentReports=reports; const token=epoch;
            const icon=L.divIcon({className:'facility-cluster-icon',html:'',iconSize:[62,62],iconAnchor:[31,31]});
            groupMarker=L.marker([47.4084,-122.2548],{icon,keyboard:false}).addTo(map);
            const container=groupMarker.getElement();
            trigger=document.createElement('button');trigger.type='button';trigger.className='facility-cluster';trigger.setAttribute('aria-expanded','false');
            trigger.setAttribute('aria-controls',group.id);
            trigger.setAttribute('aria-label',tr('mapCluster',{count:reports.length}));
            const thumbnail=document.createElement('img');thumbnail.src=reports[0].photoUrl;thumbnail.alt='';thumbnail.referrerPolicy='no-referrer';
            const count=document.createElement('span');count.className='facility-count';count.textContent=String(reports.length);trigger.append(thumbnail,count);container.append(trigger);
            trigger.addEventListener('click',event=>{event.stopPropagation();if(!group.hidden){closeGroup();return;}renderPage();group.hidden=false;trigger.setAttribute('aria-expanded','true');notify();});
            // Failed or invalid media must not leave an old image visible.
            const mediaError=()=>{if(token===epoch){clear();setStatus('mapPhotoFail');}};
            thumbnail.addEventListener('error',mediaError,{once:true});
            expiryTimer=setTimeout(()=>{clear();setStatus('mapExpiry');void refresh();},Math.max(0,Math.min(...reports.map(x=>x.expires))-Date.now()));
            setStatus('mapDataCount',{count:reports.length});
            restore(desired);
            if(returnFocus&&document.activeElement===document.body){(grid.querySelector('.sm-motion-marker[aria-expanded="true"]')||trigger)?.focus();}
            returnFocus=false;
        }
        async function refresh() {
            if(stopped||!active)return;
            if(currentReports.length){desired=snapshot();returnFocus=root.contains(document.activeElement);}
            const own=++epoch;request?.abort();request=new AbortController();const ownRequest=request;const deadline=setTimeout(()=>ownRequest.abort(),8000);clearTimeout(timer);clear();
            setStatus(navigator.onLine ? 'mapLoading' : 'mapOffline');
            try {
                const response=await fetch(API+BBOX,{signal:request.signal,credentials:'omit',cache:'no-store',redirect:'error'});
                if(!response.ok)throw Error('unavailable');
                const raw=await response.text();if(raw.length>131072)throw Error('invalid');
                const json=JSON.parse(raw);if(own!==epoch||stopped)return;
                const reports=validate(json,Date.now());render(reports);
            } catch(e) {if(own!==epoch||stopped||!active)return;clear();setStatus(navigator.onLine?'mapUnavailable':'mapOffline');}
            finally {clearTimeout(deadline);}
            if(own===epoch&&!stopped)timer=setTimeout(refresh,15000);
        }
        function online(){void refresh();} function visibility(){if(document.hidden){if(currentReports.length)desired=snapshot();++epoch;request?.abort();clearTimeout(timer);clear();}else void refresh();}
        function key(e){
            if(e.key!=='Escape'||group.hidden||e.defaultPrevented||document.querySelector('dialog[open],[aria-modal="true"]'))return;
            e.preventDefault();e.stopPropagation();
            if(grid.querySelector('.sm-motion-marker[aria-expanded="true"]')){motion.collapse(true);notify();}else closeGroup(true);
        }
        close.addEventListener('click',()=>closeGroup(true));document.addEventListener('keydown',key,true);
        root.querySelector('.sm-motion-close').addEventListener('click',notify);
        map.on('click',()=>closeGroup());window.addEventListener('online',online);
        document.addEventListener('visibilitychange',visibility);
        void refresh();
        function setLanguage(){
            const saved=currentReports.length?snapshot():desired;
            group.setAttribute('aria-label',tr('mapAnimals'));title.textContent=tr('mapAnimals');close.setAttribute('aria-label',tr('mapCloseList'));prev.textContent=tr('mapPrev');next.textContent=tr('mapNext');
            root.querySelector('.sm-motion-panel').setAttribute('aria-label',tr('mapPanel'));root.querySelector('.sm-motion-close').setAttribute('aria-label',tr('mapClosePhoto'));
            for(const [selector,key] of [['.leaflet-control-zoom-in','mapZoomIn'],['.leaflet-control-zoom-out','mapZoomOut']]){const el=root.querySelector(selector);if(el){el.title=tr(key);el.setAttribute('aria-label',tr(key));}}
            if(trigger)trigger.setAttribute('aria-label',tr('mapCluster',{count:currentReports.length}));status.textContent=labelText();if(currentReports.length)restore(saved);
        }
        function setActive(value){value=Boolean(value);if(active===value)return;active=value;if(!active){if(currentReports.length)desired=snapshot();++epoch;request?.abort();clearTimeout(timer);clear();}else{map.invalidateSize();void refresh();}}
        setLanguage();
        return {refresh,setLanguage,setActive,getState(){return currentReports.length?snapshot():{...desired};},restoreState:restore,invalidateSize(){map.invalidateSize();},destroy(){stopped=true;++epoch;request?.abort();clearTimeout(timer);clear();motion.destroy();group.remove();document.removeEventListener('keydown',key,true);window.removeEventListener('online',online);document.removeEventListener('visibilitychange',visibility);map.remove();}};
    }
    window.StrayFacilityMap=Object.freeze({create});
})();
