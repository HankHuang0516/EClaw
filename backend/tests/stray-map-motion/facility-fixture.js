window.fixtureHistory=window.StrayFacilityHistory.create({getMap:()=>window.fixtureMap});
window.fixtureMap=window.StrayFacilityMap.create({root:document.querySelector('#map'),status:document.querySelector('#status'),
    initialState:window.fixtureHistory.initialState,onStateChange:window.fixtureHistory.change});
