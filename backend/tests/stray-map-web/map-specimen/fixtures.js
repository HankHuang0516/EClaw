'use strict';
// Completely invented test positions and drawings; never production animals.
const future = '2099-01-01T00:00:00.000Z';
window.syntheticRecords = [
  {id:'fixture-a',title:'合成動物 A',lat:10,lon:10,visibility:'PUBLIC',sourceVerified:true,allowExactPosition:true,sensitive:false,photoApproved:true,media:'/fixture-media/a.svg',expiresAt:future},
  {id:'fixture-b',title:'合成動物 B',lat:10,lon:20,visibility:'PUBLIC',sourceVerified:true,allowExactPosition:true,sensitive:false,photoApproved:true,media:'/fixture-media/b.svg',expiresAt:future},
  {id:'fixture-c',title:'合成動物 C',lat:-40,lon:-90,visibility:'PUBLIC',sourceVerified:true,allowExactPosition:true,sensitive:false,photoApproved:true,media:'/fixture-media/a.svg',expiresAt:future},
  {id:'fixture-sensitive',title:'不應顯示',lat:0,lon:0,visibility:'PUBLIC',sourceVerified:true,allowExactPosition:true,sensitive:true,photoApproved:true,media:'/fixture-media/a.svg',expiresAt:future},
  {id:'fixture-coarse',title:'不應顯示',lat:null,lon:null,visibility:'PUBLIC',sourceVerified:true,allowExactPosition:false,sensitive:false,photoApproved:true,media:'/fixture-media/a.svg',expiresAt:future},
  {id:'fixture-pending',title:'不應顯示',lat:0,lon:0,visibility:'PENDING',sourceVerified:true,allowExactPosition:true,sensitive:false,photoApproved:true,media:'/fixture-media/a.svg',expiresAt:future}
];
