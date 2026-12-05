(() => {
    const root = document.querySelector('#map'), layer = document.querySelector('#layer');
    const motion = window.StrayMapMarkerMotion.create(root);
    const a = motion.register({title:'合成動物一', subtitle:'僅供互動測試', photoUrl:'/fixture-a.svg'});
    const b = motion.register({title:'合成動物二', subtitle:'僅供互動測試', photoUrl:'/fixture-b.svg'});
    a.style.left='32%'; a.style.top='35%'; b.style.left='68%'; b.style.top='35%';
    layer.append(a,b); window.fixtureMotion=motion;
})();
