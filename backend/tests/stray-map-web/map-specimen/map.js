(() => {
    'use strict';
    const map = document.querySelector('#map'), markers = document.querySelector('#markers');
    const grid = document.querySelector('#grid'), status = document.querySelector('#map-status');
    const empty = document.querySelector('#empty'), detail = document.querySelector('#detail');
    const zoomIn = document.querySelector('#zoom-in'), zoomOut = document.querySelector('#zoom-out');
    const reset = document.querySelector('#reset');
    let records = [], zoom = 1, centerLat = 0, centerLon = 0, gesture = null;
    const normalizeLon = n => ((n + 180) % 360 + 360) % 360 - 180;
    function eligible(x) {
        return x && /^fixture-[a-z0-9]+$/.test(x.id) && typeof x.title === 'string' && x.title.length <= 100 &&
            x.visibility === 'PUBLIC' && x.sourceVerified === true && x.allowExactPosition === true &&
            x.sensitive === false && x.photoApproved === true && typeof x.lat === 'number' && Number.isFinite(x.lat) &&
            x.lat >= -90 && x.lat <= 90 && typeof x.lon === 'number' && Number.isFinite(x.lon) && x.lon >= -180 && x.lon <= 180 &&
            /^\/fixture-media\/[ab]\.svg$/.test(x.media) && Number.isFinite(Date.parse(x.expiresAt)) && Date.parse(x.expiresAt) > Date.now();
    }
    function point(lat, lon) {
        const r = map.getBoundingClientRect();
        return { x:r.width/2 + normalizeLon(lon-centerLon)/360*r.width*zoom,
            y:r.height/2 - (lat-centerLat)/180*r.height*zoom };
    }
    function line(axis, pos, label) {
        const el=document.createElement('div'); el.className=`gridline ${axis}`;
        el.style[axis==='v'?'left':'top']=`${pos}px`;
        const text=document.createElement('span');text.textContent=label;el.append(text);grid.append(el);
    }
    function drawGrid() {
        grid.replaceChildren(); const r=map.getBoundingClientRect(), step=zoom>=4?15:zoom>=2?30:45;
        for(let lon=-180;lon<180;lon+=step){const x=point(0,lon).x;if(x>=0&&x<=r.width)line('v',x,`${lon}°`);}
        for(let lat=-90;lat<=90;lat+=step){const y=point(lat,0).y;if(y>=0&&y<=r.height)line('h',y,`${lat}°`);}
    }
    function showDetails(item) {
        detail.replaceChildren();const title=document.createElement('h3');title.textContent=item.title;
        const desc=document.createElement('p');desc.textContent='這是合成測試資料與自製縮圖。';detail.append(title,desc);detail.hidden=false;
    }
    function setView(lat,lon,newZoom) { centerLat=Math.max(-90,Math.min(90,lat));centerLon=normalizeLon(lon);zoom=Math.max(1,Math.min(8,newZoom));draw(); }
    function draw() {
        drawGrid();markers.replaceChildren();const valid=records.filter(eligible);const rect=map.getBoundingClientRect();
        const groups=[];
        for(const item of valid){const xy=point(item.lat,item.lon);if(xy.x<0||xy.x>rect.width||xy.y<0||xy.y>rect.height)continue;
            const group=groups.find(g=>Math.hypot(g.xy.x-xy.x,g.xy.y-xy.y)<56);
            if(group)group.items.push(item);else groups.push({xy,items:[item]});
        }
        for(const group of groups){
            const first=group.items[0], button=document.createElement('button');button.type='button';button.className='marker';
            button.dataset.count=String(group.items.length);button.style.left=`${group.xy.x}px`;button.style.top=`${group.xy.y}px`;
            button.setAttribute('aria-label',group.items.length>1?`${group.items.length} 筆合成動物，放大群組`:`查看${first.title}`);
            const img=document.createElement('img');img.src=first.media;img.alt='';img.addEventListener('error',()=>button.remove(),{once:true});button.append(img);
            if(group.items.length>1){const count=document.createElement('span');count.className='count';count.textContent=group.items.length;button.append(count);}
            button.addEventListener('click',()=>{
                if(group.items.length===1){showDetails(first);return;}
                if(zoom<8){const avgLat=group.items.reduce((v,x)=>v+x.lat,0)/group.items.length;
                    const avgLon=group.items.reduce((v,x)=>v+normalizeLon(x.lon-centerLon),0)/group.items.length+centerLon;
                    detail.hidden=true;setView(avgLat,avgLon,zoom*2);return;}
                detail.replaceChildren();const title=document.createElement('h3');title.textContent='合成群組';detail.append(title);
                for(const item of group.items){const choice=document.createElement('button');choice.type='button';choice.textContent=item.title;choice.addEventListener('click',()=>showDetails(item));detail.append(choice);}
                detail.hidden=false;
            });markers.append(button);
        }
        status.textContent=`${valid.length} 筆合成資料 · 縮放 ${zoom} 倍`;
        empty.hidden=valid.length!==0;zoomIn.disabled=zoom>=8;zoomOut.disabled=zoom<=1;
    }
    // This hook is intentionally private to the synthetic test specimen.
    window.syntheticMap={replace(input){records=Array.isArray(input)?input.slice():[];detail.hidden=true;draw();}};
    zoomIn.addEventListener('click',()=>setView(centerLat,centerLon,zoom*2));
    zoomOut.addEventListener('click',()=>setView(centerLat,centerLon,zoom/2));
    reset.addEventListener('click',()=>setView(0,0,1));
    map.addEventListener('pointerdown',e=>{if(e.target.closest('button'))return;gesture={x:e.clientX,y:e.clientY,lat:centerLat,lon:centerLon};map.setPointerCapture(e.pointerId);});
    map.addEventListener('pointermove',e=>{if(!gesture)return;const r=map.getBoundingClientRect();setView(gesture.lat+(e.clientY-gesture.y)/r.height/zoom*180,gesture.lon-(e.clientX-gesture.x)/r.width/zoom*360,zoom);});
    map.addEventListener('pointerup',()=>{gesture=null;});map.addEventListener('pointercancel',()=>{gesture=null;});
    map.addEventListener('keydown',e=>{if(e.target!==map)return;const moves={ArrowLeft:[0,-20],ArrowRight:[0,20],ArrowUp:[10,0],ArrowDown:[-10,0]};if(!moves[e.key])return;e.preventDefault();setView(centerLat+moves[e.key][0]/zoom,centerLon+moves[e.key][1]/zoom,zoom);});
    // A visible synthetic item must disappear when its supplied expiry passes.
    setInterval(()=>{if(records.some(x=>Number.isFinite(Date.parse(x.expiresAt))&&Date.parse(x.expiresAt)<=Date.now())){
        records=records.filter(x=>!Number.isFinite(Date.parse(x.expiresAt))||Date.parse(x.expiresAt)>Date.now());detail.hidden=true;draw();
    }},5000);
    window.addEventListener('resize',draw);window.syntheticMap.replace(window.syntheticRecords);
})();
