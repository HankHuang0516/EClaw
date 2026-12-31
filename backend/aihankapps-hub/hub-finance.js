/* global window, document, fetch */
'use strict';
(function () {
    const M=window.HubFinanceModel;
    const esc=v=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
    const label=m=>m.slice(0,4)+'年'+Number(m.slice(5))+'月';
    const stamp=v=>v?new Intl.DateTimeFormat('zh-TW',{timeZone:'Asia/Taipei',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hour12:false}).format(new Date(v)):'—';
    const dText=v=>v===null?'比上月 —':v===0n?'與上月相同':'比上月'+(v>0n?'多 ':'少 ')+M.format(v>0n?v:-v);
    const color=v=>v===null?'muted':v<0n?'fin-loss':v>0n?'fin-profit':'';
    const route=(month,app)=>'#finance/'+month+(app?'/'+app:'');
    const monthGap=month=>M.shiftMonth(month,-1);
    const opened=new Set(); // expand state only; never store financial values in browser storage
    function mount(el,{month,app,restore}={}) {
        const currentMonth=M.monthOf();month=M.clampMonth(month,currentMonth);
        const stateText=s=>M.stateLabel(s,month,currentMonth);
        let alive=true, controller=new window.AbortController(), data=null, detailIndex=0, details=new Map(), chartHistory=null, chartObserver=null;
        const root=document.createElement('section');root.className='fin-root';
        el.replaceChildren(root);
        const button=(caption,entries,extra='',cls='fin-amount',title='金額明細')=>{
            const key='fin-detail-'+(++detailIndex);
            details.set(key,{title:title+'・'+label(month),entries,extra});
            return '<button type="button" id="'+key+'" class="'+cls+'" data-fin-detail="'+key+'">'+esc(caption)+'</button>';
        };
        const amountButton=(v,entries,extra='',signed=false,title='金額明細',prefix='')=>button((v===null?'':prefix)+M.format(v,signed),entries,extra,'fin-amount '+color(signed?v:null),title);
        function frame(title,body) {
            return '<div class="fin-heading"><div><h1>'+esc(title)+'</h1><p class="muted">單位 NT$ · 台北時間'+(data?.fake===true?' · 假資料':'')+'</p></div>'+
                '<nav class="fin-month" aria-label="月份">'+(M.monthOk(M.shiftMonth(month,-1))?'<a class="btn" href="'+route(M.shiftMonth(month,-1),app)+'" aria-label="上個月">‹</a>':'<button class="btn" disabled aria-label="上個月">‹</button>')+'<strong>'+esc(label(month))+'</strong>'+ (M.canNextMonth(month,currentMonth)?'<a class="btn" href="'+route(M.shiftMonth(month,1),app)+'" aria-label="下個月">›</a>':'<button type="button" class="btn" disabled aria-label="下個月">›</button>')+'</nav></div>'+body;
        }
        function entryHtml(entries,summary) {
            if(!entries.length)return '<p class="muted">還沒有資料</p>';
            return '<ul class="fin-details">'+entries.map(e=>{
                const s=summary.sources.find(v=>v.id===e.source), state=summary.status.get(e.source);
                let value;
                if(state==='unread'||state==='no-report') value=stateText(state);
                else if(e.amountTwd===null) value=esc(e.currency)+' '+esc(e.amount)+'（匯率未取得）';
                else value='NT$ '+M.format(M.cents(e.amountTwd));
                const fx=state==='unread'||state==='no-report'?'':e.currency!=='TWD'
                    ? '<p>原幣 '+esc(e.currency)+' '+esc(e.amount)+'；'+(e.fx?'匯率 '+esc(e.fx.rate)+'・'+esc(e.fx.date)+'・'+esc(e.fx.source):'匯率還沒有資料')+'</p>'
                    : '<p>原幣 TWD '+esc(e.amount)+'</p>';
                return '<li><div><b>'+esc(M.CATEGORIES[e.kind]?.[e.category]||'其他')+'</b><strong>'+esc(value)+'</strong></div><p>'+esc(s?.name||'來源未知')+' · '+esc(stamp(e.readAt))+' · '+esc(stateText(e.status==='estimate'&&state==='ok'?'partial':state))+'</p>'+fx
                    +'<p>'+esc(e.basis)+'・'+esc(e.periodStart)+' 至 '+esc(e.periodEnd)+'</p></li>';
            }).join('')+'</ul>';
        }
        function showDetail(key) {
            const v=details.get(key);if(!v||!data)return;
            const existing=root.querySelector('dialog');if(existing)existing.remove();
            const dialog=document.createElement('dialog');dialog.className='fin-dialog';
            dialog.innerHTML='<div class="fin-dialog-head"><h2>'+esc(v.title)+'</h2><button type="button" class="btn" data-fin-close>關閉</button></div>'
              +(v.extra?'<p class="muted">'+esc(v.extra)+'</p>':'')+entryHtml(v.entries,M.summary(data,month));
            root.append(dialog);
            dialog.addEventListener('click',ev=>{if(ev.target===dialog||ev.target.closest('[data-fin-close]'))dialog.close();});
            dialog.addEventListener('close',()=>dialog.remove(),{once:true});
            dialog.showModal();
        }
        function chartSvg(hist,width) {
            const W=Math.max(240,Math.round(width)), H=W<480?180:226;
            const {min,max,ticks}=M.chartAxis(hist.flatMap(s=>[s.totalIncome,s.totalExpense]));
            const tickLabel=v=>{const a=v<0n?-v:v;const sign=v<0n?'−':'';if(a>=10000000000n&&a%10000000000n===0n)return sign+String(a/10000000000n)+'億';if(a>=100000000n&&a%1000000n===0n)return sign+String(a/1000000n)+'萬';return M.format(v);};
            const left=Math.max(39,Math.max(...ticks.map(v=>tickLabel(v).length))*7+9), right=14, top=14, bottom=H-30;
            const x=i=>left+i*(W-left-right)/11, y=v=>bottom-Number((v-min)*BigInt(bottom-top)*1000n/(max-min))/1000;
            let svg='<svg class="fin-trend-svg" viewBox="0 0 '+W+' '+H+'" role="group" aria-label="近12個月收入與支出折線">';
            for(const v of ticks)svg+='<line x1="'+left+'" x2="'+(W-right)+'" y1="'+y(v)+'" y2="'+y(v)+'"/><text x="'+(left-5)+'" y="'+(y(v)+4)+'" text-anchor="end">'+esc(tickLabel(v))+'</text>';
            for(const series of ['totalIncome','totalExpense']){
                let prev=null;
                hist.forEach((s,i)=>{
                    const value=s[series], cls=series==='totalIncome'?'fin-income':'fin-expense';
                    if(value===null){prev=null;return;}
                    if(prev)svg+='<path class="'+cls+(s.estimated||prev.estimated?' fin-dashed':'')+'" d="M'+x(prev.i)+' '+y(prev.v)+' L'+x(i)+' '+y(value)+'"/>';
                    svg+='<circle class="'+cls+(M.hasMissing(s)?' fin-hollow':'')+'" cx="'+x(i)+'" cy="'+y(value)+'" r="'+(M.hasMissing(s)?3.5:2.5)+'"/>';prev={i,v:value,estimated:s.estimated};
                });
            }
            const cell=(W-left-right)/11;
            hist.forEach((s,i)=>{
                const mid=x(i);
                svg+='<text class="fin-axis-month'+(s.month===month?' fin-axis-selected':'')+'" x="'+mid+'" y="'+(H-8)+'" text-anchor="middle">'+Number(s.month.slice(5))+'</text>';
            });
            // Native HTML buttons cover the whole monthly column (axis and both points).
            // SVG links alone are easy to miss and cannot activate the plotted dots.
            const hits=hist.map((s,i)=>{
                const mid=x(i), from=i===0?Math.max(0,mid-cell/2):mid-cell/2;
                const to=i===11?W:mid+cell/2;
                const name=label(s.month)+(M.hasMissing(s)?'，還有資料沒取得':'');
                return '<button type="button" class="fin-chart-hit" data-fin-month="'+s.month+'" aria-label="'+esc(name)+'" title="'+esc(name)+'"'+(s.month===month?' aria-current="date"':'')+' style="left:'+100*from/W+'%;width:'+100*(to-from)/W+'%"></button>';
            }).join('');
            return svg+'</svg><div class="fin-chart-hits" role="group" aria-label="選月份看明細">'+hits+'</div>';
        }
        function chart(hist) {
            chartHistory=hist;
            return '<section class="card fin-chart"><h2>近 12 個月收支走勢</h2><p class="muted">單位 NT$ · 虛線表示含預估或還沒過完；缺資料見各月明細</p><div class="fin-legend"><span class="fin-income-label">● 收入</span><span class="fin-expense-label">■ 支出</span></div><div class="fin-chart-plot"></div>'+
              '<div class="fin-chart-months" aria-label="選月份看明細">'+hist.map(s=>'<a class="btn'+(s.month===month?' fin-selected':'')+'" href="'+route(s.month)+'" aria-label="'+label(s.month)+'">'+Number(s.month.slice(5))+'月</a>').join('')+'</div><p class="muted">沒有資料的月份不連線。點月份看明細<br><span class="fin-hollow-legend">○</span> 空心點：這個月還有資料沒取得</p></section>';
        }
        function connectChart() {
            chartObserver?.disconnect();chartObserver=null;
            const plot=root.querySelector('.fin-chart-plot');if(!plot||!chartHistory)return;
            let last=0;
            const redraw=()=>{const w=Math.floor(plot.getBoundingClientRect().width);if(w>0&&w!==last){last=w;plot.innerHTML=chartSvg(chartHistory,w);}};
            redraw();
            if(window.ResizeObserver){chartObserver=new window.ResizeObserver(redraw);chartObserver.observe(plot);}
        }
        function categoryRows(rows,prefix='') {
            return rows.map(r=>'<div class="fin-source-row"><span>'+esc(r.name)+'</span>'+amountButton(r.total,r.entries,'',false,prefix+r.name)+'</div>').join('');
        }
        function show() {
            detailIndex=0;details.clear();chartHistory=null;
            const s=M.summary(data,month), p=M.summary(data,monthGap(month));
            const comparable=M.comparable(s,p);
            const comparison=(a,b)=>{const v=comparable?M.diff(a,b):null;return (v!==null&&(s.incomplete||p.incomplete||s.noReport.length||p.noReport.length)?'已知部分：':'')+dText(v);};
            const inc=s.available.filter(e=>e.kind==='income'), exp=s.available.filter(e=>e.kind==='expense');
            const costTop=s.categories.expense.filter(r=>r.total!==null&&r.total>0n).sort((a,b)=>a.total>b.total?-1:a.total<b.total?1:0).slice(0,3);
            const statusList=()=>'<details class="card fin-completeness"><summary>來源與更新時間</summary><ul class="fin-details">'+s.sources.map(src=>'<li><div><b>'+esc(src.name)+'</b><strong>'+esc(stateText(s.status.get(src.id)))+'</strong></div><p>'+esc(stamp(src.lastReadAt))+' · '+esc(s.coverage.get(src.id)?.reason||src.error||'')+'</p></li>').join('')+'</ul></details>';
            if (!s.hasData) {
                const older=(data.entries||[]).length||(data.coverage||[]).length;
                root.innerHTML=frame('收支總覽','<section class="card fin-empty"><h2>還沒有資料</h2><p class="muted">這個月尚未收到收支資料，不會顯示為 0。</p></section>'+(older?chart(Array.from({length:12},(_,i)=>M.summary(data,M.shiftMonth(month,i-11)))):'')+statusList());
                connectChart();restore?.();return;
            }
            if(app&&Object.hasOwn(M.APPS,app)) {
                const a=s.apps.find(a=>a.id===app), prev=p.apps.find(a=>a.id===app);
                const inc=a.entries.filter(e=>e.kind==='income'),exp=a.entries.filter(e=>e.kind==='expense');
                root.innerHTML=frame(a.name,'<a class="fin-back" href="'+route(month)+'" data-fin-return>‹ 返回收支總覽</a><section class="card fin-hero fin-app-hero"><span>本月結餘'+(a.state==='ok'?'':'（暫計）')+'</span><strong class="fin-big '+color(a.net)+'">'+amountButton(a.net,a.entries,stateText(a.state),true,a.name+' 結餘','NT$ ')+'</strong><p>'+esc(stateText(a.state))+' · '+esc(dText(['ok','partial'].includes(a.state)&&['ok','partial'].includes(prev?.state)?M.diff(a.net,prev?.net??null):null))+'</p><div class="fin-two"><div>收入 <b>'+amountButton(a.inc,inc,'',false,a.name+' 收入')+'</b></div><div>支出 <b>'+amountButton(a.exp,exp,'',false,a.name+' 支出')+'</b></div></div></section>'+
                 '<section class="card"><h2>主機、AI 服務等共用費用</h2><p class="muted">共用費用沒有硬分攤到'+esc(a.name)+'。</p><a class="fin-back" href="'+route(month)+'">查看總覽共用費用 ›</a></section><section class="card"><h2>收入</h2>'+entryHtml(inc,s)+'</section><section class="card"><h2>支出</h2>'+entryHtml(exp,s)+'</section>'+
                 ((data.allocations||[]).some(v=>v.month===month&&v.app===app)?'<section class="card"><h2>參考分攤（不計入支出）</h2>'+data.allocations.filter(v=>v.month===month&&v.app===app).map(v=>'<p>'+esc(v.currency)+' '+esc(v.amount)+' · '+esc(v.basis)+'</p>').join('')+'</section>':''));
                connectChart();restore?.();return;
            }
            const nUnknown=s.apps.filter(a=>a.state==='unread'||a.state==='no-report').length;
            const groups=M.groupApps(s.apps), zero=groups.zero, unknown=groups.unknown, sorted=groups.individual.sort((a,b)=>a.net===null?(b.net===null?0:1):b.net===null?-1:a.net<b.net?-1:a.net>b.net?1:0);
            const summaryNote=s.incomplete?'還缺 '+s.incomplete+' 項來源／匯率資料':nUnknown?'還有 '+nUnknown+' 個 App 資料未齊':s.partial?'（含預估或未出報表）':'';
            // Amounts and compare labels repeat on phone rows; unknown is never zero.
            function row(a) {
                const prev=p.apps.find(x=>x.id===a.id), delta=['ok','partial'].includes(a.state)&&['ok','partial'].includes(prev?.state)?M.diff(a.net,prev?.net??null):null;
                const streak=[1,2].every(i=>{const old=M.summary(data,M.shiftMonth(month,-i)).apps.find(x=>x.id===a.id);return old?.net!==null&&old?.net<0n;});
                const st=a.state==='ok'?(a.net<0n?(streak?'已確認 · 連續3月虧損':'已確認 · 小虧'):a.net>0n?'已確認 · 小賺':'已確認 · 打平'):stateText(a.state);
                return '<div class="fin-app-row"><a class="fin-app-name" href="'+route(month,a.id)+'"><b>'+esc(a.name)+'</b><span class="fin-row-net '+color(a.net)+'">'+esc(M.format(a.net,true))+' ›</span></a>'+
                 '<div class="fin-app-number"><span>收 </span>'+amountButton(a.inc,a.entries.filter(e=>e.kind==='income'),'',false,a.name+' 收入')+'</div><div class="fin-app-number"><span>支 </span>'+amountButton(a.exp,a.entries.filter(e=>e.kind==='expense'),'',false,a.name+' 支出')+'</div>'+
                 '<div class="fin-desktop-net">'+amountButton(a.net,a.entries,'',true,a.name+' 結餘')+'</div><div class="fin-app-number"><span>比上月 </span>'+esc(M.format(delta,true))+'</div>'+
                 '<span class="fin-app-state">'+esc(st)+'</span><a class="fin-app-time" href="'+route(month,a.id)+'">'+(a.entries.length?esc(stamp(a.entries.map(e=>e.readAt).sort().at(-1)))+' ›':'來源未取得 ›')+'</a></div>';
            }
            const fold=(kind,items,title)=>items.length?'<details class="fin-'+kind+' fin-fold" data-fin-fold="'+kind+'"'+(opened.has(month+'|'+kind)?' open':'')+'><summary>'+title+' <span>展開／收合</span></summary>'+items.map(row).join('')+'</details>':'';
            const rows=sorted.map(row).join('')+fold('zero',zero,'另外 '+zero.length+' 個這個月沒有收支')+fold('unknown',unknown,'另外 '+unknown.length+' 個還沒有資料');
            const {appIncome,appExpense,appNet}=s;
            const ratio=M.sharedRatio(s);
            const expenseFocus=costTop.length?'<section class="card fin-focus"><h2>這個月錢主要花在哪</h2><p class="muted">總支出 NT$ '+M.format(s.totalExpense)+'（含共用費用）</p><div class="fin-share"><span>共用費用</span><strong'+(ratio===null?' class="fin-share-unknown"':'')+'>'+esc(ratio===null?'—':ratio+'%')+'</strong></div>'+
              (ratio!==null?'<div class="fin-meter" aria-label="共用費用 '+ratio+'%"><span style="width:'+ratio+'%"></span></div>':'')+
              '<div class="fin-share-label"><span>共用 '+amountButton(s.shared,exp.filter(e=>e.scope==='shared'),'',false,'共用費用')+'</span><span>個別 App '+amountButton(appExpense,exp.filter(e=>e.scope==='app'),'',false,'個別 App 支出')+'</span></div>'+
              costTop.map((r,i)=>'<div class="fin-toprow"><span>'+Number(i+1)+'　'+esc(r.name)+'</span>'+amountButton(r.total,r.entries,'',false,r.name)+'</div>').join('')+'</section>':'';
            root.innerHTML=frame('收支總覽','<section class="card fin-hero"><div><span>本月結餘'+(s.partial||s.incomplete||nUnknown?'（暫計）':'')+'</span><strong class="fin-big '+color(s.balance)+'">'+amountButton(s.balance,s.available,'總支出包含共用費用',true,'本月結餘','NT$ ')+'</strong><p>'+esc(comparison(s.balance,p.balance))+'</p><p>上月 '+esc(p.balance===null?'—':'NT$ '+M.format(p.balance))+'</p><p class="fin-loss">'+esc(summaryNote)+'</p></div><div><span>本月收入</span><strong>'+amountButton(s.totalIncome,inc,'',false,'本月收入','NT$ ')+'</strong><p>'+esc(comparison(s.totalIncome,p.totalIncome))+'</p><p>上月 '+esc(p.totalIncome===null?'—':'NT$ '+M.format(p.totalIncome))+'</p></div><div><span>本月支出</span><strong>'+amountButton(s.totalExpense,exp,'',false,'本月支出','NT$ ')+'</strong><p>'+esc(comparison(s.totalExpense,p.totalExpense))+'</p><p>上月 '+esc(p.totalExpense===null?'—':'NT$ '+M.format(p.totalExpense))+'</p></div></section>'+
               '<section class="card fin-coverage"><b>'+s.appCount+' 個 App 有 '+nUnknown+' 個還沒有完整資料，缺的部分沒算進來</b><p>'+esc(summaryNote)+(s.noReport.length?' · '+s.noReport.length+' 項沒有報表':'')+'</p><p class="muted">總支出包含共用費用，下面各 App 沒有算進去</p></section>'+
               '<div class="fin-middle">'+expenseFocus+chart(Array.from({length:12},(_,i)=>M.summary(data,M.shiftMonth(month,i-11))))+'</div>'+
               '<section class="card fin-apps"><h2>各 App 收支</h2><div class="fin-tablehead"><span>App</span><span>收入</span><span>支出</span><span>結餘</span><span>比上月</span><span>狀態</span><span>更新／來源</span></div>'+rows+'<div class="fin-app-total"><b>App 暫計（未含共用費用）</b><span>收入 NT$ '+amountButton(appIncome,inc.filter(e=>e.scope==='app'),'',false,'App 暫計收入')+'</span><span>支出 NT$ '+amountButton(appExpense,exp.filter(e=>e.scope==='app'),'',false,'App 暫計支出')+'</span><span>結餘 NT$ '+amountButton(appNet,s.available.filter(e=>e.scope==='app'),'',true,'App 暫計結餘')+'</span></div></section>'+
               '<section class="card"><h2>收入與支出來源</h2><div class="fin-source-grid"><div><h3>收入</h3>'+categoryRows(s.categories.income)+'<b>合計 '+amountButton(s.totalIncome,inc,'',false,'收入')+'</b></div><div><h3>支出（含共用）</h3>'+categoryRows(s.categories.expense)+'<b>合計 '+amountButton(s.totalExpense,exp,'',false,'支出')+'</b></div><div><h3>共用費用（不分攤）</h3>'+categoryRows(s.sharedCategories,'共用費用・')+'<b>合計 '+amountButton(s.shared,exp.filter(e=>e.scope==='shared'),'',false,'共用費用')+'</b></div></div></section>'+statusList());
            for(const zz of root.querySelectorAll('[data-fin-fold]'))zz.addEventListener('toggle',()=>{const key=month+'|'+zz.dataset.finFold;if(zz.open)opened.add(key);else opened.delete(key);});
            connectChart();restore?.();
        }
        root.innerHTML=frame(app&&M.APPS[app]||'收支總覽','<section class="card"><p role="status">讀取中…</p></section>');
        root.addEventListener('click',e=>{
            const hit=e.target.closest('[data-fin-month]');
            if(hit){const target=hit.dataset.finMonth;if(target!==month&&M.monthOk(target)&&target<=currentMonth)window.location.hash=route(target);return;}
            const b=e.target.closest('[data-fin-detail]');if(b)showDetail(b.dataset.finDetail);
        });
        fetch('/api/aihankapps/hub/finance?month='+encodeURIComponent(month),{credentials:'same-origin',cache:'no-store',signal:controller.signal})
          .then(async r=>{if(!r.ok)throw new Error(r.status===401||r.status===403?'denied':'unavailable');return r.json();})
          .then(v=>{if(!alive)return;if(v.success!==true||!Array.isArray(v.entries))throw new Error('unavailable');data=v;show();})
          .catch(e=>{if(!alive)return;data=null;root.innerHTML=frame('收支總覽','<section class="card"><p role="status">'+(e.message==='denied'?'只有本人登入後可以查看':'還沒有資料（暫時讀不到）')+'</p></section>');restore?.();});
        return ()=>{alive=false;chartObserver?.disconnect();controller.abort();data=null;details.clear();root.remove();};
    }
    window.HubFinance={mount,route};
})();
