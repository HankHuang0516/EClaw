/* Optional adapter: the host owns list filters, list scroll and map/list mode. */
(() => {
    'use strict';
    function depth(s){return s?.groupOpen ? (s.selectedId ? 2 : 1) : 0;}
    function create({getMap, isActive = () => true}) {
        if(typeof getMap!=='function')throw new TypeError('getMap required');
        const state=history.state && typeof history.state==='object'?history.state:{};
        const existing=state.strayMapFacilityNav;
        const token=typeof existing?.token==='string'?existing.token:crypto.randomUUID();
        if(!existing){history.replaceState({...state,strayMapFacility:{groupOpen:false,page:0,selectedId:null},strayMapFacilityNav:{token,depth:0}},'');}
        let shared={}, pending=null;
        function remember(){const s=history.state;if(!s||typeof s!=='object')return;for(const k of ['strayMapList'])if(Object.hasOwn(s,k))shared[k]=s[k];}
        remember();
        function change(next, options={}) {
            remember();
            if(pending){pending.override=next;return;}
            const old=history.state && typeof history.state==='object'?history.state:{};
            const meta=old.strayMapFacilityNav, from=meta?.token===token?meta.depth:0;
            const before=old.strayMapFacility, oldLayer=depth(before), newLayer=depth(next);
            if(!Number.isSafeInteger(from)||from<0)return;
            if(!options.replace && meta?.token===token && from>0 && newLayer<oldLayer){
                pending={override:null};history.go(newLayer===0?-from:-1);return;
            }
            const push=!options.replace && (newLayer>oldLayer || (newLayer===2 && before?.selectedId!==next.selectedId));
            const nextState={...old,strayMapFacility:next,strayMapFacilityNav:{token,depth:from+(push?1:0)}};
            if(push)history.pushState(nextState,'');else history.replaceState(nextState,'');
        }
        function pop(event){
            const override=pending?.override;pending=null;
            if(event.state?.strayMapFacilityNav?.token!==token||!isActive())return;
            history.replaceState({...event.state,...shared},'');const map=getMap();map?.restoreState(override||event.state.strayMapFacility);
            if(override&&map)change(map.getState());
        }
        window.addEventListener('popstate',pop);
        return {initialState:history.state?.strayMapFacility,change,remember,destroy(){window.removeEventListener('popstate',pop);}};
    }
    window.StrayFacilityHistory=Object.freeze({create});
})();
