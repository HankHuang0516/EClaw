'use strict';
// Loopback-only, synthetic coordinates and drawings; no real tiles or APIs.
const path=require('node:path');
const express=require('express');
const app=express(), root=path.join(__dirname,'map-specimen');
app.use('/fixture-media',express.static(path.join(root,'media')));
app.use('/',express.static(root));
const port=Number(process.env.STRAY_MAP_SPECIMEN_PORT||43129);
if(!Number.isInteger(port)||port<1024||port>65535)throw Error('Invalid port');
app.listen(port,'127.0.0.1',()=>console.log(`Synthetic map only: http://127.0.0.1:${port}/`));
