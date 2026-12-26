'use strict';

const express = require('express');
const swaggerUi = require('swagger-ui-express');
const YAML = require('yamljs');
const path = require('path');
const fs = require('fs');

// 手機：左右留白縮小，說明裡的表格字小一點、欄和欄之間留空，不會黏在一起。
const PHONE_CSS = `
@media (max-width: 640px) {
  .swagger-ui .wrapper { padding: 0 12px }
  .swagger-ui .information-container .info table th, .swagger-ui .information-container .info table td { padding: 8px 10px 8px 0; font-size: 12px }
}`;

module.exports = function () {
  const router = express.Router();

  const specPath = path.join(__dirname, 'openapi.yaml');
  const swaggerDocument = YAML.load(specPath);

  // Serve raw spec
  router.get('/openapi.yaml', (req, res) => {
    res.type('text/yaml').send(fs.readFileSync(specPath, 'utf8'));
  });
  router.get('/openapi.json', (req, res) => {
    res.json(swaggerDocument);
  });

  // Swagger UI
  router.use('/', swaggerUi.serve);
  // swagger-ui 的頁面沒有 viewport，手機會照電腦寬度縮小；套件沒有選項可加，所以產生後補上。
  const page = swaggerUi.generateHTML(swaggerDocument, {
    customCss: '.swagger-ui .topbar { display: none }' + PHONE_CSS,
    customSiteTitle: 'EClawbot API Documentation'
  }).replace('<meta charset="UTF-8">', '$&\n  <meta name="viewport" content="width=device-width, initial-scale=1">');
  router.get('/', (req, res) => res.send(page));

  return { router };
};
