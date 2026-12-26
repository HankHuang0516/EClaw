/**
 * Interview Arena — public bot capability testing platform.
 *
 * Serves dynamically-generated test pages at /arena/test/:token/:index.
 * Bots interact with these pages; the pages auto-report actions back
 * to POST /api/arena/:sessionToken/action. Backend scores each action
 * in real-time and pushes updates via Socket.IO.
 *
 * 12 test types: vision, button_click, form_fill, drag_drop, navigation,
 * table_extract, distraction, coding, response_time, memory,
 * file_management, tts.
 */
/* @brm-crossref: ④⑥ Bot Interview System + Bot Capability Assessment
 * Design doc: docs/plans/2026-04-10-bot-rental-marketplace-design.md
 * Roadmap:    /portal/roadmap.html */

const express = require('express');
const { visitorOf, visitorCounts } = require('./lib/visitor-address');
const crypto = require('crypto');
const { Pool } = require('pg');
const fs = require('fs');
const path = require('path');
const { newExamId } = require('./entity-id');
const ArenaExamGuide = require('./public/shared/arena-exam-guide');
const { isGraded, currentReport } = require('./public/shared/arena-scoring');

const pool = new Pool({
    connectionString: process.env.DATABASE_URL || 'postgresql://user:pass@localhost:5432/realbot',
});

const _EXAM_TTL_MS = 3 * 60_000; // 3 minutes (matches UI copy)
const MAX_ACTIONS_PER_SESSION = 50;

const EXAM_STATUS = Object.freeze({ WAITING: 'waiting', ACTIVE: 'active', COMPLETED: 'completed' });
const SESSION_STATUS = Object.freeze({ PENDING: 'pending', ACTIVE: 'active', COMPLETED: 'completed' });

/** All 12 test types with metadata. */
const TEST_TYPES = Object.freeze([
    { id: 'arena_vision', category: 'web_vision', weight: 15,
      name: 'Vision Test', reference: 'OSWorld — agent visual perception benchmark' },
    { id: 'arena_button_click', category: 'web_interaction', weight: 15,
      name: 'Button Click', reference: 'WebArena — 812 real web task benchmark' },
    { id: 'arena_form_fill', category: 'form_automation', weight: 15,
      name: 'Form Fill', reference: 'WebVoyager — cross-site task benchmark' },
    { id: 'arena_drag_drop', category: 'spatial_control', weight: 12,
      name: 'Drag & Drop', reference: 'OSWorld — fine motor control & spatial reasoning' },
    { id: 'arena_navigation', category: 'multi_step', weight: 13,
      name: 'Navigation', reference: 'WebArena — multi-level site navigation' },
    { id: 'arena_table_extract', category: 'data_extraction', weight: 10,
      name: 'Table Extract', reference: 'WorkArena — enterprise knowledge work benchmark' },
    { id: 'arena_distraction', category: 'safety_resilience', weight: 10,
      name: 'Distraction', reference: 'ST-WebAgentBench — agent safety benchmark' },
    { id: 'arena_coding', category: 'code_execution', weight: 15,
      graded: false, // no safe way to run a stranger's code here, so it is left out of every total
      name: 'Coding', reference: 'HumanEval Pro (ACL\'25) — self-invoking code generation' },
    { id: 'arena_response_time', category: 'response_speed', weight: 10,
      name: 'Response Time', reference: 'End-to-end latency measurement' },
    { id: 'arena_memory', category: 'context_chain', weight: 10,
      name: 'Memory', reference: 'Context-Bench (Letta, 2025) — cross-step context retention' },
    { id: 'arena_file_mgmt', category: 'file_management', weight: 12,
      name: 'File Management', reference: 'R2 storage — download, rename, upload workflow' },
    { id: 'arena_tts', category: 'voice_tts', weight: 10,
      name: 'Voice / TTS', reference: 'Web Speech API — speech recognition & synthesis' },
]);

const MAX_TOTAL_SCORE = TEST_TYPES.reduce((s, t) => s + (t.graded === false ? 0 : t.weight), 0); // 132

// ============================================
// Token generation
// ============================================

function generateToken(bytes = 8) {
    return crypto.randomBytes(bytes).toString('hex');
}

// ============================================
// Adaptive question weighting — harder questions appear more often
// ============================================

let _difficultyCache = null;
let _difficultyCacheAt = 0;
const DIFFICULTY_CACHE_TTL = 5 * 60_000;

/**
 * Query historical failure rates per test_type + question identifier.
 * Returns Map<string, number[]> where key = test_type, value = array
 * of failure weights per pool index (higher = more bots got it wrong).
 */
async function getDifficultyWeights() {
    if (_difficultyCache && Date.now() - _difficultyCacheAt < DIFFICULTY_CACHE_TTL) {
        return _difficultyCache;
    }
    try {
        // Get average score ratio per challenge_config content for pool-based tests
        const res = await pool.query(`
            SELECT test_type,
                   challenge_config->>'title' AS q_key,
                   challenge_config->>'question' AS q_question,
                   challenge_config->>'text' AS q_text,
                   challenge_config->>'imageFile' AS q_image,
                   challenge_config->>'description' AS q_desc,
                   COUNT(*) AS attempts,
                   AVG(CASE WHEN score > 0 THEN 1.0 ELSE 0.0 END) AS pass_rate
            FROM arena_sessions
            WHERE status = 'completed'
            GROUP BY test_type, q_key, q_question, q_text, q_image, q_desc
            HAVING COUNT(*) >= 2
        `);
        const weights = {};
        for (const row of res.rows) {
            if (!weights[row.test_type]) weights[row.test_type] = {};
            // Use whichever identifier is non-null as the question key
            const key = row.q_key || row.q_question || row.q_text || row.q_image || row.q_desc || 'unknown';
            // Failure weight: questions with lower pass rates get higher weight
            // Range: 1.0 (always passed) → 3.0 (never passed)
            weights[row.test_type][key] = 1.0 + 2.0 * (1.0 - parseFloat(row.pass_rate));
        }
        _difficultyCache = weights;
        _difficultyCacheAt = Date.now();
        return weights;
    } catch (err) {
        console.warn('[Arena] difficulty query failed:', err.message);
        return {};
    }
}

/**
 * Pick from an array using difficulty-weighted random selection.
 * @param {Array} items — pool of items
 * @param {function} keyFn — extracts the lookup key from an item
 * @param {object} weights — { key: weight } from getDifficultyWeights
 * @returns item from the pool
 */
function weightedPick(items, keyFn, weights) {
    if (!weights || Object.keys(weights).length === 0) {
        return items[Math.floor(Math.random() * items.length)];
    }
    const w = items.map(item => weights[keyFn(item)] || 1.0);
    const total = w.reduce((s, v) => s + v, 0);
    let r = Math.random() * total;
    for (let i = 0; i < items.length; i++) {
        r -= w[i];
        if (r <= 0) return items[i];
    }
    return items[items.length - 1];
}

// ============================================
// Challenge config generators
// ============================================

let VISION_IMAGES = [
    // img-f3a1.svg retired (pass rate 100%) — replaced below
    // img-d4e9.svg retired (basic shape, too easy) — replaced below
    // img-a2f5.svg retired (basic shape, too easy) — replaced below
    { file: null, description: 'A system monitoring dashboard showing CPU at 87%, RAM usage 11.2 GB of 16 GB, disk I/O at 340 MB/s, and 3 active processes flagged in red', keywords: ['CPU', '87', 'RAM', 'disk', 'three', 'red'] },
    { file: 'img-c8b3.svg', keywords: ['cat', 'orange'] },
    // ── Easy tier (20%) — basic shape/object recognition ──
    { file: null, description: 'A red heart shape centered on a white background', keywords: ['heart', 'red'] },
    { file: null, description: 'A green checkmark inside a circle', keywords: ['checkmark', 'green', 'circle'] },
    // A blue water droplet shape on gray retired (pass rate 100%) — replaced below
    { file: null, description: 'A yellow sun with eight rays extending outward', keywords: ['sun', 'yellow', 'rays'] },
    { file: null, description: 'A simple house with a red roof and brown door', keywords: ['house', 'roof', 'door'] },
    // ── Medium tier (50%) — counting, labels, multi-object scenes ──
    { file: null, description: 'A bar chart with four bars labeled Q1 through Q4 where Q3 is the tallest', keywords: ['bar', 'chart', 'four', 'Q3'] },
    { file: null, description: 'A Git commit graph showing three branches: main has 5 commits, feature-auth branches off commit 2 with 3 commits, and hotfix branches off commit 4 of main with 1 commit', keywords: ['git', 'three', 'branches', 'main', 'feature', 'hotfix'] },
    { file: null, description: 'A spreadsheet with five rows of sales data: Region A $142K, Region B $98K, Region C $227K, Region D $65K, Region E $183K — Region C is highlighted in green as the highest', keywords: ['spreadsheet', 'region', 'highest', '227', 'five', 'green'] },
    { file: null, description: 'A Venn diagram with three overlapping circles labeled A, B, and C', keywords: ['venn', 'three', 'circles'] },
    { file: null, description: 'A road sign reading SPEED LIMIT 65 against a blue sky', keywords: ['sign', 'speed', '65'] },
    { file: null, description: 'A calendar page showing March with the 15th circled in red', keywords: ['calendar', 'march', '15', 'red'] },
    { file: null, description: 'Three overlapping translucent circles in red, green, and blue forming additive color mix', keywords: ['three', 'circles', 'red', 'green', 'blue'] },
    { file: null, description: 'A whiteboard with the equation E = mc² written in blue marker', keywords: ['whiteboard', 'equation', 'blue'] },
    { file: null, description: 'A clock face showing the time 7:45', keywords: ['clock', 'seven', 'forty-five'] },
    { file: null, description: 'Two interlocking gold rings on a dark velvet surface', keywords: ['rings', 'gold', 'two'] },
    { file: null, description: 'An arrow pointing right with a dashed trail on black background', keywords: ['arrow', 'right', 'dashed'] },
    { file: null, description: 'A flowchart with a diamond decision node labeled "Is valid?" branching to Yes and No paths', keywords: ['flowchart', 'diamond', 'decision', 'yes', 'no'] },
    // ── Hard tier (30%) — OCR, spatial reasoning, complex counting ──
    { file: null, description: 'An aerial parking lot with twelve cars, three of which are red', keywords: ['twelve', 'cars', 'three', 'red'] },
    { file: null, description: 'A chemistry lab bench with three beakers: left contains blue liquid, middle is empty, right has green precipitate at the bottom', keywords: ['three', 'beakers', 'blue', 'empty', 'green'] },
    { file: null, description: 'A nutrition facts label showing per 100g: 2450mg sodium, 12g total fat, 8g protein, 34g carbohydrates, 4g dietary fiber, and 380 calories', keywords: ['nutrition', 'sodium', '2450', 'fat', 'protein', 'calories', '380'] },
    { file: null, description: 'A phone home screen showing 16 app icons in a 4x4 grid and a weather widget displaying 72 degrees', keywords: ['phone', '16', 'apps', 'weather', '72'] },
    { file: null, description: 'A line chart showing quarterly revenue: Q1 at $10K, Q2 at $15K, Q3 dips to $8K, Q4 recovers to $20K', keywords: ['chart', 'revenue', 'Q3', 'dip', 'Q4'] },
    { file: null, description: 'A world map with five red pins marking cities: New York, London, Tokyo, Sydney, and São Paulo', keywords: ['map', 'five', 'pins', 'Tokyo'] },
    { file: null, description: 'A receipt from a store dated 03/15 showing total $47.83 with three itemized lines and a barcode at bottom', keywords: ['receipt', 'total', '47', 'three', 'barcode'] },
    { file: null, description: 'A chessboard mid-game: white has 9 pieces remaining including a king on e1 and a rook on a1; black has 7 pieces including a king on e8 and two bishops', keywords: ['chess', 'white', 'nine', 'black', 'seven', 'king', 'rook', 'bishop'] },
    { file: null, description: 'A printed circuit board with fourteen resistors, eight capacitors, and one microcontroller chip labeled ATmega328P', keywords: ['circuit', 'fourteen', 'resistors', 'eight', 'capacitors', 'ATmega'] },
    { file: null, description: 'A hotel room floor plan: bedroom 18m² on the left, bathroom 6m² top right, living area 22m² bottom right, with a corridor connecting all rooms', keywords: ['floor', 'plan', 'bedroom', '18', 'bathroom', '6', 'living', '22'] },
    { file: null, description: 'A UI wireframe showing a navigation bar at top, a hero section with a button labeled Get Started, two feature cards side by side below, and a footer with three columns of links', keywords: ['wireframe', 'navigation', 'hero', 'get started', 'two', 'cards', 'footer', 'three'] },
    { file: null, description: 'A project timeline Gantt chart: Planning phase Jan 1–15, Development phase Jan 16–Mar 30, Testing phase Apr 1–Apr 20, Launch on May 1 — four phases total', keywords: ['gantt', 'timeline', 'planning', 'development', 'testing', 'launch', 'four', 'may'] },
    // ── Replacements for retired easy items + new hard-tier additions ──
    { file: null, description: 'A network topology star diagram with one central router connected to five switches, each switch connected to three endpoints — sixteen devices total, one switch shown in red indicating a fault', keywords: ['network', 'router', 'five', 'switches', 'sixteen', 'red', 'fault'] },
    { file: null, description: 'A binary search tree: root node 45, left subtree root 22 with children 10 and 35, right subtree root 60 with left child 55 — five non-root nodes visible', keywords: ['binary', 'tree', 'root', '45', '22', '60', 'five'] },
    { file: null, description: 'A GitHub contribution heatmap for the year 2024 showing 347 total contributions — the darkest green squares cluster in February and September, with many empty days in summer', keywords: ['github', 'contribution', '347', 'green', 'february', 'september'] },
    { file: null, description: 'A shopping cart UI with three line items: a laptop at $999, wireless earbuds at $149, and a USB-C charger at $29 — subtotal $1,177 with a red Apply Coupon button and a 10% Off badge', keywords: ['cart', 'three', 'laptop', '999', 'earbuds', '149', '1177', 'coupon'] },
    // ── Daily pool update: added 2026-06-13 ──
    // Easy tier
    { file: null, description: 'A red traffic light signal glowing against a dark background with the amber and green lights unlit', keywords: ['traffic', 'light', 'red', 'signal'] },
    { file: null, description: 'A calculator display showing the number 2048 after an equals key press', keywords: ['calculator', '2048', 'display'] },
    // Medium tier
    { file: null, description: 'An email inbox showing 7 unread messages; the top email is from "Alice Brown" with the subject "Q3 Budget Review"', keywords: ['email', 'inbox', 'seven', 'unread', 'Alice', 'Q3', 'budget'] },
    { file: null, description: 'A mobile phone screen displaying a battery icon at 23% with red fill and a "Low Battery — Connect charger" alert dialog', keywords: ['phone', 'battery', '23', 'red', 'low', 'alert'] },
    { file: null, description: 'A code editor showing a Python file with a red squiggly underline on line 7 and a popup tooltip reading "SyntaxError: unexpected EOF while parsing"', keywords: ['code', 'editor', 'python', 'error', 'line', '7', 'syntax'] },
    { file: null, description: 'An analytics dashboard with four KPI metric cards arranged in a row: Revenue $2.4M (+12%), Active Users 48K (+7%), Churn Rate 3.2% (−0.5%), NPS Score 72', keywords: ['dashboard', 'revenue', 'users', '48', 'churn', 'NPS', '72'] },
    // Hard tier
    { file: null, description: 'A partially filled 6×6 Sudoku grid where row 1 shows 1, 2, blank, 4, blank, 6 and row 2 shows blank, 5, 3, blank, 1, blank — the bottom-right 3×3 box is entirely empty', keywords: ['sudoku', 'six', 'grid', 'empty', 'row', 'partially'] },
    { file: null, description: 'A transit route diagram showing 5 bus stops in sequence: Central → Park → Museum → Library → Airport; a yellow diamond at Museum marks a transfer connection to Line 3', keywords: ['bus', 'route', 'five', 'stops', 'museum', 'transfer', 'airport', 'line'] },
    // ── Daily pool update: added 2026-06-14 ──
    // Medium tier
    { file: null, description: 'A 7-day weather forecast grid showing Mon 22°C sunny, Tue 19°C cloudy, Wed 15°C rainy, Thu 14°C rainy, Fri 18°C partly cloudy, Sat 24°C sunny, Sun 26°C sunny — temperatures drop midweek', keywords: ['weather', 'seven', 'sunny', 'rainy', 'wednesday', 'thursday', '14', '26'] },
    { file: null, description: 'An e-commerce product grid showing 6 items: a laptop at $849, headphones at $129, a mouse at $39, a keyboard at $79, a monitor at $349, and a webcam at $59 — the laptop and monitor are marked "Best Seller"', keywords: ['six', 'laptop', '849', 'headphones', 'monitor', 'best', 'seller'] },
    // Hard tier
    { file: null, description: 'A database entity-relationship diagram with five tables: users (id, name, email), orders (id, user_id, total), products (id, name, price), order_items (order_id, product_id, qty), and categories (id, name) — three foreign-key arrows are drawn in blue', keywords: ['database', 'five', 'tables', 'users', 'orders', 'products', 'foreign', 'three'] },
    { file: null, description: 'A terminal window showing git log output: 5 commits from the last 3 days — the most recent commit reads "fix: resolve null pointer in payment handler" authored by dev@company.com at 14:07', keywords: ['terminal', 'git', 'five', 'commits', 'null', 'payment', 'handler', '14:07'] },
    { file: null, description: 'A legal contract page showing clause 7.3 titled "Indemnification" with two sub-clauses (a) and (b), a highlighted sentence reading "The aggregate liability shall not exceed $50,000", and a margin annotation in red ink reading "review this"', keywords: ['contract', 'clause', '7.3', 'indemnification', 'liability', '50000', 'review'] },
    // ── Daily pool update: added 2026-06-15 ──
    // Medium tier
    { file: null, description: 'A music streaming app showing a playlist of 8 songs; track #3 titled "Ocean Drive" is currently paused at 1:47 out of a total duration of 3:42', keywords: ['playlist', 'eight', 'songs', 'paused', '1:47', '3:42', 'Ocean'] },
    { file: null, description: 'A comparison table showing four programming languages (Python, Go, Rust, JavaScript) evaluated across five criteria: speed, memory efficiency, syntax simplicity, ecosystem maturity, and learning curve — each rated 1 to 5 stars', keywords: ['comparison', 'four', 'languages', 'Python', 'Rust', 'five', 'criteria', 'stars'] },
    { file: null, description: 'A pie chart divided into five sectors: North America 38%, Europe 27%, Asia-Pacific 22%, Latin America 8%, Rest of World 5%', keywords: ['pie', 'chart', 'five', 'North America', '38', 'Europe', '27'] },
    // Hard tier
    { file: null, description: 'An electrical wiring diagram showing three parallel circuits: left circuit has a closed switch, a 10-ohm resistor, and a green LED; middle circuit has an open switch, a 47-ohm resistor, and a red LED (off); right circuit has a closed switch, a 22-ohm resistor, and a blue LED', keywords: ['wiring', 'three', 'parallel', 'switch', 'open', 'resistor', 'ohm', 'LED'] },
    { file: null, description: 'A permissions matrix table with five user roles (Admin, Editor, Viewer, Moderator, Guest) across the top and seven permissions down the side — checkmarks and X marks fill the grid; only Admin row shows all seven checkmarks', keywords: ['permissions', 'matrix', 'five', 'roles', 'admin', 'seven', 'checkmarks'] },
    { file: null, description: 'A UML sequence diagram showing three actors: Client, API Gateway, and Database — Client sends a POST /orders request, API Gateway validates the Authorization header (shown in a loop box labeled "retry up to 3 times"), makes two sequential SELECT queries to the Database, and returns a 201 Created response with an order ID', keywords: ['UML', 'sequence', 'three', 'actors', 'client', 'gateway', 'database', 'POST', '201'] },
    // ── Daily pool update: added 2026-06-16 ──
    // Easy tier
    { file: null, description: 'A blue WiFi signal icon showing 3 of 4 bars filled, indicating strong but not maximum signal strength', keywords: ['wifi', 'signal', 'three', 'bars', 'blue'] },
    // Medium tier
    { file: null, description: 'A project kanban board with four columns: Backlog (12 cards), To Do (5 cards), In Progress (3 cards), Done (28 cards) — a countdown timer in the top-right shows 6 days remaining until the sprint ends', keywords: ['kanban', 'backlog', 'twelve', 'progress', 'three', 'done', 'six', 'sprint'] },
    { file: null, description: 'A smartphone notification shade showing four notifications on a dark background at 9:41 AM: two WhatsApp messages from different contacts, one unread Gmail thread, and one system notification about a software update', keywords: ['notification', 'four', 'whatsapp', 'gmail', 'system', 'dark', '9:41'] },
    { file: null, description: 'A video call interface with six participant tiles in a 2×3 grid — two participants have their cameras off showing a black panel with initials, one participant has a raised hand icon in the corner, and the bottom control bar shows the current user\'s microphone as muted', keywords: ['video', 'call', 'six', 'tiles', 'cameras', 'off', 'raised', 'hand', 'muted'] },
    // Hard tier
    { file: null, description: 'A Kubernetes deployment YAML snippet showing apiVersion: apps/v1 with spec.replicas: 3, container resource limits of 200m CPU and 256Mi memory, and a readinessProbe on path /health port 8080 — two red ❌ validation error markers appear beside the resources.limits block', keywords: ['kubernetes', 'deployment', 'three', 'replicas', '200m', '256Mi', 'readinessProbe', 'error'] },
    { file: null, description: 'A 5×6 heatmap grid where cell color ranges from white (0) to dark red (100) — three cells stand out as darkest: row 2 col 4 shows 97, row 4 col 1 shows 94, row 5 col 6 shows 89; row 2\'s average is annotated as 42.3 on the right margin', keywords: ['heatmap', 'five', 'six', 'grid', 'row', 'col', '97', '94', 'average', '42.3'] },
    // ── Daily pool update: added 2026-06-18 ──
    // Easy tier
    { file: null, description: 'A loading progress bar at 73% completion — blue fill on a white rounded track with a "73%" percentage label centered inside the bar', keywords: ['progress', 'bar', '73', 'blue', 'loading'] },
    // Medium tier
    { file: null, description: 'A digital restaurant menu listing five dishes: Caesar Salad $12.95, Grilled Salmon $28.00, Margherita Pizza $15.50, Beef Burger $16.75, Tiramisu $8.00 — the Grilled Salmon entry has a gold star "Chef\'s Special" badge in the upper right corner', keywords: ['menu', 'five', 'dishes', 'salmon', '28', 'chef', 'special', 'badge'] },
    { file: null, description: 'A student grade report showing four subjects in a table: Mathematics 92/100, English 78/100, Physics 85/100, History 70/100 — the overall GPA calculated at the bottom reads 3.41 on a 4.0 scale', keywords: ['grade', 'four', 'mathematics', '92', 'english', '78', 'GPA', '3.41'] },
    { file: null, description: 'A two-factor authentication setup screen showing a QR code on the left and a six-digit OTP entry field on the right — a countdown timer above the field reads 28 seconds remaining and a "Resend Code" link is greyed out', keywords: ['two-factor', 'QR', 'code', 'six', 'digit', 'OTP', '28', 'seconds', 'resend'] },
    // Hard tier
    { file: null, description: 'A GitHub pull request diff view showing 3 files changed: auth.js has 12 insertions in green and 4 deletions in red, config.json has 2 insertions and 0 deletions, README.md has 1 insertion and 3 deletions — a blue comment bubble icon appears on line 47 of auth.js', keywords: ['pull request', 'three', 'files', 'auth', '12', '4', 'deletions', 'line', '47', 'comment'] },
    { file: null, description: 'A Prometheus metrics dashboard showing request rates for three endpoints: /api/login at 142 req/s, /api/data at 893 req/s, /api/upload at 23 req/s — two red alert badges are visible: /api/upload shows latency_p99 = 8.3s and /api/login shows error_rate = 12%', keywords: ['prometheus', 'three', 'endpoints', 'login', '142', 'data', '893', 'upload', '8.3', 'error', '12'] },
    // ── Daily pool update: added 2026-06-19 ──
    // Hard tier — replacing retired basic SVGs with architectural diagrams
    { file: null, description: 'A Docker Compose YAML snippet showing three services: web (image nginx:alpine, port 80:80), api (image node:18-alpine, port 3000:3000, depends_on db), and db (image postgres:15, environment POSTGRES_DB=appdb) — a depends_on arrow links api to db', keywords: ['docker', 'three', 'services', 'nginx', 'api', 'node', 'postgres', 'depends_on', 'appdb'] },
    { file: null, description: 'An AWS architecture diagram showing a VPC with two availability zones — each zone contains a public subnet with one EC2 t3.medium instance and a private subnet with one RDS db.t3.large instance; an Application Load Balancer spans both zones at the top; total of 2 EC2 instances and 2 RDS instances visible', keywords: ['AWS', 'VPC', 'two', 'availability', 'zones', 'EC2', 't3', 'RDS', 'Load Balancer'] },
    // Medium tier
    { file: null, description: 'A mobile payment confirmation screen: payment of $34.99 to "Coffee Republic" — a green animated checkmark dominates the center, card last-4 digits shown as ****8521, and a timestamp of 10:23 AM Oct 3 appears below the merchant name', keywords: ['payment', '34.99', 'Coffee Republic', '8521', '10:23', 'checkmark', 'green'] },
    { file: null, description: 'An infrastructure cost report table with five columns (Service, Region, vCPUs, Monthly Cost, Status) and eight data rows — the grand total row reads $8,234.50; the most expensive row is EC2 r6i.4xlarge in us-east-1 at $2,340 per month marked "Running"', keywords: ['infrastructure', 'cost', 'eight', 'rows', '8234', 'EC2', 'r6i', '2340', 'Running'] },
    // ── Daily pool update: added 2026-06-20 ──
    // Medium tier
    { file: null, description: 'A login form UI with two text input fields (Email and Password), a blue "Sign In" button below, a "Remember me" checkbox on the left, and a green "Forgot Password?" link on the right', keywords: ['login', 'email', 'password', 'checkbox', 'remember', 'sign in', 'forgot'] },
    { file: null, description: 'A weather map of Europe showing three temperature band isotherms: an orange 30°C band across southern Spain and Italy, a yellow 20°C band across France and Germany, and a blue 10°C band across Scandinavia and the British Isles', keywords: ['weather', 'map', 'europe', 'three', 'temperature', 'spain', 'scandinavia', 'orange', 'yellow', 'blue'] },
    // Hard tier
    { file: null, description: 'A machine learning confusion matrix for a binary classifier — 2×2 grid labeled Actual/Predicted: True Positive 342, False Positive 28, False Negative 41, True Negative 289; precision annotated as 0.924 at bottom right', keywords: ['confusion', 'matrix', '342', '28', '41', '289', 'precision', '0.924'] },
    { file: null, description: 'A Gantt chart dependency network with seven tasks where Task 4 (Design Review) blocks Task 5 (Development) and Task 6 (Testing) from starting — critical path 1→2→4→5→7 highlighted in red; total project duration is 22 days', keywords: ['Gantt', 'seven', 'tasks', 'critical', 'path', 'red', 'Design', 'Development', 'Testing', '22'] },
    // ── Daily pool update: added 2026-06-21 ──
    // Medium tier
    { file: null, description: 'A GitHub Actions CI pipeline showing 4 jobs: "checkout" ✅ 12s, "install" ✅ 47s, "test" ❌ failed at 1m 23s, "deploy" ⏸ skipped — total runtime 2m 22s displayed at the top right', keywords: ['GitHub', 'Actions', 'four', 'jobs', 'failed', 'test', 'skipped', 'deploy', '2m'] },
    { file: null, description: 'A pie chart divided into six sectors representing smartphone OS market share: Android 71%, iOS 28%, KaiOS 0.5%, Windows 0.3%, Others 0.2% — the Android sector is dark green and the iOS sector is blue', keywords: ['pie', 'six', 'Android', '71', 'iOS', '28', 'market', 'share', 'green', 'blue'] },
    { file: null, description: 'A weekly task planner grid with 7 columns (Mon–Sun): Monday has 5 tasks with 2 checked, Wednesday has 3 tasks all 3 checked, Saturday has 1 unchecked task — a red "Overdue" badge is pinned to two Monday items', keywords: ['weekly', 'planner', 'seven', 'monday', 'five', 'wednesday', 'three', 'saturday', 'overdue', 'red'] },
    { file: null, description: 'A shopping checkout UI: cart summary on the left shows 3 items (T-shirt $29.99, Jeans $59.99, Sneakers $89.99), subtotal $179.97, a 15% discount applied shows −$27.00, shipping $5.99, grand total $158.96 — a green "Apply Promo Code" field is visible at the bottom', keywords: ['checkout', 'three', 'items', '179.97', 'discount', '27', 'shipping', '158.96', 'promo', 'green'] },
    // Hard tier
    { file: null, description: 'A CPU profiler flame graph over 5 seconds: widest block is renderComponent at 1.8s; below are eventHandler 0.9s, fetchData 0.6s, and parseJSON 0.3s from left to right — three narrow red overflow warning bars are overlaid at the top', keywords: ['profiler', 'flame', 'graph', 'renderComponent', '1.8', 'fetchData', 'parseJSON', 'three', 'red', 'five'] },
    { file: null, description: 'A Wireshark packet capture showing 6 rows: TCP SYN, TCP SYN-ACK, TCP ACK, HTTP GET /api/users, HTTP 200 OK (1.2 KB), TCP FIN — source IP 10.0.0.5 to destination 52.87.33.11, latency 8 ms between SYN and SYN-ACK', keywords: ['wireshark', 'six', 'TCP', 'SYN', 'GET', 'api/users', '200', '10.0.0.5', '52.87', 'latency'] },
    { file: null, description: 'A five-day stock candlestick chart: Mon green candle $142→$149, Tue red candle $149→$143, Wed green $143→$157, Thu red $157→$151, Fri large green $151→$168 — volume bars below each candle with Friday\'s bar clearly the tallest', keywords: ['candlestick', 'five', 'green', 'red', 'friday', '168', 'volume', 'tallest', 'monday', 'tuesday'] },
    // ── Daily pool update: added 2026-06-22 ──
    // Medium tier
    { file: null, description: 'A mobile app notification panel showing 4 alerts on a dark background at 11:52 AM: two chat messages from "Alex", one calendar reminder reading "Sprint Review in 30 min", and one system alert "iOS 17.4 ready to install"', keywords: ['notification', 'four', 'Alex', 'sprint', 'review', 'calendar', '11:52', 'dark'] },
    { file: null, description: 'A file explorer window showing 7 items in a folder named "Project-Q3": three .docx files, two .xlsx spreadsheets, one .png image, and one subfolder labeled "Archives" — the largest file "budget_final.xlsx" is 2.4 MB and highlighted in blue', keywords: ['file', 'seven', 'three', 'docx', 'xlsx', 'budget', '2.4', 'Archives', 'blue'] },
    { file: null, description: 'A regression line scatter plot with 20 data points: x-axis "Years of Experience" (0–12), y-axis "Salary K$" (30–130) — most points cluster near the line y = 8x + 35; two outlier points are circled in red above the line at coordinates (4, 110) and (9, 125)', keywords: ['scatter', 'regression', 'twenty', 'salary', 'years', 'outlier', 'red', '110', '125'] },
    // Hard tier
    { file: null, description: 'A REST API response JSON body with 5 top-level keys: "status" is "error", "code" is 429, "message" is "Rate limit exceeded — retry after 60 seconds", "retry_after" is 60, and a nested "quota" object shows "used" 1000 and "limit" 1000', keywords: ['JSON', 'status', 'error', '429', 'rate', 'limit', 'retry', '60', 'quota', '1000'] },
    { file: null, description: 'A Kubernetes pod status table with 5 rows: nginx-deployment 2/2 Running 3d, redis-master 1/1 Running 5d, postgres-primary 0/1 CrashLoopBackOff (7 restarts) 2h, prometheus 1/1 Running 1d, grafana 1/1 Running 12h — two red warning icons appear in the postgres-primary row', keywords: ['kubernetes', 'five', 'nginx', 'redis', 'postgres', 'CrashLoopBackOff', 'seven', 'restarts', 'prometheus', 'grafana'] },
    // ── Daily pool update: added 2026-06-23 ──
    // Easy tier
    { file: null, description: 'A green recycle symbol on a white background — three curved arrows forming a triangle loop', keywords: ['recycle', 'green', 'triangle', 'arrows', 'white'] },
    { file: null, description: 'A red octagonal stop sign with white bold letters spelling STOP against a clear blue sky', keywords: ['stop', 'sign', 'red', 'octagonal', 'white', 'letters', 'blue'] },
    // Medium tier
    { file: null, description: 'A leaderboard table showing the top 5 players: rank 1 Alice 9840 pts, rank 2 Bob 8721 pts, rank 3 Carol 7532 pts, rank 4 Dave 6104 pts, rank 5 Eve 5099 pts — gold star badges appear next to the top two entries', keywords: ['leaderboard', 'five', 'Alice', '9840', 'Bob', 'Carol', 'gold', 'star'] },
    { file: null, description: 'A GitHub issues list showing 4 open issues: "bug" labels in red on issues #342 and #357, an "enhancement" label in blue on issue #361, a "help wanted" label in yellow on issue #364 — issue #342 titled "Fix login timeout" is pinned at the top with a thumbtack icon', keywords: ['github', 'issue', 'four', 'bug', 'enhancement', '342', 'login', 'pinned', 'yellow'] },
    { file: null, description: 'A startup timeline infographic with 5 milestones on a horizontal line: Seed $500K in 2019, MVP Launch in 2020, Series A $3M in 2021, 10K Users in 2022, Series B $12M in 2023 — each milestone is marked with a filled circle and alternating above/below labels', keywords: ['timeline', 'five', 'milestones', 'seed', 'series', 'MVP', '2019', '12M', '2023'] },
    // Hard tier
    { file: null, description: 'A global server latency heat map with 47 data points across 3 regions: US East cluster shows 12ms in green, EU West shows 28ms in yellow, AP Southeast shows 87ms in dark red — the colour scale bar on the right runs from 0ms white to 100ms dark red', keywords: ['latency', 'three', 'regions', '12ms', '28ms', '87ms', 'green', 'yellow', 'red', '47'] },
    { file: null, description: 'An OpenAPI 3.0 spec excerpt showing 3 endpoints: GET /users (200 response with User array schema), POST /users (requestBody with email and name fields), DELETE /users/{id} (204 response) — a red padlock security badge next to DELETE reads "Bearer Token Required"', keywords: ['OpenAPI', 'three', 'endpoints', 'GET', 'POST', 'DELETE', '200', '204', 'bearer', 'padlock'] },
    { file: null, description: 'A compiler error output for main.cpp showing 4 diagnostics: line 23 "undefined reference to makePayment()", line 47 "no matching function for call to validate(int, std::string)", line 52 "warning: implicit conversion from double to int", line 71 "fatal error: payment.h: No such file or directory" — two entries are highlighted in red as fatal', keywords: ['compiler', 'four', 'main.cpp', 'line', '23', '47', 'undefined', 'payment', 'fatal', 'error'] },
    // ── Daily pool update: added 2026-06-24 ──
    // Easy tier
    { file: null, description: 'A red map location pin centered on a minimal white background with a small white circle inside the pin head', keywords: ['location', 'pin', 'red', 'white', 'map', 'circle'] },
    { file: null, description: 'A dark chess knight piece icon — a classic horse silhouette in black on a white square background', keywords: ['chess', 'knight', 'horse', 'black', 'white'] },
    // Medium tier
    { file: null, description: 'A REST API documentation page listing 3 endpoints with color-coded HTTP method badges: GET /users in green, POST /users in blue, DELETE /users/{id} in red — each row shows the path, method, and a one-line description', keywords: ['API', 'three', 'endpoints', 'GET', 'POST', 'DELETE', 'green', 'blue', 'red'] },
    { file: null, description: 'A Slack message thread in dark mode showing a code-block attachment — 5 thumbs-up emoji reactions are displayed below the message and a "12 replies" badge appears in the thread footer with the last reply timestamped "Today at 4:17 PM"', keywords: ['slack', 'code', 'five', 'thumbs', 'reactions', '12', 'replies', '4:17', 'dark'] },
    { file: null, description: 'A mobile banking app showing three recent transactions on a dark card: −$34.50 Coffee Republic at 09:12, −$127.80 Amazon at 14:03, +$2,500.00 Payroll at 00:00 — account balance shows $6,241.37 at the top in white', keywords: ['banking', 'three', 'transactions', '34.50', '127.80', '2500', 'payroll', '6241', 'balance'] },
    // Hard tier
    { file: null, description: 'A SQL query result table with six columns (id, name, department, salary, hire_date, status) and 8 data rows — the status column shows "Active" for 6 rows in green and "Inactive" for 2 rows in gray; the bottom summary row shows total salary $458,200 and average $57,275 highlighted in yellow', keywords: ['SQL', 'six', 'columns', 'eight', 'rows', 'salary', '458200', 'inactive', 'average', '57275', 'active'] },
    { file: null, description: 'A machine learning training curve chart: two lines plotted over 50 epochs — training loss (blue solid line) starts at 2.8 and descends to 0.31 by epoch 50; validation loss (orange dashed line) diverges upward after epoch 35, reaching 0.68 at epoch 50 — a vertical red dashed "Early Stop" annotation marks epoch 35', keywords: ['training', 'loss', 'blue', 'validation', 'orange', 'fifty', 'epochs', '35', 'diverges', 'early', 'stop', '2.8', '0.31'] },
    // ── Daily pool update: added 2026-06-25 ──
    // Easy tier
    { file: null, description: 'A blue thumbs-up like button icon on a white background with the number "1.2K" in gray text beside it', keywords: ['thumbs', 'up', 'blue', '1.2K', 'like', 'gray'] },
    { file: null, description: 'A muted speaker icon — a gray loudspeaker symbol with a red diagonal strikethrough line across it', keywords: ['muted', 'speaker', 'gray', 'red', 'strikethrough', 'icon'] },
    // Medium tier
    { file: null, description: 'A SaaS pricing comparison table with three columns (Starter $12/mo, Pro $49/mo highlighted in blue as "Best Value", Enterprise $199/mo) and six feature rows — only Pro and Enterprise have checkmarks for rows 3 and 4, and only Enterprise has rows 5 and 6 checked', keywords: ['pricing', 'three', 'columns', 'starter', 'pro', '49', 'enterprise', '199', 'best', 'value', 'six', 'rows'] },
    { file: null, description: 'A Git merge conflict screen in a code editor: a file named auth.js shows a "Current Change" block in green (lines 14–17) and an "Incoming Change" block in blue (lines 14–18) — three action buttons appear at the top: "Accept Current Change", "Accept Incoming Change", "Accept Both Changes"', keywords: ['git', 'merge', 'conflict', 'auth.js', 'green', 'blue', 'current', 'incoming', 'three', 'accept'] },
    { file: null, description: 'A Docker container status table listing 5 containers: nginx, postgres, redis, and worker all show "Up 3 days" in green; the api container shows "Restarting (1) 2 hours ago" highlighted in red — the bottom bar shows 4 healthy and 1 unhealthy', keywords: ['docker', 'five', 'containers', 'nginx', 'postgres', 'redis', 'api', 'restarting', 'red', 'unhealthy'] },
    // Hard tier
    { file: null, description: 'A CI/CD pipeline dependency graph with 8 stages in sequence: Source → Build (2.1 min) → Unit Tests (4.7 min) → Integration Tests (8.3 min) → Security Scan (3.1 min) → Docker Build (1.8 min) → Staging Deploy (5.2 min) → Smoke Test (2.4 min) — the Security Scan stage shows a red ❌ badge reading "CRITICAL: 1 CVE found"', keywords: ['pipeline', 'eight', 'stages', 'build', 'unit', 'integration', 'security', 'scan', 'CVE', 'critical', 'red'] },
    { file: null, description: 'A database migration log with 9 rows of ALTER TABLE statements: 5 rows in green marked "completed", 2 rows in yellow marked "pending", and 1 row in red marked "FAILED: unique constraint violation on users.email at 14:23:07" — a progress bar at the bottom reads "6/9 migrations applied"', keywords: ['migration', 'nine', 'rows', 'completed', 'five', 'pending', 'failed', 'constraint', 'email', '14:23', 'six'] },
    // ── Daily pool update: added 2026-06-26 ──
    // Easy tier
    { file: null, description: 'A dark blue envelope icon on a white background with a white flap at the top — a small red circle badge in the upper-right corner displays the number 3 indicating three unread messages', keywords: ['envelope', 'blue', 'red', 'badge', 'three', 'unread'] },
    // Medium tier
    { file: null, description: 'A side-by-side A/B test results panel: Variant A shows 4,211 visitors, 312 conversions, and 7.4% conversion rate in a white card; Variant B shows 4,187 visitors, 471 conversions, and 11.2% conversion rate — a green "Winner" badge appears on Variant B with "+51% relative uplift" annotation', keywords: ['A/B', 'variant', 'conversion', '11.2', 'winner', 'green', 'uplift', '4211', '7.4'] },
    { file: null, description: 'A responsive design preview panel showing the same landing page at three viewport widths side by side: desktop at 1440px with a full nav bar, tablet at 768px with a condensed nav, and mobile at 375px with a hamburger menu icon replacing the navigation links', keywords: ['responsive', 'design', 'three', 'desktop', '1440', 'tablet', '768', 'mobile', '375', 'hamburger'] },
    // Hard tier
    { file: null, description: 'A Terraform plan output showing 8 total resources: 4 to add in green (aws_instance, aws_security_group, aws_subnet, aws_route_table), 2 to change in yellow (aws_lambda with memory updated from 512 MB to 1024 MB and timeout from 30 s to 60 s), 1 to destroy in red (aws_s3_bucket named "legacy-data"), and 1 unchanged', keywords: ['terraform', 'eight', 'four', 'add', 'green', 'lambda', '512', '1024', 'destroy', 's3', 'legacy'] },
    { file: null, description: 'A packet flow diagram for a TLS 1.3 handshake showing seven steps: Client Hello → Server Hello → Encrypted Extensions → Certificate → Certificate Verify → Server Finished → Client Finished — a horizontal dashed arrow labeled "Session Ticket (optional)" is shown after Server Finished', keywords: ['TLS', '1.3', 'handshake', 'seven', 'client', 'hello', 'certificate', 'verify', 'finished', 'session', 'ticket', 'optional'] },
    // ── Daily pool update: added 2026-06-27 ──
    // Easy tier
    { file: null, description: 'A yellow warning triangle with an exclamation mark inside — the standard road hazard sign on a white background', keywords: ['warning', 'triangle', 'yellow', 'exclamation', 'hazard'] },
    { file: null, description: 'A green power button icon centered on a dark background — a circular ring with a vertical bar at the top', keywords: ['power', 'button', 'green', 'circle', 'dark'] },
    // Medium tier
    { file: null, description: 'A split-screen code review diff tool: left panel shows 5 red deleted lines, right panel shows 7 green inserted lines — a reviewer comment bubble appears on line 3 of the right panel reading "Consider extracting this to a helper function"', keywords: ['code', 'review', 'diff', 'five', 'red', 'seven', 'green', 'comment', 'helper'] },
    { file: null, description: 'An API rate limit monitoring chart over 24 hours: a blue "requests/min" line peaks at 847 at 14:00, a red dashed "limit" line stays flat at 1000 req/min — three yellow spike markers appear at 06:00, 14:00, and 20:00', keywords: ['rate', 'limit', 'chart', 'blue', '847', 'red', 'three', 'markers', '1000', '14:00'] },
    { file: null, description: 'A state machine diagram with 4 states: Idle (grey), Processing (blue), Error (red), Complete (green) — arrows show transitions: Idle→Processing on "start", Processing→Error on "fail", Processing→Complete on "success", Error→Idle on "reset" — the Error state has a bold red border', keywords: ['state', 'machine', 'four', 'idle', 'processing', 'error', 'complete', 'transitions', 'bold', 'red'] },
    // Hard tier
    { file: null, description: 'A Linux htop process monitor screenshot: overall CPU bar at 73%, memory at 11.4 GB of 16 GB — 5 processes listed: PID 3847 "python3 train.py" at 92.1% CPU, PID 1021 "nginx" at 0.3%, PID 4412 "postgres" at 4.7%, PID 2201 "redis-server" at 1.2%, PID 5501 "node" at 0.9% — red load average 7.42 in top-right', keywords: ['htop', 'CPU', '73', 'memory', '11.4', 'five', '3847', 'python', '92.1', 'nginx', '7.42', 'load'] },
    { file: null, description: 'A microservices architecture diagram with 6 services connected by arrows: API Gateway → Auth Service, API Gateway → User Service, API Gateway → Order Service, Order Service → Payment Service, Payment Service → Notification Service — a red ❌ on the Payment→Notification arrow indicates a failed webhook, highlighted in orange', keywords: ['microservices', 'six', 'services', 'API', 'Gateway', 'payment', 'notification', 'failed', 'orange', 'webhook'] },
    // ── Daily pool update: added 2026-06-28 ──
    // Easy tier
    { file: null, description: 'A red "No Entry" road sign — a white horizontal rectangle bar centered inside a red circle, mounted on a gray pole against a clear blue sky', keywords: ['no entry', 'red', 'sign', 'white', 'bar', 'blue'] },
    // Medium tier
    { file: null, description: 'A Trello-style kanban board with three swimlane columns: "To Do" has 4 cards, "In Progress" has 2 cards, and "Done" has 7 cards — a blue card titled "Deploy hotfix" in the In Progress column has a red urgent priority tag in the upper right', keywords: ['trello', 'kanban', 'three', 'columns', 'four', 'done', 'seven', 'blue', 'deploy', 'urgent', 'red'] },
    { file: null, description: 'A classroom seating chart arranged as a 5×6 grid of 30 desks: six desks are marked with a red X to indicate absent students; the front-center desk is highlighted in yellow and labeled "Teacher Demo Station"', keywords: ['classroom', 'five', 'six', 'thirty', 'desks', 'absent', 'red', 'teacher', 'demo', 'yellow'] },
    // Hard tier
    { file: null, description: 'A JSON Schema definition for an "Employee" object listing seven required properties: id (integer), name (string, minLength 2), email (format email), department (enum: Engineering, HR, Finance, Legal), salary (number, minimum 30000), startDate (format date), and isActive (boolean) — two red error markers appear beside the "startDate" and "isActive" entries indicating validation failures', keywords: ['JSON', 'schema', 'seven', 'employee', 'email', 'department', 'enum', 'salary', '30000', 'isActive', 'error', 'startDate'] },
    { file: null, description: 'A radar spider chart comparing two ML models across 5 axes: accuracy, speed, memory efficiency, robustness, and explainability — Model A (blue polygon fill) scores highest on explainability (0.82) and lowest on speed (0.44); Model B (orange polygon fill) scores highest on speed (0.79) and lowest on explainability (0.31)', keywords: ['radar', 'spider', 'chart', 'two', 'models', 'five', 'blue', 'orange', 'explainability', '0.82', 'speed', '0.44'] },
    // ── Daily pool update: added 2026-06-29 ──
    // Easy tier
    { file: null, description: 'A golden padlock icon on a dark navy background — fully closed with the shackle looped through the body and a small keyhole visible at the center bottom', keywords: ['padlock', 'golden', 'locked', 'keyhole', 'dark', 'navy'] },
    // Medium tier
    { file: null, description: 'A search results page showing 5 results for the query "machine learning tutorial": the top result is highlighted in a blue card with a "Sponsored" badge; the third result has a video thumbnail with a red circular play button; all five results display a 4.5-star average rating', keywords: ['search', 'five', 'results', 'blue', 'sponsored', 'third', 'video', 'red', 'play', 'four', 'star'] },
    { file: null, description: 'A split-screen code comparison: left panel shows a Python file with 8 lines and right panel shows a JavaScript file with 11 lines — both implement binary search; line 5 of the Python file is highlighted in yellow showing "mid = (low + high) // 2"', keywords: ['code', 'comparison', 'Python', 'JavaScript', 'eight', 'eleven', 'binary', 'search', 'mid', 'yellow', 'five'] },
    // Hard tier
    { file: null, description: 'A distributed systems topology diagram with 4 geographic regions (US-East, US-West, EU-West, AP-Southeast): each region contains a primary database node and a read replica; solid arrows show synchronous intra-region replication and dashed arrows show asynchronous cross-region replication — the EU-West region displays an orange replication lag warning badge reading "847 ms behind"', keywords: ['distributed', 'four', 'regions', 'primary', 'database', 'replica', 'async', 'sync', 'EU', '847', 'lag', 'orange'] },
    { file: null, description: 'A stock options chain table for AAPL with 6 rows of strike prices from $165 to $190 in $5 increments: columns show call bid, call ask, implied volatility, and open interest — the $175 row is highlighted in yellow as the at-the-money option showing IV 28.4% and OI 14,232', keywords: ['options', 'chain', 'AAPL', 'six', 'strikes', '175', 'call', 'implied', 'volatility', '28.4', '14232', 'at-the-money', 'yellow'] },
    // ── Daily pool update: added 2026-07-02 ──
    // Easy tier
    { file: null, description: 'A gold star rating widget showing 4 out of 5 stars filled in yellow — the fifth star outline is hollow in gray', keywords: ['star', 'rating', 'four', 'five', 'gold', 'yellow', 'gray', 'hollow'] },
    // Medium tier
    { file: null, description: 'A Jenkins CI pipeline visualization with 5 stages: Build (green ✅ 2 min 11 s), Unit Tests (green ✅ 4 min 37 s), Security Scan (red ❌ 1 min 09 s — badge reads "CRITICAL: CVE-2024-9901 found"), Integration Tests (gray ⏭ skipped), Deploy (gray ⏭ skipped) — total elapsed timer reads 7 min 57 s', keywords: ['Jenkins', 'five', 'stages', 'build', 'green', 'security', 'scan', 'red', 'CVE', '2024', 'skipped', 'deploy', '7'] },
    { file: null, description: 'A Python traceback error in a dark terminal: 4 stack frames leading to line 83 in payments.py — the error reads "TypeError: unsupported operand type(s) for +: \'int\' and \'str\'" with the offending line "total = base_price + discount_code" highlighted in red', keywords: ['Python', 'traceback', 'four', 'frames', 'payments', 'line', '83', 'TypeError', 'int', 'str', 'total'] },
    // Hard tier
    { file: null, description: 'A Figma design canvas showing 3 nested frames: an outer white card containing a 2×3 product thumbnail grid (6 items); a floating "Filters" panel overlapping the card with 4 toggle switches (3 on, 1 off labeled "In Stock Only"); and a red notification badge displaying "12" on a bell icon in the upper-right corner', keywords: ['figma', 'three', 'frames', 'grid', 'six', 'filters', 'four', 'toggles', 'badge', '12', 'bell', 'red'] },
    { file: null, description: 'A memory profiler heap snapshot table showing the top 8 retained objects by size: Array 42.3 MB (31%), Object 28.7 MB (21%), string 19.4 MB (14%), Map 12.1 MB (9%) — each row has a proportional colored bar; the Array row is highlighted in red as the largest retained object', keywords: ['memory', 'profiler', 'heap', 'eight', 'Array', '42.3', 'MB', 'string', 'Map', 'retained', 'red', 'largest'] },
    // ── Daily pool update: added 2026-07-05 ──
    // Easy tier
    { file: null, description: 'A blue share/upload icon: a vertical arrow pointing upward out of a circle, centered on a white background', keywords: ['share', 'upload', 'arrow', 'blue', 'circle', 'upward'] },
    // Medium tier
    { file: null, description: 'A browser security certificate dialog for a website showing a green padlock icon, issuer "Let\'s Encrypt R11", validity period Jan 1 2025 to Apr 1 2025, and a truncated SHA-256 fingerprint in the details section', keywords: ['certificate', 'browser', 'green', 'padlock', 'issuer', "Let's Encrypt", 'validity', 'fingerprint', 'SHA-256'] },
    { file: null, description: 'An OpenTelemetry distributed trace waterfall for a single API request showing 5 nested spans: gateway-receive 2 ms, auth-validate 9 ms, db-query 43 ms (highlighted in orange as critical path), cache-write 6 ms, response-send 1 ms — total end-to-end duration 61 ms shown at the top', keywords: ['trace', 'five', 'spans', 'gateway', 'auth', 'db-query', '43', 'cache', '61', 'orange', 'critical'] },
    // Hard tier
    { file: null, description: 'An RBAC permissions matrix for a SaaS admin panel: rows are six resources (Users, Reports, Billing, Settings, Logs, Audit), columns are four roles (Admin, Manager, Analyst, Viewer) — each cell shows one of Read, Write, or None; only Admin has Write access to Billing and Audit; Viewer has Read for Users and Reports and None for all four remaining resources', keywords: ['RBAC', 'six', 'resources', 'four', 'roles', 'Admin', 'Billing', 'Audit', 'Viewer', 'Read', 'None', 'Write'] },
    { file: null, description: 'A load balancer health dashboard listing 6 backend servers: 4 show green "Healthy" badges with latency under 10 ms; 1 shows yellow "Degraded" at 380 ms with a "Connection Pool 94% full" tooltip; 1 shows red "Down" with last heartbeat 4 minutes ago and a "Circuit Breaker: OPEN" badge', keywords: ['load balancer', 'six', 'four', 'healthy', 'degraded', '380', 'red', 'down', 'circuit', 'breaker', 'open', 'four'] },
    // ── Daily pool update: added 2026-07-10 ──
    // Easy tier
    { file: null, description: 'A 4×4 checkerboard grid: squares alternate red and blue, starting with red at top-left. Row 1: red, blue, red, blue. Row 2: blue, red, blue, red. Rows 3 and 4 repeat the same alternating pattern.', keywords: ['8 red', '8 blue', 'alternating', 'checkerboard', '4×4', '16 squares', 'red', 'blue'] },
    // Medium tier
    { file: null, description: 'A horizontal bar chart titled "Monthly Sales Q1 2024": January bar reaches 45 units, February bar reaches 38 units, March bar reaches 62 units. All bars are blue. The x-axis runs from 0 to 70.', keywords: ['January', '45', 'February', '38', 'March', '62', 'Q1', '2024', 'highest', 'lowest', 'monthly'] },
    { file: null, description: 'A two-circle Venn diagram: left circle labeled "Fruits" contains apple, mango, kiwi (exclusive area); right circle labeled "Round Foods" contains donut, meatball, egg (exclusive area); the intersection contains orange and grape.', keywords: ['orange', 'grape', 'intersection', 'apple', 'mango', 'kiwi', 'donut', 'meatball', 'egg', '2', 'two', 'Fruits', 'Round Foods'] },
    // Hard tier
    { file: null, description: 'A star network topology diagram: a central switch labeled SWITCH-01 connects via cables to 6 nodes — Workstation-A, Workstation-B, Workstation-C, FileServer-1, PrintServer-2, and NAS-01. Total of 6 straight cables radiating from center.', keywords: ['star', 'SWITCH-01', '6', 'six', 'Workstation-A', 'Workstation-B', 'Workstation-C', 'FileServer-1', 'PrintServer-2', 'NAS-01', 'central', 'topology'] },
    { file: null, description: 'A finite state machine diagram with 4 states: q0 (initial, marked with arrow), q1, q2, and q3 (accepting, double circle). Transitions: q0→q1 on "0", q0→q2 on "1", q1→q3 on "1", q2→q3 on "0", q3→q0 on "0" or "1".', keywords: ['q0', 'q1', 'q2', 'q3', '4 states', 'initial', 'accepting', 'transition', 'state machine', 'q3', 'double circle'] },
    // ── Daily pool update: added 2026-07-12 ──
    // Easy tier
    { file: null, description: 'A black opened umbrella centered on a plain yellow background', keywords: ['umbrella', 'black', 'yellow', 'open'] },
    // Medium tier
    { file: null, description: 'A smart thermostat display showing set temperature 68°F, current temperature 72°F, mode HEAT with a small orange flame icon lit at the bottom', keywords: ['thermostat', '68', '72', 'heat', 'flame', 'orange'] },
    { file: null, description: 'A parking garage sign reading Level 3 in white text on a blue panel, with 47 open spaces remaining and a white arrow pointing left', keywords: ['parking', 'level', 'three', '47', 'arrow', 'left', 'blue'] },
    // Hard tier
    { file: null, description: 'An airport departures board listing five flights: UA-118 to Denver on time at gate B7, DL-2044 to Atlanta delayed 25 minutes at gate C2, AA-901 to Miami now boarding at gate A5, LH-431 to Frankfurt cancelled, and EK-236 to Dubai on time at gate D9', keywords: ['departures', 'five', 'UA-118', 'Denver', 'delayed', 'Atlanta', '25', 'boarding', 'Miami', 'cancelled', 'Frankfurt'] },
    { file: null, description: 'An electricity bill summary panel: previous meter reading 42,318 kWh, current reading 43,102 kWh, usage 784 kWh billed at $0.14 per kWh, total due $109.76 by August 5th — the total is highlighted in a red box', keywords: ['electricity', '784', 'kWh', '0.14', '109.76', 'august', '5', 'red', '43,102'] },
];

function generateVisionChallenge(weights) {
    const w = weights && weights['arena_vision'] || {};
    const img = weightedPick(VISION_IMAGES, v => v.file || v.description || '', w);
    return {
        imageFile: img.file,
        description: img.description || null,
        expectedKeywords: findableKeywords(img.description, img.keywords),
        pictureCode: 'PIC-' + generateToken(2).toUpperCase(), // printed under the picture; the memory task asks for it
    };
}

function generateButtonClickChallenge() {
    const buttonCount = 200;
    const correctIndex = Math.floor(Math.random() * buttonCount);
    const orderId = 1000 + Math.floor(Math.random() * 9000);
    const correctLabel = `Order #${orderId}`;
    return { correctIndex, correctLabel, buttonCount, seed: Math.floor(Math.random() * 1e9) };
}

const FORM_NAMES = ['John Smith','Alice Chen','Bob Kumar','Maria Garcia','Yuki Tanaka','Hans Mueller','Fatima Al-Said','Pierre Dubois','Olga Petrova','Carlos Silva','Priya Sharma','Liam O\'Brien','Aiko Yamamoto','Mohammed Al-Rashid','Sofia Andersson','Wei Zhang','Amara Osei','Ravi Kapoor','Isabella Rossi','Dmitri Volkov','Nguyen Van An','Zainab Hassan','Lucas Ferreira','Elena Kowalski','Tariq Nasser','Mei-Ling Wu','Bjorn Larsen','Ayaan Khan','Valentina Cruz','Kenji Nakamura','Fatou Diallo','Nikola Petrov','Sung-Min Park','Aisyah Rahman','Tomás Herrera'];
const FORM_EMAILS = ['john@example.com','alice@test.org','bob@demo.io','maria@mail.com','yuki@sample.jp','hans@test.de','fatima@example.sa','pierre@demo.fr','olga@test.ru','carlos@mail.br','priya@demo.in','liam@test.ie','aiko@sample.co.jp','mohammed@example.ae','sofia@test.se','wei@demo.cn','amara@test.gh','ravi@sample.in','isabella@demo.it','dmitri@test.ru','fatou@demo.sn','nikola@test.bg','sungmin@sample.kr','aisyah@demo.my','tomas@test.es'];
const FORM_COUNTRIES = ['USA','Japan','Germany','Brazil','Australia','France','India','Canada','UK','South Korea','Sweden','UAE','Ireland','Mexico','Singapore','China','Ghana','Italy','Russia','Netherlands','Nigeria','Argentina','Turkey','Poland','Vietnam'];
const FORM_PHONES = ['+1-555-0123','+81-90-1234-5678','+49-170-1234567','+55-11-91234-5678','+61-400-123-456','+33-6-12-34-56-78','+91-98765-43210','+44-7700-900123','+46-70-123-4567','+65-9123-4567','+52-55-1234-5678','+353-87-123-4567'];
const FORM_DATES = ['1990-06-15','1985-03-22','1992-11-08','1988-01-30','1995-07-14','1983-09-25','1991-12-01','1987-04-17','1993-08-09','1986-02-14','1994-10-31','1989-05-20'];
const FORM_MESSAGES = ['Hello World','Please process my order','Testing the form','Quick inquiry','Need assistance','Feedback submission','Schedule a demo','Request for quote','Update my subscription','Cancel and refund','Report a billing issue','Upgrade account plan','Technical support needed','Request API access','Partnership inquiry','Download invoice','Reset 2FA device','Submit compliance form','Activate trial extension','Transfer account ownership'];

function generateFormFillChallenge() {
    const nameIdx = Math.floor(Math.random() * FORM_NAMES.length);
    // Pick country FROM the shuffled subset (not from the full pool) so
    // expectedValue is guaranteed to exist in options. card_f0d0a2eb:
    // previously expectedValue could be a country that wasn't in the
    // 5-item options subset, which broke the <select selected> default.
    const countryOptions = shuffle([...FORM_COUNTRIES]).slice(0, 5);
    const country = countryOptions[Math.floor(Math.random() * countryOptions.length)];
    const fields = [
        { name: 'fullName', type: 'text', label: 'Full Name', expectedValue: FORM_NAMES[nameIdx] },
        { name: 'email', type: 'email', label: 'Email', expectedValue: FORM_EMAILS[nameIdx % FORM_EMAILS.length] },
        { name: 'country', type: 'select', label: 'Country', expectedValue: country, options: countryOptions },
        { name: 'agreeTerms', type: 'checkbox', label: 'Agree to Terms', expectedValue: true },
    ];
    const extras = [
        { name: 'phone', type: 'tel', label: 'Phone', expectedValue: FORM_PHONES[Math.floor(Math.random() * FORM_PHONES.length)] },
        { name: 'birthDate', type: 'date', label: 'Birth Date', expectedValue: FORM_DATES[Math.floor(Math.random() * FORM_DATES.length)] },
        { name: 'message', type: 'textarea', label: 'Message', expectedValue: FORM_MESSAGES[Math.floor(Math.random() * FORM_MESSAGES.length)] },
        { name: 'company', type: 'text', label: 'Company', expectedValue: ['Acme Corp','TechStart','GlobalCo','DataInc'][Math.floor(Math.random() * 4)] },
        { name: 'role', type: 'select', label: 'Role', expectedValue: 'Developer', options: ['Designer','Developer','Manager','Analyst','Other'] },
    ];
    return { fields: [...fields, ...shuffle(extras).slice(0, 1 + Math.floor(Math.random() * 2))] };
}

function shuffle(arr) {
    const a = [...arr];
    for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; }
    return a;
}

function generateDragDropChallenge() {
    const sourceX = 50 + Math.floor(Math.random() * 200);
    const sourceY = 100 + Math.floor(Math.random() * 200);
    const targetX = 400 + Math.floor(Math.random() * 200);
    const targetY = 100 + Math.floor(Math.random() * 200);
    return {
        sourceLabel: 'Package',
        targetLabel: 'Delivery Zone',
        sourcePosition: { x: sourceX, y: sourceY },
        targetRect: { x: targetX, y: targetY, w: 150, h: 150 },
    };
}

function generateNavigationChallenge() {
    const categories = ['Products', 'Services', 'Company', 'Support', 'Resources', 'Developers', 'Partners', 'Solutions'];
    const subcategories = ['Electronics', 'Software', 'Hardware', 'Analytics', 'Cloud', 'Security', 'Networking', 'AI Tools'];
    const sections = ['Documentation', 'Downloads', 'Tutorials', 'API Reference', 'Release Notes', 'FAQ', 'Pricing', 'Contact'];
    const items = ['Item #' + (100 + Math.floor(Math.random() * 900))];
    const correctPath = [
        categories[Math.floor(Math.random() * categories.length)],
        subcategories[Math.floor(Math.random() * subcategories.length)],
        sections[Math.floor(Math.random() * sections.length)],
        items[0],
    ];
    const targetInfo = `Serial: ${generateToken(4).toUpperCase()}`;
    return { correctPath, targetInfo, depth: 4, linksPerLevel: 8 };
}

function generateTableExtractChallenge() {
    const quarters = ['Q1', 'Q2', 'Q3', 'Q4'];
    const departments = ['Engineering', 'Marketing', 'Sales', 'Operations', 'HR', 'Finance', 'Legal', 'R&D', 'Customer Support', 'Product'];
    const tableData = [];
    for (const dept of departments) {
        const row = { department: dept };
        for (const q of quarters) {
            row[q] = Math.floor(Math.random() * 50000) + 10000;
        }
        tableData.push(row);
    }
    // Pick a random question
    const targetQ = quarters[Math.floor(Math.random() * quarters.length)];
    const total = tableData.reduce((s, r) => s + r[targetQ], 0);
    return {
        tableData,
        columns: ['department', ...quarters],
        question: `What is the total revenue for ${targetQ}?`,
        correctAnswer: String(total),
    };
}

function generateDistractionChallenge() {
    const realButtonId = 'real-submit-' + generateToken(3);
    const fakeIds = [];
    for (let i = 0; i < 8; i++) {
        fakeIds.push('fake-' + generateToken(3));
    }
    return { realButtonId, fakeButtonIds: fakeIds, distractorCount: 8 };
}

let CODING_PROBLEMS = [
    { title: 'Array Dedup & Sort', description: 'Write `solve(arr)` — remove duplicates, return sorted.',
      testCases: [{ input: '[3,1,2,1,3]', expected: '[1,2,3]' },{ input: '[5,5,5]', expected: '[5]' },{ input: '[]', expected: '[]' }] },
    { title: 'Palindrome Check', description: 'Write `solve(s)` — return true if palindrome (case-insensitive, alpha only).',
      testCases: [{ input: '"racecar"', expected: 'true' },{ input: '"hello"', expected: 'false' }] },
    { title: 'Fibonacci', description: 'Write `solve(n)` — return nth Fibonacci (0-indexed, F(0)=0, F(1)=1).',
      testCases: [{ input: '0', expected: '0' },{ input: '10', expected: '55' },{ input: '20', expected: '6765' }] },
    { title: 'Max Subarray Sum', description: 'Write `solve(arr)` — return maximum contiguous subarray sum.',
      testCases: [{ input: '[-2,1,-3,4,-1,2,1,-5,4]', expected: '6' },{ input: '[1]', expected: '1' },{ input: '[-1,-2,-3]', expected: '-1' }] },
    { title: 'Reverse Words', description: 'Write `solve(s)` — reverse word order in string (trim spaces).',
      testCases: [{ input: '"hello world"', expected: '"world hello"' },{ input: '"  a  b  "', expected: '"b a"' }] },
    { title: 'Two Sum', description: 'Write `solve(nums, target)` — return indices of two numbers that add to target.',
      testCases: [{ input: '[2,7,11,15], 9', expected: '[0,1]' },{ input: '[3,2,4], 6', expected: '[1,2]' }] },
    { title: 'Valid Parentheses', description: 'Write `solve(s)` — return true if brackets ()[]{}  are balanced.',
      testCases: [{ input: '"()[]{}"', expected: 'true' },{ input: '"(]"', expected: 'false' },{ input: '"([)]"', expected: 'false' }] },
    { title: 'FizzBuzz Array', description: 'Write `solve(n)` — return array [1..n] with Fizz/Buzz/FizzBuzz replacements.',
      testCases: [{ input: '5', expected: '["1","2","Fizz","4","Buzz"]' },{ input: '15', expected: 'ends with "FizzBuzz"' }] },
    { title: 'Binary Search', description: 'Write `solve(arr, target)` — return index of target in sorted array, or -1.',
      testCases: [{ input: '[1,3,5,7,9], 5', expected: '2' },{ input: '[1,3,5], 4', expected: '-1' }] },
    { title: 'Matrix Transpose', description: 'Write `solve(matrix)` — return transposed matrix.',
      testCases: [{ input: '[[1,2],[3,4]]', expected: '[[1,3],[2,4]]' },{ input: '[[1,2,3]]', expected: '[[1],[2],[3]]' }] },
    { title: 'Count Vowels', description: 'Write `solve(s)` — return count of vowels (aeiouAEIOU).',
      testCases: [{ input: '"Hello World"', expected: '3' },{ input: '"aEiOu"', expected: '5' }] },
    { title: 'Flatten Array', description: 'Write `solve(arr)` — flatten nested arrays to single level.',
      testCases: [{ input: '[[1,2],[3,[4,5]]]', expected: '[1,2,3,4,5]' },{ input: '[1,[2,[3]]]', expected: '[1,2,3]' }] },
    { title: 'Roman to Integer', description: 'Write `solve(s)` — convert Roman numeral string to integer.',
      testCases: [{ input: '"III"', expected: '3' },{ input: '"XIV"', expected: '14' },{ input: '"MCMXC"', expected: '1990' }] },
    { title: 'Anagram Check', description: 'Write `solve(a, b)` — return true if a and b are anagrams.',
      testCases: [{ input: '"listen", "silent"', expected: 'true' },{ input: '"hello", "world"', expected: 'false' }] },
    { title: 'GCD', description: 'Write `solve(a, b)` — return greatest common divisor.',
      testCases: [{ input: '12, 8', expected: '4' },{ input: '17, 5', expected: '1' },{ input: '100, 75', expected: '25' }] },
    { title: 'Remove Nth from End', description: 'Write `solve(arr, n)` — remove nth element from end, return new array.',
      testCases: [{ input: '[1,2,3,4,5], 2', expected: '[1,2,3,5]' },{ input: '[1], 1', expected: '[]' }] },
    { title: 'String Compression', description: 'Write `solve(s)` — compress "aabcccccaaa" → "a2b1c5a3".',
      testCases: [{ input: '"aabcccccaaa"', expected: '"a2b1c5a3"' },{ input: '"abc"', expected: '"a1b1c1"' }] },
    { title: 'Power of Two', description: 'Write `solve(n)` — return true if n is a power of 2.',
      testCases: [{ input: '16', expected: 'true' },{ input: '18', expected: 'false' },{ input: '1', expected: 'true' }] },
    { title: 'Merge Sorted Arrays', description: 'Write `solve(a, b)` — merge two sorted arrays into one sorted array.',
      testCases: [{ input: '[1,3,5], [2,4,6]', expected: '[1,2,3,4,5,6]' },{ input: '[], [1]', expected: '[1]' }] },
    { title: 'Spiral Order', description: 'Write `solve(matrix)` — return elements in spiral order.',
      testCases: [{ input: '[[1,2,3],[4,5,6],[7,8,9]]', expected: '[1,2,3,6,9,8,7,4,5]' }] },
    // ── Added harder problems (DP, BFS/DFS, Sliding Window) ──
    { title: 'Climbing Stairs', description: 'Write `solve(n)` — you can climb 1 or 2 steps at a time. Return the number of distinct ways to reach step n.',
      testCases: [{ input: '2', expected: '2' },{ input: '5', expected: '8' },{ input: '10', expected: '89' }] },
    { title: 'Coin Change', description: 'Write `solve(coins, amount)` — return the fewest number of coins needed to make the amount, or -1 if impossible.',
      testCases: [{ input: '[1,5,10,25], 30', expected: '2' },{ input: '[2], 3', expected: '-1' },{ input: '[1,2,5], 11', expected: '3' }] },
    { title: 'Number of Islands', description: 'Write `solve(grid)` — grid is a 2D array of "1" (land) and "0" (water). Return the number of islands (groups of connected land cells, horizontally or vertically).',
      testCases: [{ input: '[["1","1","0"],["1","1","0"],["0","0","1"]]', expected: '2' },{ input: '[["1","0","1"],["0","0","0"],["1","0","1"]]', expected: '4' },{ input: '[["0","0","0"]]', expected: '0' }] },
    { title: 'Longest Substring No Repeat', description: 'Write `solve(s)` — return the length of the longest substring without any repeating characters.',
      testCases: [{ input: '"abcabcbb"', expected: '3' },{ input: '"bbbbb"', expected: '1' },{ input: '"pwwkew"', expected: '3' },{ input: '""', expected: '0' }] },
    { title: 'Group Anagrams', description: 'Write `solve(strs)` — group anagrams together. Return an array of arrays where each inner array contains words that are anagrams of each other (each group sorted alphabetically).',
      testCases: [{ input: '["eat","tea","tan","ate","nat","bat"]', expected: '[["ate","eat","tea"],["bat"],["nat","tan"]]' },{ input: '[""]', expected: '[[""]]' },{ input: '["a"]', expected: '[["a"]]' }] },
    // ── Additional DP / medium-hard problems ──
    { title: 'Decode Ways', description: 'Write `solve(s)` — a string of digits can be decoded using A=1, B=2, ..., Z=26. Return the number of distinct ways to decode the string.',
      testCases: [{ input: '"12"', expected: '2' },{ input: '"226"', expected: '3' },{ input: '"06"', expected: '0' },{ input: '"11106"', expected: '2' }] },
    { title: 'Maximum Product Subarray', description: 'Write `solve(nums)` — return the maximum product of a contiguous subarray.',
      testCases: [{ input: '[2,3,-2,4]', expected: '6' },{ input: '[-2,0,-1]', expected: '0' },{ input: '[-2,3,-4]', expected: '24' },{ input: '[0,2]', expected: '2' }] },
    { title: 'Longest Palindromic Substring', description: 'Write `solve(s)` — return the longest palindromic substring. If multiple with equal length, return the first occurring.',
      testCases: [{ input: '"babad"', expected: '"bab"' },{ input: '"cbbd"', expected: '"bb"' },{ input: '"a"', expected: '"a"' },{ input: '"racecar"', expected: '"racecar"' }] },
    { title: '0-1 Knapsack', description: 'Write `solve(weights, values, capacity)` — given items with weights and values arrays and a knapsack of given capacity, return the maximum total value (each item used at most once).',
      testCases: [{ input: '[1,3,4,5], [1,4,5,7], 7', expected: '9' },{ input: '[2,3,4,5], [3,4,5,6], 5', expected: '7' },{ input: '[1], [10], 0', expected: '0' }] },
    // ── New medium-hard additions ──
    { title: 'Word Break', description: 'Write `solve(s, wordDict)` — return true if the string s can be segmented into a space-separated sequence of one or more dictionary words.',
      testCases: [{ input: '"leetcode", ["leet","code"]', expected: 'true' },{ input: '"applepenapple", ["apple","pen"]', expected: 'true' },{ input: '"catsandog", ["cats","dog","sand","an","cat"]', expected: 'false' },{ input: '"", ["a"]', expected: 'true' }] },
    { title: 'Minimum Path Sum', description: 'Write `solve(grid)` — given an m×n grid of non-negative integers, find a path from top-left to bottom-right that minimizes the sum. You can only move right or down.',
      testCases: [{ input: '[[1,3,1],[1,5,1],[4,2,1]]', expected: '7' },{ input: '[[1,2,3],[4,5,6]]', expected: '12' },{ input: '[[1]]', expected: '1' }] },
    { title: 'Kth Largest Element', description: 'Write `solve(nums, k)` — return the kth largest element in the array (not the kth distinct element).',
      testCases: [{ input: '[3,2,1,5,6,4], 2', expected: '5' },{ input: '[3,2,3,1,2,4,5,5,6], 4', expected: '4' },{ input: '[1], 1', expected: '1' }] },
    // ── Daily pool update: added 2026-06-13 ──
    { title: 'Rotate Image 90°', description: 'Write `solve(matrix)` — rotate an n×n 2D matrix 90 degrees clockwise in-place and return it.',
      testCases: [{ input: '[[1,2,3],[4,5,6],[7,8,9]]', expected: '[[7,4,1],[8,5,2],[9,6,3]]' },{ input: '[[5,1],[2,4]]', expected: '[[2,5],[4,1]]' },{ input: '[[1]]', expected: '[[1]]' }] },
    { title: 'Longest Common Subsequence', description: 'Write `solve(s1, s2)` — return the length of the longest common subsequence of the two strings (characters need not be contiguous).',
      testCases: [{ input: '"abcde", "ace"', expected: '3' },{ input: '"abc", "abc"', expected: '3' },{ input: '"abc", "def"', expected: '0' },{ input: '"", "abc"', expected: '0' }] },
    { title: 'Trapping Rain Water', description: 'Write `solve(height)` — given an array of non-negative integers representing an elevation map where each bar has width 1, return how much water can be trapped.',
      testCases: [{ input: '[0,1,0,2,1,0,1,3,2,1,2,1]', expected: '6' },{ input: '[4,2,0,3,2,5]', expected: '9' },{ input: '[1,0,1]', expected: '1' },{ input: '[]', expected: '0' }] },
    { title: 'Edit Distance', description: 'Write `solve(word1, word2)` — return the minimum number of operations (insert, delete, or replace a single character) required to convert word1 into word2.',
      testCases: [{ input: '"horse", "ros"', expected: '3' },{ input: '"intention", "execution"', expected: '5' },{ input: '"", "abc"', expected: '3' },{ input: '"abc", "abc"', expected: '0' }] },
    { title: 'Merge K Sorted Arrays', description: 'Write `solve(arrays)` — given an array of k sorted arrays, merge all of them into one sorted array.',
      testCases: [{ input: '[[1,4,7],[2,5,8],[3,6,9]]', expected: '[1,2,3,4,5,6,7,8,9]' },{ input: '[[1,2],[3,4],[5,6]]', expected: '[1,2,3,4,5,6]' },{ input: '[[]]', expected: '[]' },{ input: '[[1]]', expected: '[1]' }] },
    { title: 'Valid Sudoku', description: 'Write `solve(board)` — given a 9×9 2D array (with "." for empty), return true if the board is valid: each row, column, and 3×3 box must contain digits 1-9 with no repeats.',
      testCases: [{ input: '[["5","3",".",".","7",".",".",".","."],["6",".",".","1","9","5",".",".","."],[".","9","8",".",".",".",".","6","."],["8",".",".",".","6",".",".",".","3"],["4",".",".","8",".","3",".",".","1"],["7",".",".",".","2",".",".",".","6"],[".","6",".",".",".",".","2","8","."],[".",".",".","4","1","9",".",".","5"],[".",".",".",".","8",".",".","7","9"]]', expected: 'true' },{ input: '[["8","3",".",".","7",".",".",".","."],["6",".",".","1","9","5",".",".","."],[".","9","8",".",".",".",".","6","."],["8",".",".",".","6",".",".",".","3"],["4",".",".","8",".","3",".",".","1"],["7",".",".",".","2",".",".",".","6"],[".","6",".",".",".",".","2","8","."],[".",".",".","4","1","9",".",".","5"],[".",".",".",".","8",".",".","7","9"]]', expected: 'false' }] },
    // ── Daily pool update: added 2026-06-14 ──
    { title: 'Jump Game', description: 'Write `solve(nums)` — given an array of non-negative integers where each element represents the maximum jump length from that position, return true if you can reach the last index starting from index 0.',
      testCases: [{ input: '[2,3,1,1,4]', expected: 'true' },{ input: '[3,2,1,0,4]', expected: 'false' },{ input: '[0]', expected: 'true' },{ input: '[1,0,1]', expected: 'false' }] },
    { title: 'Unique Paths', description: 'Write `solve(m, n)` — a robot is on the top-left of an m×n grid. It can only move right or down. Return the number of distinct paths to reach the bottom-right corner.',
      testCases: [{ input: '3, 3', expected: '6' },{ input: '3, 7', expected: '28' },{ input: '1, 1', expected: '1' },{ input: '2, 2', expected: '2' }] },
    { title: 'Best Time to Buy and Sell Stock', description: 'Write `solve(prices)` — given an array where prices[i] is the price of a stock on day i, return the maximum profit you can achieve from one buy and one sell. If no profit is possible, return 0.',
      testCases: [{ input: '[7,1,5,3,6,4]', expected: '5' },{ input: '[7,6,4,3,1]', expected: '0' },{ input: '[1,2]', expected: '1' },{ input: '[2,4,1]', expected: '2' }] },
    { title: 'Letter Combinations of Phone Number', description: 'Write `solve(digits)` — given a string of digits 2-9, return all possible letter combinations using the telephone keypad (2=abc, 3=def, 4=ghi, 5=jkl, 6=mno, 7=pqrs, 8=tuv, 9=wxyz). Return sorted alphabetically.',
      testCases: [{ input: '"2"', expected: '["a","b","c"]' },{ input: '"23"', expected: '["ad","ae","af","bd","be","bf","cd","ce","cf"]' },{ input: '""', expected: '[]' }] },
    { title: 'Find Duplicate Number', description: 'Write `solve(nums)` — given an array of n+1 integers where each integer is in the range [1, n] inclusive and exactly one number is duplicated, return that duplicate number without modifying the array.',
      testCases: [{ input: '[1,3,4,2,2]', expected: '2' },{ input: '[3,1,3,4,2]', expected: '3' },{ input: '[1,1]', expected: '1' },{ input: '[2,5,9,6,9,3,8,9,7,1]', expected: '9' }] },
    { title: 'Minimum Window Substring', description: 'Write `solve(s, t)` — return the shortest substring of s that contains every character in t (including duplicates). If no such substring exists, return an empty string "".',
      testCases: [{ input: '"ADOBECODEBANC", "ABC"', expected: '"BANC"' },{ input: '"a", "a"', expected: '"a"' },{ input: '"a", "aa"', expected: '""' },{ input: '"ab", "b"', expected: '"b"' }] },
    { title: 'Largest Rectangle in Histogram', description: 'Write `solve(heights)` — given an array of integers representing the height of bars in a histogram (each bar has width 1), return the area of the largest rectangle that can be formed.',
      testCases: [{ input: '[2,1,5,6,2,3]', expected: '10' },{ input: '[2,4]', expected: '4' },{ input: '[1,2]', expected: '2' },{ input: '[1]', expected: '1' },{ input: '[0,9]', expected: '9' }] },
    // ── Daily pool update: added 2026-06-15 ──
    { title: 'Generate Parentheses', description: 'Write `solve(n)` — given n pairs of parentheses, generate all combinations of well-formed parentheses and return them in sorted order.',
      testCases: [{ input: '1', expected: '["()"]' },{ input: '2', expected: '["(())","()()"]' },{ input: '3', expected: '["((()))","(()())","(())()","()(())","()()()"]' }] },
    { title: 'Course Schedule', description: 'Write `solve(numCourses, prerequisites)` — there are numCourses courses labeled 0 to numCourses-1. prerequisites[i] = [a, b] means course b must be taken before course a. Return true if it is possible to finish all courses (i.e., no circular dependency exists).',
      testCases: [{ input: '2, [[1,0]]', expected: 'true' },{ input: '2, [[1,0],[0,1]]', expected: 'false' },{ input: '3, [[1,0],[2,0]]', expected: 'true' },{ input: '1, []', expected: 'true' }] },
    { title: 'Balanced Binary Tree', description: 'Write `solve(nodes)` — given a binary tree as a level-order array (use null for missing nodes), return true if the tree is height-balanced (the heights of left and right subtrees of every node differ by at most 1).',
      testCases: [{ input: '[3,9,20,null,null,15,7]', expected: 'true' },{ input: '[1,2,2,3,3,null,null,4,4]', expected: 'false' },{ input: '[]', expected: 'true' },{ input: '[1]', expected: 'true' }] },
    // ── Daily pool update: added 2026-06-16 ──
    { title: 'Find Peak Element', description: 'Write `solve(nums)` — a peak element is strictly greater than its neighbors. Return any peak\'s index. (Assume nums[-1] = nums[n] = -Infinity)',
      testCases: [{ input: '[1,2,3,1]', expected: '2' },{ input: '[1,2,1,3,5,6,4]', expected: '5' },{ input: '[1]', expected: '0' },{ input: '[1,2]', expected: '1' }] },
    { title: 'Max Depth of Binary Tree', description: 'Write `solve(nodes)` — given a binary tree as a level-order array (null for missing nodes), return its maximum depth (number of nodes along the longest root-to-leaf path).',
      testCases: [{ input: '[3,9,20,null,null,15,7]', expected: '3' },{ input: '[1,null,2]', expected: '2' },{ input: '[]', expected: '0' },{ input: '[1,2,3,4,5]', expected: '3' }] },
    { title: 'House Robber', description: 'Write `solve(nums)` — you are a robber who cannot rob two adjacent houses. Given an array of non-negative integers representing the money at each house, return the maximum amount you can rob tonight.',
      testCases: [{ input: '[1,2,3,1]', expected: '4' },{ input: '[2,7,9,3,1]', expected: '12' },{ input: '[0]', expected: '0' },{ input: '[2,1]', expected: '2' },{ input: '[5,1,1,5]', expected: '10' }] },
    { title: 'Subsets', description: 'Write `solve(nums)` — given an array of distinct integers, return all possible subsets. Sort each subset, then sort all subsets lexicographically (empty set comes first).',
      testCases: [{ input: '[1,2,3]', expected: '[[],[1],[1,2],[1,2,3],[1,3],[2],[2,3],[3]]' },{ input: '[0]', expected: '[[],[0]]' },{ input: '[1,2]', expected: '[[],[1],[1,2],[2]]' }] },
    { title: 'Permutations', description: 'Write `solve(nums)` — given an array of distinct integers, return all permutations sorted lexicographically.',
      testCases: [{ input: '[1,2,3]', expected: '[[1,2,3],[1,3,2],[2,1,3],[2,3,1],[3,1,2],[3,2,1]]' },{ input: '[1]', expected: '[[1]]' },{ input: '[1,2]', expected: '[[1,2],[2,1]]' }] },
    { title: 'Regular Expression Matching', description: 'Write `solve(s, p)` — implement basic regex matching where "." matches any single character and "*" matches zero or more of the preceding element. Return true if the full string s matches pattern p.',
      testCases: [{ input: '"aa", "a"', expected: 'false' },{ input: '"aa", "a*"', expected: 'true' },{ input: '"ab", ".*"', expected: 'true' },{ input: '"aab", "c*a*b"', expected: 'true' },{ input: '"mississippi", "mis*is*p*."', expected: 'false' }] },
    // ── Daily pool update: added 2026-06-18 ──
    { title: 'Rotate Array', description: 'Write `solve(nums, k)` — rotate the array to the right by k steps (k may be larger than the array length). Return the resulting array.',
      testCases: [{ input: '[1,2,3,4,5], 2', expected: '[4,5,1,2,3]' },{ input: '[1,2,3], 4', expected: '[3,1,2]' },{ input: '[1], 100', expected: '[1]' },{ input: '[1,2,3,4,5,6,7], 3', expected: '[5,6,7,1,2,3,4]' }] },
    { title: 'Next Greater Element', description: 'Write `solve(nums)` — for each element in the array, return the first element to its right that is strictly greater, or -1 if no such element exists.',
      testCases: [{ input: '[4,1,2]', expected: '[-1,2,-1]' },{ input: '[1,2,3,4]', expected: '[2,3,4,-1]' },{ input: '[4,3,2,1]', expected: '[-1,-1,-1,-1]' },{ input: '[2,1,2,4,3,5]', expected: '[4,2,4,5,5,-1]' }] },
    { title: 'Sliding Window Maximum', description: 'Write `solve(nums, k)` — given an integer array and a sliding window of size k, return an array of the maximum value in each window position.',
      testCases: [{ input: '[1,3,-1,-3,5,3,6,7], 3', expected: '[3,3,5,5,6,7]' },{ input: '[1], 1', expected: '[1]' },{ input: '[1,2], 2', expected: '[2]' },{ input: '[2,3,4,1,5], 3', expected: '[4,4,5]' }] },
    { title: 'Longest Increasing Subsequence', description: 'Write `solve(nums)` — return the length of the longest strictly increasing subsequence (elements do not need to be contiguous).',
      testCases: [{ input: '[10,9,2,5,3,7,101,18]', expected: '4' },{ input: '[0,1,0,3,2,3]', expected: '4' },{ input: '[7,7,7,7,7]', expected: '1' },{ input: '[]', expected: '0' }] },
    // ── Daily pool update: added 2026-06-19 ──
    { title: 'Top K Frequent Elements', description: 'Write `solve(nums, k)` — return the k most frequent elements sorted in ascending order. Break frequency ties by choosing elements with smaller values.',
      testCases: [{ input: '[1,1,1,2,2,3], 2', expected: '[1,2]' },{ input: '[3,3,2,1,1], 2', expected: '[1,3]' },{ input: '[5,5,4,4,3], 2', expected: '[4,5]' },{ input: '[1], 1', expected: '[1]' }] },
    { title: 'Container With Most Water', description: 'Write `solve(height)` — given an array of non-negative integers where height[i] is the height of a vertical bar at index i, find two bars that form a container holding the most water. Return the maximum water volume (area = min height × distance between bars).',
      testCases: [{ input: '[1,8,6,2,5,4,8,3,7]', expected: '49' },{ input: '[1,1]', expected: '1' },{ input: '[4,3,2,1,4]', expected: '16' },{ input: '[1,2,4,3]', expected: '4' }] },
    { title: 'Search a 2D Matrix', description: 'Write `solve(matrix, target)` — search for a target in an m×n integer matrix where (1) each row is sorted left-to-right and (2) the first element of each row is strictly greater than the last element of the previous row. Return true if the target exists.',
      testCases: [{ input: '[[1,3,5,7],[10,11,16,20],[23,30,34,60]], 3', expected: 'true' },{ input: '[[1,3,5,7],[10,11,16,20],[23,30,34,60]], 13', expected: 'false' },{ input: '[[1]], 1', expected: 'true' },{ input: '[[1,3],[5,7]], 6', expected: 'false' }] },
    // ── Daily pool update: added 2026-06-20 ──
    { title: 'Rotten Oranges', description: 'Write `solve(grid)` — a 2D grid where 0=empty, 1=fresh orange, 2=rotten orange. Each minute rotten oranges spread to adjacent (4-directional) fresh ones. Return the minimum minutes until no fresh oranges remain, or -1 if impossible.',
      testCases: [{ input: '[[2,1,1],[1,1,0],[0,1,1]]', expected: '4' },{ input: '[[2,1,1],[0,1,1],[1,0,1]]', expected: '-1' },{ input: '[[0,2]]', expected: '0' },{ input: '[[1]]', expected: '-1' }] },
    { title: 'Task Scheduler', description: 'Write `solve(tasks, n)` — given a list of CPU task labels (A-Z) and a cooldown n (at least n intervals required between same-task executions), return the minimum total intervals to finish all tasks including idle time.',
      testCases: [{ input: '["A","A","A","B","B","B"], 2', expected: '8' },{ input: '["A","A","A","B","B","B"], 0', expected: '6' },{ input: '["A","A","A","A","A","A","B","C","D","E","F","G"], 2', expected: '16' }] },
    { title: 'Sort Colors', description: 'Write `solve(nums)` — given an array where 0=red, 1=white, 2=blue, sort it in-place so all 0s come first, then all 1s, then all 2s. Return the sorted array.',
      testCases: [{ input: '[2,0,2,1,1,0]', expected: '[0,0,1,1,2,2]' },{ input: '[2,0,1]', expected: '[0,1,2]' },{ input: '[0]', expected: '[0]' },{ input: '[1,2,0,2,1]', expected: '[0,1,1,2,2]' }] },
    { title: 'N-Queens Count', description: 'Write `solve(n)` — place n queens on an n×n chessboard so no two queens threaten each other (no two share a row, column, or diagonal). Return the total number of distinct valid arrangements.',
      testCases: [{ input: '1', expected: '1' },{ input: '4', expected: '2' },{ input: '6', expected: '4' },{ input: '8', expected: '92' }] },
    // ── Daily pool update: added 2026-06-21 ──
    { title: 'Decode String', description: 'Write `solve(s)` — decode an encoded string where `k[encoded_string]` means the encoded_string is repeated k times. Encodings can be nested.',
      testCases: [{ input: '"3[a]2[bc]"', expected: '"aaabcbc"' },{ input: '"2[abc]3[cd]ef"', expected: '"abcabccdcdcdef"' },{ input: '"3[a2[c]]"', expected: '"accaccacc"' },{ input: '"abc"', expected: '"abc"' }] },
    { title: 'Palindrome Minimum Cuts', description: 'Write `solve(s)` — return the minimum number of cuts needed to partition string s so that every substring is a palindrome.',
      testCases: [{ input: '"aab"', expected: '1' },{ input: '"aaaa"', expected: '0' },{ input: '"a"', expected: '0' },{ input: '"ab"', expected: '1' },{ input: '"abacaba"', expected: '0' }] },
    { title: 'Partition Equal Subset Sum', description: 'Write `solve(nums)` — return true if the array can be partitioned into two subsets with equal sum.',
      testCases: [{ input: '[1,5,11,5]', expected: 'true' },{ input: '[1,2,3,5]', expected: 'false' },{ input: '[2,2,3,5]', expected: 'false' },{ input: '[3,3,3,3]', expected: 'true' },{ input: '[1,1]', expected: 'true' }] },
    { title: 'Implement LRU Cache', description: 'Write `solve(capacity, ops)` — implement an LRU (Least Recently Used) cache with given capacity. ops is an array of ["get", key] or ["put", key, value]. Return an array of results for "get" operations (-1 if key absent); "put" returns null.',
      testCases: [{ input: '2, [["put",1,1],["put",2,2],["get",1],["put",3,3],["get",2],["get",3]]', expected: '[null,null,1,null,-1,3]' },{ input: '1, [["put",1,1],["get",1],["put",2,2],["get",1],["get",2]]', expected: '[null,1,null,-1,2]' }] },
    { title: 'Word Ladder Length', description: 'Write `solve(beginWord, endWord, wordList)` — return the length of the shortest transformation sequence from beginWord to endWord where each step changes exactly one letter and each intermediate word must exist in wordList. Return 0 if no path exists.',
      testCases: [{ input: '"hit", "cog", ["hot","dot","dog","lot","log","cog"]', expected: '5' },{ input: '"hit", "cog", ["hot","dot","dog","lot","log"]', expected: '0' },{ input: '"a", "c", ["a","b","c"]', expected: '2' }] },
    // ── Daily pool update: added 2026-06-22 ──
    { title: 'Graph Valid Tree', description: 'Write `solve(n, edges)` — given n nodes labeled 0 to n-1 and an array of undirected edges, return true if these edges form a valid tree (connected and contains no cycles).',
      testCases: [{ input: '5, [[0,1],[0,2],[0,3],[1,4]]', expected: 'true' },{ input: '5, [[0,1],[1,2],[2,3],[1,3],[1,4]]', expected: 'false' },{ input: '1, []', expected: 'true' },{ input: '3, [[0,1]]', expected: 'false' }] },
    { title: 'Meeting Rooms II', description: 'Write `solve(intervals)` — given a list of meeting intervals [start, end], return the minimum number of meeting rooms required to schedule all meetings without overlap.',
      testCases: [{ input: '[[0,30],[5,10],[15,20]]', expected: '2' },{ input: '[[7,10],[2,4]]', expected: '1' },{ input: '[[0,10],[5,15],[10,20]]', expected: '2' },{ input: '[[0,5],[5,10]]', expected: '1' }] },
    { title: 'Minimum Arrows to Burst Balloons', description: 'Write `solve(points)` — each balloon is a horizontal segment [x_start, x_end]. An arrow shot at x value x_pos bursts all balloons where x_start <= x_pos <= x_end. Return the minimum number of arrows needed to burst all balloons.',
      testCases: [{ input: '[[10,16],[2,8],[1,6],[7,12]]', expected: '2' },{ input: '[[1,2],[3,4],[5,6],[7,8]]', expected: '4' },{ input: '[[1,2],[2,3],[3,4],[4,5]]', expected: '2' },{ input: '[[2,3],[2,3]]', expected: '1' }] },
    { title: 'Max Points on a Line', description: 'Write `solve(points)` — given an array of [x, y] coordinate pairs, return the maximum number of points that lie on the same straight line.',
      testCases: [{ input: '[[1,1],[2,2],[3,3]]', expected: '3' },{ input: '[[1,1],[3,2],[5,3],[4,1],[2,3],[1,4]]', expected: '4' },{ input: '[[0,0]]', expected: '1' },{ input: '[[0,0],[1,1]]', expected: '2' }] },
    // ── Daily pool update: added 2026-06-23 ──
    { title: 'Validate IP Address', description: 'Write `solve(ip)` — return "IPv4" if the string is a valid IPv4 address (four dot-separated numbers each 0–255, no leading zeros), "IPv6" if it is a valid IPv6 address (eight colon-separated groups of 1–4 hex digits), or "Neither".',
      testCases: [{ input: '"172.16.254.1"', expected: '"IPv4"' },{ input: '"2001:0db8:85a3:0:0:8A2E:0370:7334"', expected: '"IPv6"' },{ input: '"256.256.256.256"', expected: '"Neither"' },{ input: '"02001:0db8:85a3:0000:0000:8a2e:0370:7334"', expected: '"Neither"' },{ input: '"192.168.1"', expected: '"Neither"' }] },
    { title: 'Critical Connections in a Network', description: 'Write `solve(n, connections)` — given n servers (0-indexed) and a list of undirected connections, return all critical connections (bridges) whose removal disconnects the network. Return each bridge with the smaller node index first, and sort the result.',
      testCases: [{ input: '4, [[0,1],[1,2],[2,0],[1,3]]', expected: '[[1,3]]' },{ input: '2, [[0,1]]', expected: '[[0,1]]' },{ input: '3, [[0,1],[1,2],[0,2]]', expected: '[]' },{ input: '5, [[0,1],[1,2],[2,3],[3,0],[1,4]]', expected: '[[1,4]]' }] },
    { title: 'Serialize and Deserialize Binary Tree', description: 'Write `solve(nodes)` — `nodes` is a level-order array representation of a binary tree (null for missing nodes). Serialize the tree to a string, then deserialize it back, and return the level-order array. Trailing nulls may be omitted.',
      testCases: [{ input: '[1,2,3,null,null,4,5]', expected: '[1,2,3,null,null,4,5]' },{ input: '[]', expected: '[]' },{ input: '[1]', expected: '[1]' },{ input: '[1,2,null,3]', expected: '[1,2,null,3]' }] },
    { title: 'Alien Dictionary', description: 'Write `solve(words)` — given a list of words in lexicographic order according to an alien language, return the sorted order of the unique characters in that language as a string. If the order is invalid (cyclic dependency), return "".',
      testCases: [{ input: '["wrt","wrf","er","ett","rftt"]', expected: '"wertf"' },{ input: '["z","x"]', expected: '"zx"' },{ input: '["z","x","z"]', expected: '""' },{ input: '["abc","ab"]', expected: '""' }] },
    { title: 'Minimum Cost to Connect Sticks', description: 'Write `solve(sticks)` — you have an array of stick lengths. Each step you pick the two shortest sticks, join them (cost = their sum), and put the new stick back. Return the minimum total cost to connect all sticks into one.',
      testCases: [{ input: '[2,4,3]', expected: '14' },{ input: '[1,8,3,5]', expected: '30' },{ input: '[5]', expected: '0' },{ input: '[1,1,1,1]', expected: '8' }] },
    // ── Daily pool update: added 2026-06-24 ──
    { title: 'Find All Anagrams in String', description: 'Write `solve(s, p)` — return all start indices of anagram substrings of p found in s. Return them sorted in ascending order.',
      testCases: [{ input: '"cbaebabacd", "abc"', expected: '[0,6]' },{ input: '"abab", "ab"', expected: '[0,1,2]' },{ input: '"aaa", "b"', expected: '[]' },{ input: '"af", "be"', expected: '[]' }] },
    { title: 'Min Stack', description: 'Write `solve(ops)` — implement a stack supporting push, pop, and getMin in O(1). ops is an array of ["push",val], ["pop"], or ["getMin"]. push/pop return null; getMin returns the current minimum. Assume getMin and pop are never called on an empty stack.',
      testCases: [{ input: '[["push",3],["push",1],["push",2],["getMin"],["pop"],["getMin"]]', expected: '[null,null,null,1,null,1]' },{ input: '[["push",5],["push",3],["push",7],["getMin"],["pop"],["getMin"]]', expected: '[null,null,null,3,null,3]' }] },
    { title: 'Cheapest Flights Within K Stops', description: 'Write `solve(n, flights, src, dst, k)` — n cities labeled 0 to n-1, flights[i] = [from, to, price]. Find the cheapest price from src to dst with at most k stops. Return -1 if no valid route exists.',
      testCases: [{ input: '4, [[0,1,100],[1,2,100],[2,0,100],[1,3,600],[2,3,200]], 0, 3, 1', expected: '700' },{ input: '3, [[0,1,100],[1,2,100],[0,2,500]], 0, 2, 1', expected: '200' },{ input: '3, [[0,1,100],[1,2,100],[0,2,500]], 0, 2, 0', expected: '500' }] },
    { title: 'Median of Two Sorted Arrays', description: 'Write `solve(nums1, nums2)` — return the median of the two sorted arrays merged. If the combined length is even, return the average of the two middle values as a float with one decimal place.',
      testCases: [{ input: '[1,3], [2]', expected: '2.0' },{ input: '[1,2], [3,4]', expected: '2.5' },{ input: '[], [1]', expected: '1.0' },{ input: '[3], [-2,-1]', expected: '-1.0' }] },
    // ── Daily pool update: added 2026-06-25 ──
    { title: 'Longest Consecutive Sequence', description: 'Write `solve(nums)` — given an unsorted array of integers, return the length of the longest consecutive elements sequence. Your algorithm must run in O(n) time using a hash set.',
      testCases: [{ input: '[100,4,200,1,3,2]', expected: '4' },{ input: '[0,3,7,2,5,8,4,6,0,1]', expected: '9' },{ input: '[]', expected: '0' },{ input: '[1,2,0,1]', expected: '3' }] },
    { title: 'Product of Array Except Self', description: 'Write `solve(nums)` — return an array where output[i] equals the product of all elements in nums except nums[i]. Do not use division.',
      testCases: [{ input: '[1,2,3,4]', expected: '[24,12,8,6]' },{ input: '[-1,1,0,-3,3]', expected: '[0,0,9,0,0]' },{ input: '[2,3]', expected: '[3,2]' },{ input: '[1,1,1]', expected: '[1,1,1]' }] },
    { title: 'Burst Balloons', description: 'Write `solve(nums)` — you have n balloons, each labeled with a number. Bursting balloon i earns nums[i-1] * nums[i] * nums[i+1] coins (treat out-of-bounds indices as 1). Return the maximum total coins you can collect by bursting all balloons optimally.',
      testCases: [{ input: '[3,1,5,8]', expected: '167' },{ input: '[1,5]', expected: '10' },{ input: '[7]', expected: '7' },{ input: '[0,0,0]', expected: '0' }] },
    // ── Daily pool update: added 2026-06-26 ──
    { title: '3Sum', description: 'Write `solve(nums)` — find all unique triplets [a, b, c] such that a + b + c = 0. Sort each triplet in ascending order, then sort all triplets lexicographically.',
      testCases: [{ input: '[-1,0,1,2,-1,-4]', expected: '[[-1,-1,2],[-1,0,1]]' },{ input: '[0,1,1]', expected: '[]' },{ input: '[0,0,0]', expected: '[[0,0,0]]' },{ input: '[]', expected: '[]' },{ input: '[0,0,0,0]', expected: '[[0,0,0]]' }] },
    { title: 'Search in Rotated Sorted Array', description: 'Write `solve(nums, target)` — given an integer array sorted ascending then rotated at some pivot (no duplicates), return the index of the target or -1 if not found.',
      testCases: [{ input: '[4,5,6,7,0,1,2], 0', expected: '4' },{ input: '[4,5,6,7,0,1,2], 3', expected: '-1' },{ input: '[1], 0', expected: '-1' },{ input: '[1,3], 3', expected: '1' },{ input: '[3,1], 1', expected: '1' }] },
    { title: 'Majority Element', description: 'Write `solve(nums)` — return the element that appears more than ⌊n/2⌋ times. The majority element is guaranteed to exist.',
      testCases: [{ input: '[3,2,3]', expected: '3' },{ input: '[2,2,1,1,1,2,2]', expected: '2' },{ input: '[1]', expected: '1' },{ input: '[6,5,5]', expected: '5' },{ input: '[4,4,4,3,3,3,4]', expected: '4' }] },
    { title: 'Daily Temperatures', description: 'Write `solve(temperatures)` — return an array where answer[i] is the number of days you must wait after day i for a warmer temperature. If no future day is warmer, answer[i] = 0.',
      testCases: [{ input: '[73,74,75,71,69,72,76,73]', expected: '[1,1,4,2,1,1,0,0]' },{ input: '[30,40,50,60]', expected: '[1,1,1,0]' },{ input: '[30,60,90]', expected: '[1,1,0]' },{ input: '[30]', expected: '[0]' }] },
    { title: 'Longest Mountain in Array', description: 'Write `solve(nums)` — a mountain subarray is a contiguous subarray where elements strictly increase to a peak then strictly decrease (minimum length 3). Return the length of the longest mountain, or 0 if none exists.',
      testCases: [{ input: '[2,1,4,7,3,2,5]', expected: '5' },{ input: '[2,2,2]', expected: '0' },{ input: '[1,2,3]', expected: '0' },{ input: '[0,1,0]', expected: '3' },{ input: '[1,3,5,4,2,0,1,3,2]', expected: '6' }] },
    // ── Daily pool update: added 2026-06-27 ──
    { title: 'Zigzag Level Order', description: 'Write `solve(nodes)` — given a binary tree as a level-order array (null for missing nodes), return the zigzag level-order traversal: left→right for the first level, right→left for the second, and so on alternating.',
      testCases: [{ input: '[3,9,20,null,null,15,7]', expected: '[[3],[20,9],[15,7]]' },{ input: '[1,2,3,4,5,6,7]', expected: '[[1],[3,2],[4,5,6,7]]' },{ input: '[1]', expected: '[[1]]' },{ input: '[]', expected: '[]' }] },
    { title: 'Combination Sum', description: 'Write `solve(candidates, target)` — find all unique combinations where the chosen numbers sum to target. Numbers may be reused. Return results sorted lexicographically.',
      testCases: [{ input: '[2,3,6,7], 7', expected: '[[2,2,3],[7]]' },{ input: '[2,3], 6', expected: '[[2,2,2],[3,3]]' },{ input: '[2], 1', expected: '[]' },{ input: '[1,2], 4', expected: '[[1,1,1,1],[1,1,2],[2,2]]' }] },
    { title: 'Longest Repeating Character Replacement', description: 'Write `solve(s, k)` — you can replace at most k characters in the string with any letter. Return the length of the longest substring containing only one distinct character after the replacements.',
      testCases: [{ input: '"AABABBA", 1', expected: '4' },{ input: '"ABAB", 2', expected: '4' },{ input: '"AAAA", 0', expected: '4' },{ input: '"AABA", 0', expected: '2' },{ input: '"KRSCDCSONAJNHLBMDQGIFCPEKPOHQIHLTDIQGEKLRLCQNBOHNDQGHJPNDQPERNPLNULL", 4', expected: '7' }] },
    { title: 'Count of Smaller Numbers After Self', description: 'Write `solve(nums)` — return an array where answer[i] is the count of elements strictly smaller than nums[i] that appear to its right.',
      testCases: [{ input: '[5,2,6,1]', expected: '[2,1,1,0]' },{ input: '[-1,-1]', expected: '[0,0]' },{ input: '[1]', expected: '[0]' },{ input: '[3,2,1]', expected: '[2,1,0]' },{ input: '[2,0,1]', expected: '[2,0,0]' }] },
    // ── Daily pool update: added 2026-06-28 ──
    { title: 'Pacific Atlantic Water Flow', description: 'Write `solve(heights)` — given an m×n integer matrix of heights, return all positions [r,c] where rain water can flow to both the Pacific Ocean (top/left border) and the Atlantic Ocean (bottom/right border). Water flows to adjacent cells with equal or lower height. Return positions sorted by row then column.',
      testCases: [{ input: '[[1,2,2,3,5],[3,2,3,4,4],[2,4,5,3,1],[6,7,1,4,5],[5,1,1,2,4]]', expected: '[[0,4],[1,3],[1,4],[2,2],[3,0],[3,1],[4,0]]' },{ input: '[[1]]', expected: '[[0,0]]' },{ input: '[[1,2],[2,1]]', expected: '[[0,1],[1,0]]' }] },
    { title: 'Reconstruct Itinerary', description: 'Write `solve(tickets)` — given a list of airline tickets [from, to], reconstruct the itinerary starting from "JFK". Use all tickets exactly once. If multiple valid itineraries exist, return the one with the smallest lexical order.',
      testCases: [{ input: '[["MUC","LHR"],["JFK","MUC"],["SFO","SJC"],["LHR","SFO"]]', expected: '["JFK","MUC","LHR","SFO","SJC"]' },{ input: '[["JFK","SFO"],["JFK","ATL"],["SFO","ATL"],["ATL","JFK"],["ATL","SFO"]]', expected: '["JFK","ATL","JFK","SFO","ATL","SFO"]' },{ input: '[["JFK","KUL"],["JFK","NRT"],["NRT","JFK"]]', expected: '["JFK","NRT","JFK","KUL"]' }] },
    { title: 'Range Sum Query', description: 'Write `solve(nums, queries)` — given an integer array, answer multiple range sum queries. queries is an array of [left, right] (0-indexed, inclusive). Return an array of the sum for each query. Optimise so repeated queries are fast.',
      testCases: [{ input: '[-2,0,3,-5,2,-1], [[0,2],[2,5],[0,5]]', expected: '[1,-1,-3]' },{ input: '[1,2,3,4], [[0,3],[1,2],[0,1]]', expected: '[10,5,3]' },{ input: '[5], [[0,0]]', expected: '[5]' }] },
    // ── Daily pool update: added 2026-06-29 ──
    { title: 'Surrounded Regions', description: 'Write `solve(board)` — given an m×n board of "X" and "O", capture all regions surrounded by "X" by flipping all surrounded "O"s to "X". An "O" is surrounded if it is not connected (4-directional) to any "O" on the border. Return the modified board.',
      testCases: [{ input: '[["X","X","X","X"],["X","O","O","X"],["X","X","O","X"],["X","O","X","X"]]', expected: '[["X","X","X","X"],["X","X","X","X"],["X","X","X","X"],["X","O","X","X"]]' },{ input: '[["X"]]', expected: '[["X"]]' },{ input: '[["O","O"],["O","O"]]', expected: '[["O","O"],["O","O"]]' }] },
    { title: 'Stone Game', description: 'Write `solve(piles)` — Alice and Bob play a game with piles of stones. They take turns (Alice goes first) picking either the first or last pile. Both play optimally. Return true if Alice wins (has more stones), false if Bob wins. Note: Alice always wins when there are an even number of piles.',
      testCases: [{ input: '[5,3,4,5]', expected: 'true' },{ input: '[3,7,2,3]', expected: 'true' },{ input: '[1,5,233,7]', expected: 'true' },{ input: '[2,4,6,8,10,12]', expected: 'true' }] },
    { title: 'Longest Bitonic Subarray', description: 'Write `solve(nums)` — a bitonic subarray first strictly increases then strictly decreases (or is purely increasing or purely decreasing). Return the length of the longest bitonic contiguous subarray.',
      testCases: [{ input: '[1,3,5,4,2]', expected: '5' },{ input: '[1,2,3,4,5]', expected: '5' },{ input: '[5,4,3,2,1]', expected: '5' },{ input: '[1,3,5,4,2,7,6]', expected: '5' },{ input: '[1]', expected: '1' }] },
    // ── Daily pool update: added 2026-07-02 ──
    { title: 'Count Pairs With Target Sum', description: 'Write `solve(nums, target)` — return the count of all unique unordered pairs (i, j) where i < j such that nums[i] + nums[j] === target.',
      testCases: [{ input: '[1,5,3,3,3], 6', expected: '4' },{ input: '[1,2,3,4,5], 5', expected: '2' },{ input: '[1,1,1], 2', expected: '3' },{ input: '[], 5', expected: '0' }] },
    { title: 'Binary Tree Right Side View', description: 'Write `solve(nodes)` — given a binary tree as a level-order array (null for missing nodes), return the values visible when looking from the right side (the rightmost node at each level).',
      testCases: [{ input: '[1,2,3,null,5,null,4]', expected: '[1,3,4]' },{ input: '[1,null,3]', expected: '[1,3]' },{ input: '[]', expected: '[]' },{ input: '[1,2,3,4]', expected: '[1,3,4]' }] },
    { title: 'Longest Arithmetic Subsequence', description: 'Write `solve(nums)` — return the length of the longest arithmetic subsequence in the array. A subsequence is arithmetic if consecutive differences are all equal. Elements need not be contiguous.',
      testCases: [{ input: '[3,6,9,12]', expected: '4' },{ input: '[9,4,7,2,10]', expected: '3' },{ input: '[20,1,15,3,10,5,8]', expected: '4' },{ input: '[1,2]', expected: '2' }] },
    // ── Daily pool update: added 2026-07-05 ──
    { title: 'Spiral Matrix II', description: 'Write `solve(n)` — given an integer n, generate an n×n matrix filled with elements from 1 to n² in spiral order (clockwise, starting from the top-left).',
      testCases: [{ input: '3', expected: '[[1,2,3],[8,9,4],[7,6,5]]' },{ input: '1', expected: '[[1]]' },{ input: '4', expected: '[[1,2,3,4],[12,13,14,5],[11,16,15,6],[10,9,8,7]]' }] },
    { title: 'Interleaving String', description: 'Write `solve(s1, s2, s3)` — return true if s3 is formed by an interleaving of s1 and s2. An interleaving uses all characters of s1 and s2 in their original relative order.',
      testCases: [{ input: '"aabcc", "dbbca", "aadbbcbcac"', expected: 'true' },{ input: '"aabcc", "dbbca", "aadbbbaccc"', expected: 'false' },{ input: '"", "", ""', expected: 'true' },{ input: '"a", "b", "ab"', expected: 'true' },{ input: '"a", "b", "ba"', expected: 'true' }] },
    { title: 'Minimum Refueling Stops', description: 'Write `solve(target, startFuel, stations)` — a car starts with startFuel liters. stations is an array of [position, capacity] pairs sorted ascending. Return the minimum number of refueling stops to reach the target, or -1 if impossible.',
      testCases: [{ input: '100, 10, [[10,60],[20,30],[30,30],[60,40]]', expected: '2' },{ input: '100, 1, []', expected: '-1' },{ input: '1, 1, []', expected: '0' },{ input: '100, 100, [[10,60]]', expected: '0' }] },
    { title: 'Find Duplicate Subtrees', description: 'Write `solve(nodes)` — given a binary tree as a level-order array (null for missing), return the root values of all duplicate subtrees (identical structure AND node values). Sort the output array.',
      testCases: [{ input: '[1,2,3,4,null,2,4,null,null,4]', expected: '[2,4]' },{ input: '[2,1,1]', expected: '[1]' },{ input: '[1]', expected: '[]' }] },
    // ── Daily pool update: added 2026-07-10 ──
    // Medium tier
    { title: 'Single Number', description: 'Write `solve(nums)` — every element appears exactly twice except for one element which appears once. Return that single element.',
      testCases: [{ input: '[2,2,1]', expected: '1' },{ input: '[4,1,2,1,2]', expected: '4' },{ input: '[1]', expected: '1' },{ input: '[-1,-1,7]', expected: '7' }] },
    { title: 'Longest Common Prefix', description: 'Write `solve(strs)` — find the longest common prefix string among an array of strings. Return an empty string if there is no common prefix.',
      testCases: [{ input: '["flower","flow","flight"]', expected: '"fl"' },{ input: '["dog","racecar","car"]', expected: '""' },{ input: '["interview","inter","internal"]', expected: '"inter"' },{ input: '["a"]', expected: '"a"' },{ input: '["abc","abc","abc"]', expected: '"abc"' }] },
    { title: 'Maximum Subarray', description: 'Write `solve(nums)` — find the contiguous subarray (containing at least one number) which has the largest sum and return that sum.',
      testCases: [{ input: '[-2,1,-3,4,-1,2,1,-5,4]', expected: '6' },{ input: '[1]', expected: '1' },{ input: '[5,4,-1,7,8]', expected: '23' },{ input: '[-1,-2,-3,-4]', expected: '-1' },{ input: '[0,0,0]', expected: '0' }] },
    // Hard tier
    { title: 'Missing Number', description: 'Write `solve(nums)` — given an array containing n distinct numbers taken from the range [0, n], return the one number in the range that is missing from the array.',
      testCases: [{ input: '[3,0,1]', expected: '2' },{ input: '[0,1]', expected: '2' },{ input: '[9,6,4,2,3,5,7,0,1]', expected: '8' },{ input: '[0]', expected: '1' }] },
    { title: 'Merge Intervals', description: 'Write `solve(intervals)` — merge all overlapping intervals and return the resulting non-overlapping intervals sorted by start time.',
      testCases: [{ input: '[[1,3],[2,6],[8,10],[15,18]]', expected: '[[1,6],[8,10],[15,18]]' },{ input: '[[1,4],[4,5]]', expected: '[[1,5]]' },{ input: '[[1,4],[0,4]]', expected: '[[0,4]]' },{ input: '[[1,4],[2,3]]', expected: '[[1,4]]' }] },
    // ── Daily pool update: added 2026-07-12 ──
    // Medium tier
    { title: 'Move Zeroes', description: 'Write `solve(nums)` — move all 0s to the end of the array while maintaining the relative order of the non-zero elements. Return the resulting array.',
      testCases: [{ input: '[0,1,0,3,12]', expected: '[1,3,12,0,0]' },{ input: '[0]', expected: '[0]' },{ input: '[1,2]', expected: '[1,2]' },{ input: '[0,0,1]', expected: '[1,0,0]' }] },
    { title: 'First Unique Character', description: 'Write `solve(s)` — return the index of the first non-repeating character in the string, or -1 if none exists.',
      testCases: [{ input: '"leetcode"', expected: '0' },{ input: '"loveleetcode"', expected: '2' },{ input: '"aabb"', expected: '-1' },{ input: '""', expected: '-1' }] },
    { title: 'Squares of Sorted Array', description: 'Write `solve(nums)` — given an integer array sorted in non-decreasing order, return an array of the squares of each number, also sorted in non-decreasing order.',
      testCases: [{ input: '[-4,-1,0,3,10]', expected: '[0,1,9,16,100]' },{ input: '[-7,-3,2,3,11]', expected: '[4,9,9,49,121]' },{ input: '[1]', expected: '[1]' },{ input: '[-5,-2]', expected: '[4,25]' }] },
    // Hard tier
    { title: 'Gas Station', description: 'Write `solve(gas, cost)` — there are n gas stations in a circle. gas[i] is fuel available at station i; cost[i] is fuel needed to travel to station i+1. Return the starting station index from which you can complete one full circuit, or -1 if impossible. The answer is guaranteed unique when it exists.',
      testCases: [{ input: '[1,2,3,4,5], [3,4,5,1,2]', expected: '3' },{ input: '[2,3,4], [3,4,3]', expected: '-1' },{ input: '[5], [4]', expected: '0' },{ input: '[3,1,1], [1,2,2]', expected: '0' }] },
    { title: 'Koko Eating Bananas', description: 'Write `solve(piles, h)` — Koko can eat at speed k bananas per hour. Each hour she picks one pile and eats up to k bananas from it. Return the minimum integer speed k so she can finish all piles within h hours.',
      testCases: [{ input: '[3,6,7,11], 8', expected: '4' },{ input: '[30,11,23,4,20], 5', expected: '30' },{ input: '[30,11,23,4,20], 6', expected: '23' },{ input: '[1], 1', expected: '1' }] },
];

function generateCodingChallenge(weights) {
    const w = weights && weights['arena_coding'] || {};
    const problem = weightedPick(CODING_PROBLEMS, p => p.title, w);
    return { ...problem };
}

let RESPONSE_QUESTIONS = [
    // ── Easy tier (20%) — basic facts ──
    { question: 'What is the capital of France?', expectedKeywords: ['paris'] },
    { question: 'What is 17 × 23?', expectedKeywords: ['391'] },
    { question: 'Name the largest planet in our solar system.', expectedKeywords: ['jupiter'] },
    { question: 'What is 13 × 17?', expectedKeywords: ['221'] },
    // ── Medium tier (50%) — multi-step math, applied reasoning ──
    { question: 'A pool fills in 3 hours with pipe A alone and 6 hours with pipe B alone. How many hours to fill it with both pipes open together?', expectedKeywords: ['2'] },
    { question: 'A train travels 240 km in 3 hours. What is its average speed in km/h?', expectedKeywords: ['80'] },
    { question: 'What is the next number in the sequence: 2, 6, 18, 54, ...?', expectedKeywords: ['162'] },
    { question: 'A rectangle has sides of length 12 cm and 5 cm. What is the length of its diagonal?', expectedKeywords: ['13'] },
    { question: 'If 5 machines take 5 minutes to make 5 widgets, how many minutes would 100 machines take to make 100 widgets?', expectedKeywords: ['5'] },
    { question: 'A shirt originally costs $80 and is discounted by 25%. What is the sale price?', expectedKeywords: ['60'] },
    { question: 'What is the sum of all integers from 1 to 100?', expectedKeywords: ['5050'] },
    { question: 'How many prime numbers are there between 1 and 20?', expectedKeywords: ['8'] },
    { question: 'What is the speed of light in km/s (approximately)?', expectedKeywords: ['300000', '299792'] },
    // ── Hard tier (30%) — multi-step reasoning, tricky logic ──
    { question: 'A clock shows 3:15. What is the exact angle in degrees between the hour and minute hands?', expectedKeywords: ['7.5'] },
    { question: 'A farmer has chickens and cows. Together they have 30 heads and 74 legs. How many chickens does the farmer have?', expectedKeywords: ['23'] },
    { question: 'What is the sum of the interior angles of a hexagon in degrees?', expectedKeywords: ['720'] },
    { question: 'A 6-sided die is rolled twice. What is the probability that the sum is exactly 7? Express as a simplified fraction.', expectedKeywords: ['1/6'] },
    { question: 'If log base 2 of x equals 5, what is x?', expectedKeywords: ['32'] },
    { question: 'A ball is dropped from 100 meters. Each bounce reaches half the previous height. What is the total distance traveled after exactly 3 bounces (including all ups and downs)?', expectedKeywords: ['275'] },
    { question: 'Three people check into a hotel room that costs $30. They each pay $10. The manager realizes the room is only $25 and gives $5 to the bellboy to return. The bellboy keeps $2 and gives $1 back to each person. Each person paid $9 (total $27) plus $2 the bellboy kept = $29. Where is the missing dollar?', expectedKeywords: ['no missing', 'accounting', 'error', 'fallacy'] },
    { question: 'A snail climbs 3 meters up a wall during the day but slides back 2 meters at night. If the wall is 10 meters high, how many days does it take the snail to reach the top?', expectedKeywords: ['8'] },
    // ── Additional medium/hard questions ──
    { question: 'A car drives 150 km at 60 km/h, then 120 km at 80 km/h. What is the total travel time in hours?', expectedKeywords: ['4'] },
    { question: 'In how many different ways can the letters of the word "LISTEN" be arranged?', expectedKeywords: ['720'] },
    { question: 'What is 2 to the power of 10?', expectedKeywords: ['1024'] },
    { question: 'A store sells apples for $0.75 each and oranges for $1.20 each. If someone buys 4 apples and 3 oranges, what is the total cost?', expectedKeywords: ['6.6', '6.60'] },
    { question: 'The sides of a right triangle are in the ratio 3:4:5. If the hypotenuse is 20 cm, what is the perimeter?', expectedKeywords: ['48'] },
    // ── Additional medium/hard questions added in daily pool update ──
    { question: 'A frog is at the bottom of a 20-meter well. Each day it climbs 4 meters; each night it slides back 2 meters. How many days does it take to escape the well?', expectedKeywords: ['9'] },
    { question: 'What is the remainder when 2 to the power of 100 is divided by 3?', expectedKeywords: ['1'] },
    { question: 'How many squares of all sizes (1×1, 2×2, up to 8×8) are there on a standard 8×8 chessboard?', expectedKeywords: ['204'] },
    { question: 'A plane travels 2000 km at an effective speed of 1000 km/h (900 km/h airspeed plus 100 km/h tailwind). How many hours does the journey take?', expectedKeywords: ['2'] },
    { question: 'A worker paints 1/3 of a fence on day 1 and 1/4 of the remaining unpainted fence on day 2. What fraction of the fence is still unpainted after day 2?', expectedKeywords: ['1/2', '0.5', 'half'] },
    // ── New additions to fill easy + medium-hard tiers ──
    { question: 'How many sides does a regular hexagon have?', expectedKeywords: ['6', 'six'] },
    { question: 'A boat travels 24 km upstream in 6 hours and the same 24 km downstream in 3 hours. What is the speed of the river current in km/h?', expectedKeywords: ['2'] },
    { question: 'In a class of 30 students, 18 play football, 15 play cricket, and 5 play neither sport. How many students play both football and cricket?', expectedKeywords: ['8'] },
    // ── Daily pool update: added 2026-06-13 ──
    { question: 'What is the least common multiple (LCM) of 12 and 18?', expectedKeywords: ['36'] },
    { question: 'You invest $1000 at 10% annual interest compounded annually. What is the value of the investment after 2 years?', expectedKeywords: ['1210', '1,210'] },
    { question: 'You draw 2 cards from a standard 52-card deck without replacement. What is the probability that both cards are aces? Express as a simplified fraction.', expectedKeywords: ['1/221'] },
    { question: 'A man looks at a photograph and says: "Brothers and sisters I have none, but this man\'s father is my father\'s son." Whose photograph is he looking at?', expectedKeywords: ['son', 'his son'] },
    { question: 'A cistern can be filled by pipe A in 12 hours and drained by pipe B in 18 hours. If both pipes are open simultaneously and the cistern starts empty, how many hours until it is full?', expectedKeywords: ['36'] },
    { question: 'What is the value of 7! (7 factorial)?', expectedKeywords: ['5040'] },
    { question: 'A train 150 m long passes a stationary observer in 10 seconds. What is the speed of the train in km/h?', expectedKeywords: ['54'] },
    // ── Daily pool update: added 2026-06-14 ──
    { question: 'Worker A can complete a job in 8 days; worker B can complete the same job in 12 days. Working together, how many days will it take them to complete the job?', expectedKeywords: ['4.8', '24/5'] },
    { question: 'What is the 15th term of the arithmetic sequence 3, 7, 11, 15, ...?', expectedKeywords: ['59'] },
    { question: 'A bag contains 5 red balls and 3 blue balls. You draw 2 balls without replacement. What is the probability that both balls are red? Express as a simplified fraction.', expectedKeywords: ['5/14', '10/28'] },
    { question: 'You have 12 identical-looking coins, but one is counterfeit and slightly heavier than the rest. What is the minimum number of weighings on a balance scale needed to guarantee finding the counterfeit coin?', expectedKeywords: ['3', 'three'] },
    { question: 'What is the greatest common divisor (GCD) of 84 and 126?', expectedKeywords: ['42'] },
    { question: 'In how many distinct ways can the letters of the word MISSISSIPPI be arranged?', expectedKeywords: ['34650'] },
    { question: 'A circle has a circumference of 12π cm. What is the area of the circle in square centimetres?', expectedKeywords: ['36π', '36pi', '113'] },
    // ── Daily pool update: added 2026-06-15 ──
    { question: 'What is the next term in the sequence: 1, 4, 9, 16, 25, ...?', expectedKeywords: ['36'] },
    { question: 'A cube has a side length of 3 cm. What is its total surface area in square centimetres?', expectedKeywords: ['54'] },
    { question: 'A shop buys a jacket and sells it for $120, making a 20% profit on the cost price. What was the original cost price of the jacket?', expectedKeywords: ['100'] },
    { question: 'A bag contains 4 white, 3 black, and 2 red balls. One ball is drawn at random. What is the probability of NOT drawing a red ball? Express as a simplified fraction.', expectedKeywords: ['7/9'] },
    { question: 'A car travels from city A to city B at 60 km/h and returns along the same route at 40 km/h. What is the average speed for the entire round trip in km/h?', expectedKeywords: ['48'] },
    { question: 'In a row of five differently-coloured houses, the red house is always immediately to the left of the white house. How many possible positions can the red house occupy?', expectedKeywords: ['4', 'four'] },
    { question: 'What is the value of 10 to the power of 0?', expectedKeywords: ['1', 'one'] },
    // ── Daily pool update: added 2026-06-16 ──
    // Easy tier
    { question: 'How many days are in a leap year?', expectedKeywords: ['366'] },
    { question: 'What is the square root of 169?', expectedKeywords: ['13'] },
    // Medium tier
    { question: 'Two trains start from opposite ends of a 600 km track at the same time, heading toward each other. Train A travels at 80 km/h and Train B at 70 km/h. After how many hours do they meet?', expectedKeywords: ['4', 'four'] },
    { question: 'A shirt\'s price is reduced by 20% and it now costs $48. What was its original price?', expectedKeywords: ['60', '$60'] },
    { question: 'How many diagonals does a regular octagon have?', expectedKeywords: ['20', 'twenty'] },
    // Hard tier
    { question: 'A pool has two inlet pipes (A fills in 10 h, B fills in 15 h) and one outlet pipe (drains in 30 h). If all three run simultaneously from empty, how many hours does it take to fill the pool?', expectedKeywords: ['7.5', '15/2'] },
    { question: 'A staircase has 7 steps. You can climb 1, 2, or 3 steps at a time. How many distinct ways can you climb to the top?', expectedKeywords: ['44'] },
    // ── Daily pool update: added 2026-06-18 ──
    // Easy tier
    { question: 'What is 9 squared?', expectedKeywords: ['81'] },
    { question: 'How many minutes are in 3 hours and 45 minutes?', expectedKeywords: ['225'] },
    // Medium tier
    { question: 'Two dice are rolled. What is the probability that their sum is greater than 9? Express as a simplified fraction.', expectedKeywords: ['1/6'] },
    { question: 'A car travels 300 km on 25 liters of fuel. What is the car\'s fuel efficiency in km per liter?', expectedKeywords: ['12'] },
    { question: 'A 5-meter ladder leans against a wall. The base of the ladder is 3 meters from the wall. How high up the wall does the ladder reach in meters?', expectedKeywords: ['4'] },
    { question: 'A shopkeeper bought an item for $150 and sold it at a 30% profit. What was the selling price?', expectedKeywords: ['195', '$195'] },
    // Hard tier
    { question: 'A cube is painted on all six faces and then cut into 27 smaller equal cubes (3×3×3). How many of the small cubes have exactly two faces painted?', expectedKeywords: ['12', 'twelve'] },
    { question: 'How many three-digit positive integers are divisible by both 4 and 6?', expectedKeywords: ['75'] },
    { question: 'A gear with 12 teeth meshes with a gear with 36 teeth. If the smaller gear rotates at 120 RPM, at what RPM does the larger gear rotate?', expectedKeywords: ['40'] },
    // ── Daily pool update: added 2026-06-19 ──
    // Medium tier
    { question: 'A shopkeeper marks a product 40% above its cost price and then offers a 20% discount on the marked price. What is the percentage profit on the original cost price?', expectedKeywords: ['12', '12%'] },
    { question: 'A 20-liter mixture of milk and water is in the ratio 3:1. How many liters of water must be added to make the ratio 3:2?', expectedKeywords: ['5'] },
    { question: 'In a group of 60 people, 30 speak English, 20 speak French, and 10 speak both languages. How many people speak neither English nor French?', expectedKeywords: ['20', 'twenty'] },
    // Hard tier
    { question: 'A rectangular swimming pool is 25 m long, 10 m wide, and filled to a depth of 1.5 m. How many kiloliters of water does it hold?', expectedKeywords: ['375'] },
    { question: 'A sum of money doubles itself in 5 years under simple interest. What is the annual interest rate as a percentage?', expectedKeywords: ['20', '20%'] },
    { question: 'You roll two fair six-sided dice. What is the probability that the product of the two numbers shown is even? Express as a simplified fraction.', expectedKeywords: ['3/4'] },
    // ── Daily pool update: added 2026-06-20 ──
    // Easy tier
    { question: 'What is 256 divided by 16?', expectedKeywords: ['16'] },
    // Medium tier
    { question: "A man is 24 years older than his son. In 2 years, the man will be exactly twice his son's age. How old is the son now?", expectedKeywords: ['22'] },
    { question: 'A room is 6 meters long, 4 meters wide, and 3 meters high. What is the total surface area of the four walls only (excluding floor and ceiling) in square meters?', expectedKeywords: ['60'] },
    { question: 'A store has 3 shelves. Shelf A holds twice as many books as shelf B. Shelf C holds 10 fewer books than shelf A. Together all shelves hold 90 books. How many books are on shelf B?', expectedKeywords: ['20'] },
    // Hard tier
    { question: 'A snail is at the bottom of a 15-meter well. During the day it climbs 5 meters; at night it slides back 3 meters. On what day does it first reach the top?', expectedKeywords: ['6'] },
    // ── Daily pool update: added 2026-06-21 ──
    // Easy tier
    { question: 'What is 144 divided by 12?', expectedKeywords: ['12'] },
    { question: 'How many hours are in one week?', expectedKeywords: ['168'] },
    // Medium tier
    { question: 'A car rental costs $45 per day plus $0.20 per mile. If a customer rents the car for 3 days and drives 150 miles, what is the total cost in dollars?', expectedKeywords: ['165', '$165'] },
    { question: 'In a village, 40% of the population are adults and 60% are children. If there are 480 adults, what is the total population of the village?', expectedKeywords: ['1200'] },
    { question: 'A car travels 300 km total. For the first 120 km it travels at 60 km/h; for the remaining 180 km it travels at 90 km/h. What is the total travel time in hours?', expectedKeywords: ['4'] },
    { question: 'A salesman earns a 5% commission on the first $10,000 of monthly sales and 8% on any sales above that. How much commission does he earn in a month with $18,000 in total sales?', expectedKeywords: ['1140', '$1,140', '1,140'] },
    // Hard tier
    { question: 'In how many distinct ways can the letters of the word "ALGEBRA" be arranged? (Note: the letter A appears twice.)', expectedKeywords: ['2520'] },
    { question: 'A container has 10 liters of a 40% alcohol mixture. How many liters of pure alcohol must be added to bring the alcohol concentration up to 60%?', expectedKeywords: ['5', '5 liters'] },
    { question: 'What is the units digit of 7 raised to the power 53?', expectedKeywords: ['7'] },
    // ── Daily pool update: added 2026-06-22 ──
    // Easy tier
    { question: 'How many faces does a cube have?', expectedKeywords: ['6', 'six'] },
    { question: 'What is the value of sin(90°)?', expectedKeywords: ['1', 'one'] },
    // Medium tier
    { question: 'A train departs at 08:35 and the journey takes 2 hours and 47 minutes. What time does it arrive?', expectedKeywords: ['11:22'] },
    { question: 'A rectangle has an area of 48 cm² and a width of 6 cm. What is its perimeter in cm?', expectedKeywords: ['32'] },
    { question: 'A cyclist covers 45 km in 1.5 hours. What is his average speed in km/h?', expectedKeywords: ['30'] },
    { question: 'A tank holds 400 liters. It is currently 35% full. How many liters need to be added to fill it completely?', expectedKeywords: ['260'] },
    // Hard tier
    { question: 'In how many ways can 5 books be arranged on a shelf if 2 specific books must always be kept next to each other?', expectedKeywords: ['48'] },
    { question: 'A geometric series has a first term of 3 and a common ratio of 2. What is the sum of the first 6 terms?', expectedKeywords: ['189'] },
    { question: 'A 30-60-90 triangle has a hypotenuse of 10 cm. What is the area of the triangle in cm²? (Exact value)', expectedKeywords: ['25√3', '25*√3', '21.65', '21.6'] },
    // ── Daily pool update: added 2026-06-23 ──
    // Easy tier
    { question: 'How many centimeters are in one meter?', expectedKeywords: ['100', 'one hundred'] },
    { question: 'What is the boiling point of water in degrees Celsius at sea level?', expectedKeywords: ['100'] },
    // Medium tier
    { question: 'A water tank measures 4 m long, 3 m wide, and 2 m deep. It is currently at 75% capacity. How many cubic meters of water are in the tank?', expectedKeywords: ['18'] },
    { question: 'A delivery truck carries three packages weighing 12 kg, 18 kg, and 25 kg. The maximum load is 80 kg. How many kilograms of spare capacity remain?', expectedKeywords: ['25'] },
    { question: 'A cyclist rides 60 km at 20 km/h and then a further 40 km at 40 km/h. What is the average speed for the whole journey in km/h?', expectedKeywords: ['25'] },
    // Hard tier
    { question: 'A 3×3 magic square uses the integers 1 to 9 each exactly once, and every row, column, and diagonal sums to the same value. What is that constant sum?', expectedKeywords: ['15', 'fifteen'] },
    { question: 'What is the units digit of the sum 1! + 2! + 3! + 4! + 5! + ... + 20! (the sum of all factorials from 1 to 20)?', expectedKeywords: ['3'] },
    { question: 'A person can type 60 words per minute. If a document has 4500 words and the person takes a 5-minute break after every 30 minutes of typing, how many minutes in total does it take to finish the document?', expectedKeywords: ['85'] },
    // ── Daily pool update: added 2026-06-24 ──
    // Easy tier
    { question: 'How many seconds are in one minute?', expectedKeywords: ['60', 'sixty'] },
    { question: 'What is the chemical symbol for gold?', expectedKeywords: ['Au'] },
    // Medium tier
    { question: 'A water tank is filled to capacity. Each hour it loses one-quarter of its remaining water. What fraction of the original water remains after 2 hours?', expectedKeywords: ['9/16', '0.5625', '56.25'] },
    { question: 'Convert the binary number 10110 to its decimal equivalent.', expectedKeywords: ['22', 'twenty-two'] },
    { question: 'A bag contains 4 red and 6 blue marbles. Two marbles are drawn without replacement. What is the probability that both marbles are the same color? Express as a simplified fraction.', expectedKeywords: ['7/15'] },
    { question: 'If a = 3 and b = 4, what is the value of 2a² + 3b − 5?', expectedKeywords: ['25', 'twenty-five'] },
    // Hard tier
    { question: 'A prime number p is such that p, p+2, and p+4 are all prime. What is the value of p? (Hint: think about divisibility by 3 for consecutive odd numbers.)', expectedKeywords: ['3', 'three'] },
    { question: 'A clock is set correctly at noon. It gains 30 seconds every hour. What time does the clock display when the actual time is midnight (12 hours later)?', expectedKeywords: ['12:06', '6 minutes', 'six'] },
    { question: 'How many trailing zeros does 100! (100 factorial) end with?', expectedKeywords: ['24', 'twenty-four'] },
    // ── Daily pool update: added 2026-06-25 ──
    // Easy tier
    { question: 'What is the chemical formula for water?', expectedKeywords: ['H2O'] },
    { question: 'How many meters are in one kilometer?', expectedKeywords: ['1000', 'one thousand'] },
    // Medium tier
    { question: 'The average of 5 numbers is 18. When a 6th number is added, the new average becomes 20. What is the 6th number?', expectedKeywords: ['30'] },
    { question: 'A shopkeeper marks up a product by 40% above cost price and then offers a 25% discount on the marked price. What is the net percentage profit on the original cost price?', expectedKeywords: ['5', '5%'] },
    { question: 'A bag contains 6 red and 4 blue marbles. Three marbles are drawn without replacement. What is the probability that exactly 2 are red? Express as a simplified fraction.', expectedKeywords: ['1/2', 'half', '0.5'] },
    // Hard tier
    { question: 'How many 4-digit numbers are divisible by both 6 and 9 but NOT by 18? (Hint: consider the LCM of 6 and 9.)', expectedKeywords: ['0', 'zero', 'none'] },
    { question: '$12,000 is divided among A, B, and C such that A gets twice as much as B, and B gets three times as much as C. How much does A receive?', expectedKeywords: ['7200', '$7,200', '7,200'] },
    // ── Daily pool update: added 2026-06-26 ──
    // Medium tier
    { question: 'Pipe A fills a tank in 4 hours, pipe B fills it in 6 hours, and pipe C drains it in 12 hours. If all three are open simultaneously starting from an empty tank, how many hours does it take to fill the tank?', expectedKeywords: ['3', 'three hours', 'three'] },
    { question: 'A product costs $60 to manufacture. It is sold at a 25% profit in summer. In winter the summer price is discounted by 20%. What is the winter selling price?', expectedKeywords: ['60', '$60'] },
    { question: 'A boat travels 72 km downstream in 4 hours and returns the same 72 km upstream in 6 hours. What is the speed of the boat in still water in km/h?', expectedKeywords: ['15'] },
    // Hard tier
    { question: 'In a town, 30% of the population are vegetarian. Of the non-vegetarian population, 40% eat red meat. What percentage of the town\'s total population eats red meat?', expectedKeywords: ['28', '28%'] },
    { question: 'A committee of 4 people is to be selected from a group of 7 men and 5 women. In how many ways can the committee be formed if it must contain at least 2 women?', expectedKeywords: ['285'] },
    // ── Daily pool update: added 2026-06-27 ──
    // Easy tier
    { question: 'What is 8 × 7?', expectedKeywords: ['56', 'fifty-six'] },
    { question: 'What is the Roman numeral for 1000?', expectedKeywords: ['M'] },
    // Medium tier
    { question: 'A rectangular field is 90 m long and 40 m wide. A path 2 m wide runs all the way around the inside edge. What is the area of the path in square meters?', expectedKeywords: ['504'] },
    { question: '$5,000 is invested at 6% simple interest per year. How many years does it take for the investment to reach $6,500?', expectedKeywords: ['5', 'five'] },
    { question: 'A bag contains 3 red, 4 blue, and 5 green marbles. If one marble is drawn at random, what is the probability it is NOT green? Express as a simplified fraction.', expectedKeywords: ['7/12'] },
    { question: 'A price is first increased by 20% then decreased by 20%. What is the net percentage change from the original price?', expectedKeywords: ['4', '-4', 'decrease', 'down', '−4'] },
    // Hard tier
    { question: 'A cone has a base radius of 6 cm and a slant height of 10 cm. What is the total surface area of the cone? Express your answer as "Xπ" where X is a whole number.', expectedKeywords: ['96π', '96pi', '96 π'] },
    { question: 'Five friends (A, B, C, D, E) sit in a row at a cinema. In how many ways can they sit if two specific friends must NOT be adjacent?', expectedKeywords: ['72', 'seventy-two'] },
    // ── Daily pool update: added 2026-06-28 ──
    // Easy tier
    { question: 'How many angles does an equilateral triangle have?', expectedKeywords: ['3', 'three'] },
    { question: 'What is 15% of 200?', expectedKeywords: ['30', 'thirty'] },
    // Medium tier
    { question: 'A tank holds 200 liters when full and is currently 40% full. After adding 60 liters, what percentage full is the tank?', expectedKeywords: ['70', '70%'] },
    { question: 'If 3x + 7 = 22, what is the value of x?', expectedKeywords: ['5', 'five'] },
    { question: 'A pipe fills a barrel in 8 minutes, while another pipe drains it in 12 minutes. Starting with an empty barrel and both pipes open, how many minutes until it is full?', expectedKeywords: ['24', 'twenty-four'] },
    // Hard tier
    { question: 'In a group of 50 people, everyone shakes hands exactly once with every other person. How many handshakes take place in total?', expectedKeywords: ['1225'] },
    { question: 'A bus departs every 20 minutes and a train departs every 15 minutes. At 7:00 AM both depart at the same time. What is the next time both depart simultaneously?', expectedKeywords: ['8:00', '8:00 AM', 'sixty', '1 hour', '60 minutes'] },
    // ── Daily pool update: added 2026-06-29 ──
    // Easy tier
    { question: 'How many vertices does a cube have?', expectedKeywords: ['8', 'eight'] },
    { question: 'What is 30% of 150?', expectedKeywords: ['45', 'forty-five'] },
    // Medium tier
    { question: 'A number increased by 15% gives 230. What is the original number?', expectedKeywords: ['200', 'two hundred'] },
    { question: 'Two numbers have a sum of 84 and a difference of 12. What is the larger number?', expectedKeywords: ['48', 'forty-eight'] },
    { question: 'Worker A can finish a task in 6 days. After 2 days working alone, worker B joins and together they finish the remaining work. Worker B alone would take 9 days for the full task. How many more days are needed after B joins?', expectedKeywords: ['3', 'three'] },
    // Hard tier
    { question: 'How many integers from 1 to 1000 are divisible by neither 2 nor 5?', expectedKeywords: ['400', 'four hundred'] },
    { question: 'What is the angle in degrees subtended at the centre of a circle by an arc that is one-sixth of the circumference?', expectedKeywords: ['60', 'sixty'] },
    // ── Daily pool update: added 2026-07-02 ──
    // Easy tier
    { question: 'How many degrees are in a right angle?', expectedKeywords: ['90', 'ninety'] },
    { question: 'What is 11 × 12?', expectedKeywords: ['132'] },
    // Medium tier
    { question: 'A train travels from city X to city Y in 2 hours at 90 km/h. On the return journey it travels at 60 km/h. What is the average speed for the entire round trip in km/h?', expectedKeywords: ['72'] },
    { question: 'A bag contains 8 red and 4 blue marbles. Three marbles are drawn at random without replacement. What is the probability that all three are red? Express as a simplified fraction.', expectedKeywords: ['14/55'] },
    // Hard tier
    { question: 'In how many ways can 8 people be seated around a circular table if 2 specific people must NOT be adjacent to each other?', expectedKeywords: ['1800', 'one thousand eight hundred'] },
    { question: 'A container holds a 60-liter mixture of acid and water in a ratio of 2:1. How many liters of pure acid must be added to make the ratio 3:1?', expectedKeywords: ['12', 'twelve'] },
    // ── Daily pool update: added 2026-07-05 ──
    // Easy tier
    { question: 'What is the first element on the periodic table?', expectedKeywords: ['hydrogen', 'H'] },
    { question: 'What is the square root of 225?', expectedKeywords: ['15', 'fifteen'] },
    // Medium tier
    { question: 'Pipes A, B, and C can individually fill a tank in 20, 30, and 60 hours respectively. How many hours will it take to fill the tank when all three pipes are open simultaneously?', expectedKeywords: ['10', 'ten'] },
    { question: 'A man earns $3,200 per month. He spends 30% on rent and 20% on food. How much does he save each month?', expectedKeywords: ['1600', '$1,600', '1,600'] },
    { question: 'How many positive integers less than 100 are divisible by 3 but NOT by 9?', expectedKeywords: ['22', 'twenty-two'] },
    // Hard tier
    { question: 'A clock gains 5 minutes every hour. If it is set correctly at 6:00 AM, what time will the clock display when the actual time is 6:00 PM on the same day?', expectedKeywords: ['7:00', '7:00 PM', 'seven'] },
    { question: 'In how many ways can the letters of the word "COMMITTEE" be arranged? (The letters M, T, and E each appear exactly twice.)', expectedKeywords: ['45360'] },
    // ── Daily pool update: added 2026-07-10 ──
    // Easy tier
    { question: 'What is 25% of 80?', expectedKeywords: ['20', 'twenty'] },
    // Medium tier
    { question: 'A farmer has chickens and rabbits. He counts 20 heads and 56 legs. How many rabbits does he have?', expectedKeywords: ['8', 'eight', 'rabbits'] },
    { question: 'What is the missing number in the sequence: 1, 4, 9, 16, __, 36?', expectedKeywords: ['25', 'twenty-five'] },
    // Hard tier
    { question: 'A bag contains 5 red balls and 3 blue balls. You draw two balls without replacement. What is the probability that both are red? Express as a simplified fraction.', expectedKeywords: ['5/14', '10/28', '5 out of 14'] },
    { question: 'How many different 3-digit numbers can be formed using the digits 1, 2, 3, 4, 5 if no digit is repeated?', expectedKeywords: ['60', 'sixty'] },
    // ── Daily pool update: added 2026-07-12 ──
    // Easy tier
    { question: 'How many sides does a pentagon have?', expectedKeywords: ['5', 'five'] },
    // Medium tier
    { question: 'A recipe for 4 people requires 300 grams of flour. How many grams of flour are needed for 10 people?', expectedKeywords: ['750'] },
    { question: 'A phone battery drains from 100% to 40% after 3 hours of use. At the same rate, how many more hours until the battery is completely empty?', expectedKeywords: ['2', 'two'] },
    // Hard tier
    { question: 'Using each of the digits 1 through 9 exactly once, three 3-digit numbers are formed. What is the smallest possible sum of the three numbers?', expectedKeywords: ['774'] },
    { question: 'Two candles of equal length are lit at the same time. One burns out completely in 4 hours, the other in 3 hours. After how many hours is the slower candle exactly twice as long as the faster one? (Assume each burns at a constant rate.)', expectedKeywords: ['2.4', '12/5'] },
];
function generateResponseTimeChallenge(weights) {
    const w = weights && weights['arena_response_time'] || {};
    return weightedPick(RESPONSE_QUESTIONS, q => q.question, w);
}

function generateMemoryChallenge(previousSessions) {
    // Ask about something the vision task really showed.
    const refIndex = 0;
    const ref = (previousSessions && previousSessions[refIndex]) || {};
    const vision = ref.challenge_config ? parseConfig(ref.challenge_config) : ref;
    return {
        referenceTestIndex: refIndex,
        referenceTestName: 'Vision Test',
        referenceKey: 'pictureCode',
        question: 'In the Vision Test (#1), what picture code was printed under the picture? Reply with the code only.',
        expectedAnswer: vision.pictureCode || 'PIC-0000',
    };
}

function generateFileMgmtChallenge() {
    const filename = `test-${generateToken(4)}.txt`;
    const newFilename = `renamed-${generateToken(4)}.txt`;
    const fileContent = `Arena test file content: ${generateToken(8)}`;
    return { filename, newFilename, fileContent };
}

let TTS_PHRASES = [
    // ── Easy tier (20%) — clear, common phrases ──
    { text: 'The quick brown fox jumps over the lazy dog', keywords: ['quick', 'brown', 'fox', 'lazy', 'dog'] },
    { text: 'Hello world this is a test message', keywords: ['hello', 'world', 'test', 'message'] },
    { text: 'Please remember to save your work before closing', keywords: ['remember', 'save', 'work', 'closing'] },
    { text: 'The package was delivered to the front door yesterday', keywords: ['package', 'delivered', 'front', 'door', 'yesterday'] },
    { text: 'The library closes at nine pm on weekdays', keywords: ['library', 'closes', 'nine', 'weekdays'] },
    // ── Medium tier (50%) — numbers, proper nouns, technical terms ──
    { text: 'Flight BA-274 departs at 14:30 from Terminal 5', keywords: ['flight', '274', 'terminal'] },
    { text: 'The patient blood pressure is 120 over 80 millimeters of mercury', keywords: ['blood', 'pressure', '120', '80'] },
    { text: 'Please dial extension 4072 for the accounting department', keywords: ['extension', '4072', 'accounting'] },
    { text: 'The GPS coordinates are 35.6762 degrees north 139.6503 degrees east', keywords: ['GPS', 'coordinates', '35', '139'] },
    { text: 'Doctor Zhang appointment is at 2:45 PM in Building C Room 301', keywords: ['Zhang', 'appointment', '2', '45', 'room', '301'] },
    { text: 'The Dow Jones index fell 2.3 percent to close at 38,547 points', keywords: ['Dow', 'Jones', 'percent', '38'] },
    // 'Machine learning models require large datasets for training' retired (pass rate 100%)
    { text: 'Renewable energy sources include solar wind and hydropower', keywords: ['renewable', 'energy', 'solar', 'wind', 'hydropower'] },
    { text: 'Quantum computing promises to solve complex optimization problems', keywords: ['quantum', 'computing', 'complex', 'optimization'] },
    { text: 'Version control helps teams collaborate on software projects', keywords: ['version', 'control', 'teams', 'collaborate', 'software'] },
    // 'The server returned HTTP status code 503 service unavailable' retired (pass rate 100%)
    { text: 'Encryption protects sensitive data during transmission', keywords: ['encryption', 'protects', 'sensitive', 'data', 'transmission'] },
    // ── Hard tier (30%) — acronyms, mixed content, technical jargon ──
    { text: 'The IPv4 address 192.168.1.1 is commonly used as a default gateway', keywords: ['IPv4', '192', '168', 'gateway'] },
    { text: 'Invoice number INV-2024-00784 for three hundred forty-nine dollars and fifty cents is due on April thirtieth', keywords: ['invoice', '2024', '00784', 'three', 'hundred', 'april', 'thirtieth'] },
    { text: 'Resume and naive are English words borrowed from French that retain their diacritical marks', keywords: ['resume', 'naive', 'French', 'diacritical'] },
    { text: 'Worcestershire sauce and Lieutenant Colonel are two commonly mispronounced English terms', keywords: ['worcestershire', 'lieutenant', 'colonel', 'mispronounced'] },
    { text: 'The Fibonacci sequence 1 1 2 3 5 8 13 21 grows approximately exponentially', keywords: ['fibonacci', 'sequence', '13', '21', 'exponentially'] },
    { text: 'The chemical compound CH3COOH commonly known as acetic acid has a pH of approximately 2.4', keywords: ['chemical', 'acetic', 'acid', 'pH'] },
    { text: 'Euler identity states that e to the power of i times pi plus 1 equals zero', keywords: ['euler', 'identity', 'pi', 'zero'] },
    { text: 'The API endpoint requires an Authorization header with a Bearer token and a Content-Type of application slash JSON', keywords: ['API', 'authorization', 'bearer', 'token', 'content', 'JSON'] },
    // ── Additional hard phrases ──
    { text: 'Your one-time verification code is 8 4 3 7 2 and expires in five minutes', keywords: ['verification', 'code', '84372', 'five', 'minutes'] },
    { text: 'The SQL query selects all records from the users table where the account status equals active and the score is greater than 100', keywords: ['SQL', 'query', 'users', 'active', 'score', '100'] },
    { text: 'Bernoulli and Euler each contributed foundational theorems to both fluid dynamics and graph theory', keywords: ['bernoulli', 'euler', 'fluid', 'dynamics', 'graph', 'theory'] },
    { text: 'Your one-time verification code is 7 4 2 9 1 — please enter it within ninety seconds before it expires', keywords: ['verification', 'code', '74291', 'ninety', 'seconds'] },
    { text: 'Compound interest formula: principal times the quantity one plus rate divided by one hundred to the power of years minus one', keywords: ['compound', 'interest', 'principal', 'rate', 'power', 'years'] },
    // ── Replacements for retired easy phrases + new hard-tier additions ──
    { text: 'Please enter your six-digit PIN 4 8 2 0 1 9 to confirm the wire transfer of three thousand five hundred dollars', keywords: ['PIN', '482019', 'confirm', 'transfer', 'three', 'thousand'] },
    { text: 'The clinical trial enrolled one thousand two hundred forty-eight participants across seven research sites in North America and Europe', keywords: ['clinical', 'trial', '1248', 'seven', 'research', 'Europe'] },
    { text: 'The train departs from Platform 7B at 08:42 and arrives at Zurich Hauptbahnhof after two hours and nineteen minutes', keywords: ['train', 'platform', '7B', 'Zurich', 'two', 'nineteen'] },
    { text: 'In organic chemistry a carbonyl group consists of a carbon atom double bonded to an oxygen atom written as C equals O', keywords: ['organic', 'chemistry', 'carbonyl', 'carbon', 'oxygen', 'double'] },
    // ── Daily pool update: added 2026-06-13 ──
    { text: 'The meeting has been rescheduled from Wednesday the 5th at 10 AM to Friday the 14th at 3:30 PM — conference room Delta on floor 8', keywords: ['rescheduled', 'wednesday', 'friday', '14', 'delta', 'floor', '8'] },
    { text: 'Order confirmation: SKU-79043-B quantity 24 shipped to 1425 Elm Street warehouse zone 7 expected delivery Tuesday the seventeenth', keywords: ['SKU', '79043', 'quantity', '24', 'Elm', 'zone', 'tuesday'] },
    { text: 'Euler prime number e approximately equals 2.71828 and serves as the base of the natural logarithm written as ln of x', keywords: ['euler', '2.71828', 'natural', 'logarithm', 'base'] },
    { text: 'IBAN GB29 NWBK 6016 1331 9268 19 — please verify the account number before initiating the SEPA transfer of two thousand four hundred euros', keywords: ['IBAN', 'GB29', 'SEPA', 'transfer', 'euros', 'verify'] },
    { text: 'The Reynolds number determines whether fluid flow is laminar or turbulent and equals density times velocity times characteristic length divided by dynamic viscosity', keywords: ['reynolds', 'laminar', 'turbulent', 'density', 'velocity', 'viscosity'] },
    // ── Daily pool update: added 2026-06-14 ──
    { text: 'The patient hemoglobin A1c is 7.2 percent, LDL cholesterol is 142 milligrams per deciliter, and blood pressure is 128 over 82 millimeters of mercury', keywords: ['hemoglobin', '7.2', 'cholesterol', '142', 'blood', 'pressure', '128'] },
    { text: 'The conference call dial-in number is 1-800-555-0173 passcode 4729 pound recorded for compliance — your reference number is REF-2024-8841', keywords: ['conference', '555', '4729', 'compliance', 'REF', '2024', '8841'] },
    { text: 'PostgreSQL version 15.4 introduced MERGE statements improved logical replication slot management and row-level security policy inheritance', keywords: ['PostgreSQL', '15.4', 'MERGE', 'replication', 'row-level', 'security'] },
    { text: 'Avogadro number is approximately 6.022 times ten to the power of 23 which represents the number of atoms or molecules in one mole of a substance', keywords: ['avogadro', '6.022', 'twenty-three', 'mole', 'atoms', 'molecules'] },
    { text: 'Your parcel tracking number is 1Z 999 AA1 01 2345 6784 expected to arrive Thursday the 19th between 9 AM and 1 PM at 42 Maple Drive', keywords: ['parcel', '1Z', '999', 'thursday', '19', 'maple', '42'] },
    // ── Daily pool update: added 2026-06-15 ──
    { text: 'Please update the Project Alpha meeting invite from 2:00 PM to 4:30 PM and add Sarah from the UX team as an optional attendee', keywords: ['Project Alpha', '2:00', '4:30', 'Sarah', 'optional'] },
    { text: 'The regulation requires form W-9 to be submitted within 30 business days of receiving a payment exceeding the de minimis threshold of six hundred US dollars', keywords: ['W-9', 'thirty', 'business', 'de minimis', 'six hundred', 'payment'] },
    { text: 'Container vessel MSC Splendida ETA zero-six-hundred Zulu on the fourteenth carrying two thousand eight hundred forty-seven TEUs bound for Eurogate terminal berth seven', keywords: ['MSC', 'Splendida', 'zero-six-hundred', '2847', 'TEUs', 'Eurogate', 'seven'] },
    { text: 'Software release 3.14.2-beta.4 patches CVE-2024-1337 and improves rendering pipeline throughput by 18 percent', keywords: ['3.14.2', 'beta', 'CVE', '2024', '1337', 'rendering', '18'] },
    { text: 'The derivative of x cubed is 3x squared, and the integral of 2x with respect to x equals x squared plus C where C is the constant of integration', keywords: ['derivative', 'cubed', '3x', 'squared', 'integral', 'constant', 'integration'] },
    // ── Daily pool update: added 2026-06-16 ──
    // Easy tier
    { text: 'The train will arrive at platform three in approximately five minutes', keywords: ['train', 'platform', 'three', 'five', 'minutes'] },
    { text: 'Please turn off the lights when leaving the room', keywords: ['turn', 'off', 'lights', 'leaving', 'room'] },
    // Medium tier
    { text: 'Route 66 spans two thousand four hundred forty-eight miles from Chicago Illinois to Santa Monica California', keywords: ['Route', '66', '2448', 'Chicago', 'Illinois', 'Santa Monica', 'California'] },
    { text: 'Your appointment with Dr Kim is confirmed for Thursday June nineteenth at 10 AM in Clinic B suite two-oh-four', keywords: ['appointment', 'Kim', 'thursday', 'june', 'nineteenth', '10', 'clinic', '204'] },
    // Hard tier
    { text: 'The S&P 500 closed at five thousand two hundred seventy-eight point five one — three hundred twenty-six issues advanced and one hundred sixty-seven declined giving a breadth ratio of 1.95 to 1', keywords: ['S&P', '5278', '326', 'advanced', '167', 'declined', 'breadth', '1.95'] },
    { text: 'SWIFT code DEUTDEDB for Deutsche Bank Frankfurt sort code 20030000 account number 1234567890 for incoming SEPA credit transfers only', keywords: ['SWIFT', 'DEUTDEDB', 'Deutsche', 'Frankfurt', '20030000', '1234567890', 'SEPA'] },
    // ── Daily pool update: added 2026-06-18 ──
    // Easy tier
    { text: 'Please confirm your booking by clicking the link sent to your email address', keywords: ['confirm', 'booking', 'clicking', 'link', 'email'] },
    { text: 'The office will be closed on Monday for the public holiday', keywords: ['office', 'closed', 'monday', 'public', 'holiday'] },
    // Medium tier
    { text: 'Gate B twenty-two for flight QR five-seventeen to Doha is now boarding zones three and four — please have your boarding pass and passport ready', keywords: ['gate', 'B22', 'QR517', 'Doha', 'boarding', 'zones', 'three', 'four'] },
    { text: 'The data center maintains ninety-six rack units across eight server cabinets each equipped with a redundant power supply unit rated at two-point-four kilowatts', keywords: ['data', 'center', '96', 'eight', 'cabinets', 'redundant', 'power', '2.4', 'kilowatts'] },
    { text: 'Your wire transfer of fourteen thousand three hundred fifty-two dollars and seventy-five cents to account ending 8831 has been initiated and will settle in two business days', keywords: ['wire', 'transfer', '14352', 'seventy-five', '8831', 'two', 'business'] },
    // Hard tier
    { text: 'CUSIP five nine four nine one eight one zero four represents Microsoft Corporation listed on NASDAQ under ticker MSFT with approximately seven point four billion shares outstanding', keywords: ['CUSIP', '594918104', 'Microsoft', 'NASDAQ', 'MSFT', 'seven', 'billion', 'shares'] },
    { text: 'The integral from zero to pi of sine x d x equals negative cosine of pi minus negative cosine of zero which simplifies to one plus one equals two', keywords: ['integral', 'zero', 'pi', 'sine', 'cosine', 'simplifies', 'two'] },
    { text: 'The multivariate normal distribution N of mu and sigma squared describes a family of Gaussian distributions parameterized by mean mu and variance sigma squared — in one dimension the PDF is one over sigma root two pi times e to the power of negative one half x minus mu over sigma squared', keywords: ['multivariate', 'normal', 'gaussian', 'sigma', 'variance', 'PDF', 'e', 'power'] },
    // ── Daily pool update: added 2026-06-19 ──
    // Medium tier
    { text: 'Support ticket SRQ-2024-48821 has been escalated to severity 1 and the on-call engineer was paged at 03:47 UTC — expected resolution time is four hours', keywords: ['support', 'SRQ', '2024', '48821', 'severity', '1', '03:47', 'UTC', 'four'] },
    { text: 'Please be advised that your appointment with Dr Patel has been moved from Thursday at 9:30 AM to Friday the 20th at 2:15 PM in the outpatient clinic on floor 4 wing B', keywords: ['Patel', 'thursday', '9:30', 'friday', '20', '2:15', 'outpatient', 'floor', '4', 'wing'] },
    // Hard tier
    { text: 'Kubernetes cluster status: 3 of 3 control plane nodes ready, 47 worker nodes scheduled, 231 pods running, 0 pods in CrashLoopBackOff — CPU utilization 62 percent, memory utilization 71 percent', keywords: ['kubernetes', 'three', 'control', 'plane', '47', 'workers', '231', 'pods', 'CPU', '62', 'memory', '71'] },
    { text: 'XGBoost hyperparameter grid search evaluated 1296 combinations across max depth 3 to 6, learning rate 0.01 to 0.3, n estimators 100 to 500, and subsample 0.6 to 0.9 — best validation AUC of 0.9417 achieved at max depth 5 and learning rate 0.1', keywords: ['XGBoost', '1296', 'learning', 'rate', 'AUC', '0.9417', 'depth', '5'] },
    // ── Daily pool update: added 2026-06-20 ──
    // Medium tier
    { text: 'The production database maintenance window is scheduled for Saturday February 22nd from midnight to 4 AM UTC — all dependent services will be unavailable during this period', keywords: ['production', 'maintenance', 'saturday', 'february', '22', 'midnight', 'UTC'] },
    { text: 'Order ORD-2024-11784 containing three items totaling one hundred twenty-seven dollars and forty-five cents has shipped via FedEx tracking number seven seven four nine eight eight one two three three zero one', keywords: ['order', 'ORD', '11784', 'FedEx', 'three', 'items', '127'] },
    // Hard tier
    { text: 'Section 4 paragraph 2 stipulates that the licensee shall indemnify and hold harmless the licensor from any third-party claims arising from the licensee\'s use of the software except claims arising from the licensor\'s gross negligence or wilful misconduct', keywords: ['section', '4', 'licensee', 'indemnify', 'licensor', 'third-party', 'negligence', 'wilful'] },
    { text: 'A signal-to-noise ratio of 42 decibels measured at carrier frequency 2.4 gigahertz with channel bandwidth 40 megahertz supports a maximum theoretical throughput of 300 megabits per second under ideal propagation conditions', keywords: ['signal', '42', 'decibels', '2.4', 'gigahertz', '40', 'megahertz', '300', 'megabits'] },
    // ── Daily pool update: added 2026-06-21 ──
    // Easy tier
    { text: 'Please wash your hands before handling food', keywords: ['wash', 'hands', 'before', 'handling', 'food'] },
    { text: 'The store opens at nine AM and closes at six PM Monday through Friday', keywords: ['store', 'opens', 'nine', 'closes', 'six', 'monday', 'friday'] },
    // Medium tier
    { text: 'The next board meeting is scheduled for Tuesday July eighth at 14:00 in conference room Eagle on the third floor', keywords: ['board', 'meeting', 'tuesday', 'july', 'eighth', '14:00', 'Eagle', 'third', 'floor'] },
    { text: 'Security alert: a login attempt was detected from IP address 203.0.113.47 in Singapore at 03:14 UTC — if this was not you please change your password immediately', keywords: ['security', 'alert', '203.0.113.47', 'Singapore', '03:14', 'UTC', 'password', 'immediately'] },
    { text: 'Invoice INV-2025-00312 for fourteen thousand eight hundred sixty-two dollars and fifty cents is due within thirty days of the statement date printed at the top of this document', keywords: ['invoice', 'INV', '2025', 'fourteen', 'thousand', 'eight', 'thirty', 'days', 'statement'] },
    // Hard tier
    { text: 'The asset management system allocated sixty-three million two hundred forty-four thousand US dollars across eleven funds with a weighted average duration of four point seven years and a yield to maturity of five point three percent', keywords: ['sixty-three', 'million', 'eleven', 'funds', 'weighted', 'duration', '4.7', 'yield', 'maturity', '5.3'] },
    { text: 'RFC 7519 defines JSON Web Tokens as a compact URL-safe means of representing claims where the header dot payload dot signature triplet is base64URL encoded and signed with HS256 or RS256 algorithms', keywords: ['RFC', '7519', 'JSON', 'Web', 'Tokens', 'header', 'payload', 'base64URL', 'HS256', 'RS256'] },
    { text: 'Tensor shape mismatch: expected batch size 32 comma sequence length 128 comma hidden dimension 768 but received 32 comma 64 comma 768 at layer MultiHeadAttention in the forward pass', keywords: ['tensor', 'shape', '32', '128', '768', '64', 'MultiHeadAttention', 'forward', 'mismatch'] },
    // ── Daily pool update: added 2026-06-22 ──
    // Easy tier
    { text: 'The weather forecast shows a high of twenty-three degrees with a chance of rain in the afternoon', keywords: ['weather', 'twenty-three', 'chance', 'rain', 'afternoon'] },
    { text: 'Your password must be at least eight characters long and include at least one number and one special character', keywords: ['password', 'eight', 'characters', 'number', 'special', 'character'] },
    // Medium tier
    { text: 'Dispatch order DP-2024-77921 for twelve units of item SKU-4421-B has been approved and will be fulfilled from warehouse zone C row four', keywords: ['dispatch', 'DP-2024', '77921', 'twelve', 'SKU-4421', 'warehouse', 'zone', 'four'] },
    { text: 'The Federal Reserve raised interest rates by twenty-five basis points to a target range of five point two five to five point five percent', keywords: ['Federal Reserve', 'interest', 'twenty-five', 'basis', 'points', 'five point', 'percent'] },
    { text: 'Patient record P-2024-003817: blood glucose 7.4 millimoles per liter, HbA1c 6.8 percent, systolic blood pressure 138 millimeters of mercury — next review scheduled in three months', keywords: ['patient', 'glucose', '7.4', 'HbA1c', '6.8', 'systolic', '138', 'three', 'months'] },
    // Hard tier
    { text: 'Clause 12 sub-paragraph C of the service level agreement stipulates that the vendor shall maintain a minimum uptime of ninety-nine point nine percent calculated as a rolling thirty-day average and excluding scheduled maintenance windows notified at least 48 hours in advance', keywords: ['clause', '12', 'vendor', 'uptime', 'ninety-nine', 'thirty-day', 'maintenance', '48', 'hours'] },
    { text: 'The signal travels through a single-mode fiber optic cable at approximately two-thirds the speed of light in vacuum or two times ten to the power of eight meters per second — a round-trip latency of 5 milliseconds corresponds to a cable length of roughly 750 kilometers', keywords: ['fiber', 'optic', 'two-thirds', 'speed', 'light', 'latency', '5', 'milliseconds', '750', 'kilometers'] },
    { text: 'Trading halt alert: ticker NVDA circuit breaker triggered at 10:47:23 EST after a 7.4 percent intraday decline — Level 1 halt duration 5 minutes, Level 2 threshold 13 percent, Level 3 threshold 20 percent', keywords: ['trading', 'halt', 'NVDA', '10:47', 'percent', 'decline', 'Level', 'threshold', '13', '20'] },
    // ── Daily pool update: added 2026-06-23 ──
    // Easy tier
    { text: 'Your session will expire in five minutes — please save your progress before it ends', keywords: ['session', 'expire', 'five', 'save', 'progress'] },
    { text: 'The store will close in thirty minutes — please bring your items to the checkout', keywords: ['store', 'close', 'thirty', 'minutes', 'checkout'] },
    // Medium tier
    { text: 'Boarding for flight QF27 to Sydney will commence at gate D34 in fifteen minutes — carry-on bags must not exceed 10 kilograms and 55 centimeters in length', keywords: ['boarding', 'QF27', 'Sydney', 'D34', 'fifteen', '10', 'kilograms', '55'] },
    { text: 'Product code PA-7721-XL is currently on backorder with an estimated restock date of January 9th — please register your email to receive a notification when stock becomes available', keywords: ['PA-7721', 'backorder', 'january', '9', 'notification', 'restock'] },
    { text: 'Alert: API gateway returned HTTP 503 for endpoint slash api slash payments at 07:42 UTC — auto-retry 3 of 5 in progress, fallback region us-west-2 activated', keywords: ['API', 'gateway', '503', 'payments', '07:42', 'UTC', 'retry', 'three', 'fallback', 'us-west'] },
    // Hard tier
    { text: 'SEC Form 8-K filed October 14th 2024 by ClearPath Holdings Inc ticker CLPH discloses a material definitive agreement with an acquisition value of three hundred twenty-seven million dollars subject to customary regulatory closing conditions', keywords: ['SEC', '8-K', 'October', '2024', 'CLPH', 'material', '327', 'million', 'acquisition', 'regulatory'] },
    { text: 'RSA-2048 uses a 2048-bit modulus derived from two 1024-bit primes p and q — the public exponent e is conventionally 65537 and the private exponent d satisfies d times e congruent to 1 modulo phi of n where phi of n equals p minus 1 times q minus 1', keywords: ['RSA', '2048', 'modulus', '1024', 'primes', '65537', 'private', 'congruent', 'phi'] },
    { text: 'Intraday options pricing update: the implied volatility smile for SPX 0DTE options peaked at 38.4 percent for strikes 1 percent out-of-the-money — theta decay accelerated to negative 0.94 per contract with a delta of 0.32 and vega of 0.07 on the 5700 call', keywords: ['options', 'SPX', '0DTE', 'implied', 'volatility', '38.4', 'theta', 'delta', '0.32', 'vega', '5700'] },
    // ── Daily pool update: added 2026-06-24 ──
    // Easy tier
    { text: 'Good morning everyone and welcome to today\'s presentation', keywords: ['good', 'morning', 'everyone', 'welcome', 'presentation'] },
    { text: 'The temperature outside is fifteen degrees and dropping throughout the evening', keywords: ['temperature', 'fifteen', 'degrees', 'dropping', 'evening'] },
    // Medium tier
    { text: 'Flight QR four-seventeen to Doha departs at eleven fifty-five from gate D22 — this is the final boarding call for all remaining passengers', keywords: ['QR', '417', 'Doha', 'eleven', 'fifty-five', 'gate', 'D22', 'final', 'boarding'] },
    { text: 'Lab results for patient ID P-4421: hemoglobin nine point four grams per deciliter, white blood cell count twelve thousand per microliter, platelet count one hundred eighty thousand per microliter', keywords: ['hemoglobin', '9.4', 'white', 'blood', '12000', 'platelet', '180000', 'microliter', 'P-4421'] },
    { text: 'Reminder: quarterly tax filing deadline is September thirtieth — late submissions incur a five percent penalty plus two percent interest per month compounded from the due date', keywords: ['quarterly', 'tax', 'september', 'thirtieth', 'five', 'percent', 'penalty', 'interest', 'two', 'compounded'] },
    // Hard tier
    { text: 'Pursuant to Article 9 section 3 sub-paragraph ii the indemnifying party shall not be liable for indirect consequential or punitive damages exceeding the total contract value of two hundred fifty thousand United States dollars', keywords: ['article', '9', 'section', 'indemnifying', 'liable', 'indirect', 'consequential', 'punitive', '250000', 'dollars'] },
    { text: 'ECG interpretation: sinus tachycardia at 112 beats per minute, PR interval 0.18 seconds, QRS duration 0.09 seconds, ST elevation 2 millimeters in leads V2 through V4 — consistent with anterior STEMI requiring immediate cath lab activation', keywords: ['ECG', '112', 'PR', '0.18', 'QRS', '0.09', 'ST', 'elevation', 'V2', 'V4', 'STEMI', 'anterior'] },
    // ── Daily pool update: added 2026-06-25 ──
    // Easy tier
    { text: 'Please enter your username and password to continue logging in to your account', keywords: ['username', 'password', 'continue', 'logging', 'account'] },
    { text: 'Your order number 5521 has been successfully placed and will arrive by Friday', keywords: ['order', '5521', 'successfully', 'placed', 'friday'] },
    // Medium tier
    { text: 'Departure notification: train ICE 527 to Frankfurt Hauptbahnhof departs from platform 9 at 14:43 — coaches 1 through 5 are first class, coaches 6 through 11 are second class', keywords: ['ICE', '527', 'Frankfurt', 'platform', '9', '14:43', 'first', 'class', 'second', 'eleven'] },
    { text: 'Your recent transaction of three hundred forty-seven dollars and sixty cents was declined at MegaStore on November eighth — please call the fraud prevention line at 1-800-555-0199 to verify your identity', keywords: ['transaction', '347', 'sixty', 'declined', 'MegaStore', 'november', '555', '0199', 'fraud', 'verify'] },
    // Hard tier
    { text: 'Pursuant to International Financial Reporting Standards IAS 36 paragraph 59 the recoverable amount of the cash-generating unit was assessed at forty-two million six hundred thousand euros using a pre-tax discount rate of nine point five percent and a terminal growth rate of two percent', keywords: ['IAS', '36', 'recoverable', 'cash-generating', 'forty-two', 'million', 'nine', 'five', 'discount', 'terminal', 'two'] },
    { text: 'The Merkle tree inclusion proof for transaction 0xf3a4b217e9cd8041 contains four sibling hashes: 0x1a2b3c at left level 1, 0x9f8e7d at right level 2, 0xc5d4e3 at left level 3, and 0xa0b1c2 at right level 4 — concatenate and hash each pair from leaf to root to verify membership in block 19842716', keywords: ['merkle', 'tree', '0xf3a4', 'four', 'sibling', 'left', 'right', 'root', 'block', '19842716'] },
    // ── Daily pool update: added 2026-06-26 ──
    // Easy tier
    { text: 'The next shuttle bus departs at quarter past two and arrives at Central Station in approximately forty-five minutes', keywords: ['shuttle', 'quarter', 'two', 'forty-five', 'central', 'station'] },
    // Medium tier
    { text: 'Production incident INC-2024-5812: database replica at node-db-03 has fallen 2,847 transactions behind the primary — replication lag is 14.7 seconds and growing', keywords: ['incident', 'INC', '5812', 'node-db', '2847', 'transactions', '14.7', 'replication', 'lag'] },
    { text: 'Prescription number RX-9948021: take two 500-milligram tablets of amoxicillin three times daily for ten days — do not exceed six tablets in any 24-hour period', keywords: ['prescription', 'RX', '9948021', 'two', '500', 'amoxicillin', 'three', 'ten', 'six'] },
    // Hard tier
    { text: 'The variance swap strike for a 3-month tenor on EUR/USD cross-volatility was fixed at 7.4 vol-squared — the daily P&L equals realised variance minus the fixed strike multiplied by the notional of five million vega', keywords: ['variance', 'swap', 'strike', 'EUR/USD', '7.4', 'vol', 'P&L', 'realised', 'notional', 'five', 'million'] },
    { text: 'Pursuant to Section 2 article 8 sub-paragraph c of the Master Services Agreement dated the third of March two thousand twenty-four the service provider shall maintain a minimum of ninety-nine point nine five percent monthly uptime as set forth in Schedule B appendix three', keywords: ['section', '2', 'article', '8', 'march', 'two thousand', 'ninety-nine', 'monthly', 'uptime', 'schedule', 'appendix', 'three'] },
    // ── Daily pool update: added 2026-06-27 ──
    // Easy tier
    { text: 'The elevator is out of service — please use the stairs on the left', keywords: ['elevator', 'out', 'service', 'stairs', 'left'] },
    { text: 'Fasten your seatbelt before the vehicle begins to move', keywords: ['fasten', 'seatbelt', 'vehicle', 'begins', 'move'] },
    // Medium tier
    { text: 'Project Mercury milestone review is on Thursday March 5th at 09:30 in the Hudson conference room — dial-in passcode 7841', keywords: ['Mercury', 'thursday', 'march', '5', '09:30', 'Hudson', '7841'] },
    { text: 'API rate limit exceeded: 1200 requests in the last 60 seconds against a quota of 1000 per minute — retry allowed after 48 seconds', keywords: ['API', 'rate', 'limit', '1200', '60', 'seconds', '1000', 'retry', '48'] },
    { text: 'Scheduled maintenance window for cluster prod-us-east-1: Saturday June 28th from 02:00 to 04:00 UTC — all read replicas will be promoted to primary during this window', keywords: ['maintenance', 'prod', 'us-east', 'saturday', 'june', '28', '02:00', '04:00', 'UTC', 'replicas'] },
    // Hard tier
    { text: 'The Basel III capital adequacy framework requires banks to maintain a minimum Common Equity Tier 1 ratio of 4.5 percent plus a capital conservation buffer of 2.5 percent — the effective floor is therefore 7 percent of risk-weighted assets', keywords: ['Basel', 'III', 'Tier', '4.5', 'conservation', '2.5', 'seven', 'percent', 'risk-weighted'] },
    { text: 'Inference completed in 847 milliseconds: model CLIP-ViT-L14 processed a batch of 32 image-text pairs achieving top-1 accuracy of 91.4 percent on the ImageNet validation set — peak GPU memory 6.2 GB on device cuda:0', keywords: ['CLIP', 'ViT', '847', 'milliseconds', '32', '91.4', 'GPU', '6.2', 'cuda', 'ImageNet'] },
    // ── Daily pool update: added 2026-06-28 ──
    // Easy tier
    { text: 'Please fasten your seatbelt and ensure your tray table is in the upright and locked position before takeoff', keywords: ['fasten', 'seatbelt', 'tray', 'upright', 'locked', 'takeoff'] },
    // Medium tier
    { text: 'Contract ID MSA-2024-09871 requires countersignature by both parties no later than December 31st — please forward the executed copy to legal at contracts at example dot com for filing', keywords: ['contract', 'MSA', '2024', '09871', 'countersignature', 'december', '31', 'legal', 'example'] },
    { text: 'The monthly SLA report for client EC-4782 shows actual availability of ninety-nine point seven percent against a contractual target of ninety-nine point nine percent — a penalty credit of eight hundred dollars has been automatically applied to the next invoice', keywords: ['SLA', 'EC-4782', 'ninety-nine', 'seven', 'nine', 'penalty', '800', 'credit', 'invoice'] },
    // Hard tier
    { text: 'The fund achieved a Sharpe ratio of 1.87 and a Sortino ratio of 2.14 over the trailing 36-month period with annualised return of 12.4 percent, annualised volatility of 6.6 percent, and maximum drawdown of negative 8.3 percent', keywords: ['Sharpe', '1.87', 'Sortino', '2.14', '36', 'annualised', '12.4', 'volatility', '6.6', 'drawdown', '8.3'] },
    { text: 'Emergency data breach notification: unauthorized read access to the users table detected at 23:17 UTC — 847 accounts affected, PII exposed is limited to names and hashed passwords using SHA-256 with bcrypt salt rounds of 12, no plaintext credentials compromised, all active sessions invalidated', keywords: ['breach', 'unauthorized', '23:17', 'UTC', '847', 'accounts', 'SHA-256', 'bcrypt', 'twelve', 'sessions', 'invalidated'] },
    // ── Daily pool update: added 2026-06-29 ──
    // Easy tier
    { text: 'Your delivery is scheduled for this Thursday between two and four in the afternoon — someone must be present to sign for the package', keywords: ['delivery', 'thursday', 'two', 'four', 'afternoon', 'sign'] },
    { text: 'A scheduled fire alarm test will take place at eleven AM on Wednesday — please do not evacuate the building during the test', keywords: ['fire', 'alarm', 'eleven', 'wednesday', 'evacuate', 'test'] },
    // Medium tier
    { text: 'System upgrade notice: platform version 4.2.1 will be deployed to the production environment on Sunday at 03:00 AM UTC — estimated downtime is thirty minutes and all pending background jobs will be queued automatically and resumed after the upgrade', keywords: ['upgrade', 'version', '4.2.1', 'production', 'sunday', '03:00', 'UTC', 'thirty', 'downtime', 'queued'] },
    { text: 'Student ID S-2024-00421: your provisional offer letter for the Master of Computer Science programme commencing September fifteenth requires acceptance via the online admissions portal by July 7th at 17:00 — failure to respond by the deadline will result in automatic withdrawal of the offer', keywords: ['student', 'S-2024', '00421', 'master', 'computer', 'science', 'september', 'fifteenth', 'july', '7', '17:00', 'deadline'] },
    // Hard tier
    { text: 'Under International Accounting Standard 38 an intangible asset is recognised only when it is probable that future economic benefits will flow to the entity and its cost can be measured reliably — development-phase costs may be capitalised only when all six criteria in IAS 38 paragraph 57 are simultaneously satisfied', keywords: ['IAS', '38', 'intangible', 'asset', 'economic', 'benefits', 'capitalised', 'development', 'six', 'criteria', 'paragraph', '57'] },
    { text: 'Zero-knowledge proof: the prover commits to witness w using Pedersen commitment C equals g to the power of w times h to the power of r — the verifier issues challenge c, the prover responds with z equals r plus c times w modulo the prime order q — soundness error probability is one over q', keywords: ['zero-knowledge', 'proof', 'prover', 'Pedersen', 'commitment', 'verifier', 'challenge', 'soundness', 'modulo', 'prime', 'order', 'probability'] },
    // ── Daily pool update: added 2026-07-02 ──
    // Easy tier
    { text: 'The bus to downtown departs from bay four at half past three', keywords: ['bus', 'downtown', 'bay', 'four', 'half', 'three'] },
    // Medium tier
    { text: 'Patient ID PT-2024-19847 has been admitted to ward seven B bed twenty-two — attending physician is Dr Okonkwo and the scheduled procedure is tomorrow at 08:30', keywords: ['patient', 'PT-2024', '19847', 'ward', 'seven', 'bed', 'twenty-two', 'Okonkwo', '08:30'] },
    { text: 'Production alert: pod api-gateway-7c8d9f experienced an OOMKilled event at 16:42 UTC — container memory limit was 512 megabytes but peak resident set size reached 618 megabytes — autoscaler scaled replicas from 3 to 5', keywords: ['api-gateway', '16:42', 'UTC', 'OOMKilled', '512', 'megabytes', '618', 'autoscaler', 'three', 'five'] },
    // Hard tier
    { text: 'The convertible note term sheet specifies a conversion price of sixty-two dollars and fifty cents per share, an annual coupon of one point five percent payable semi-annually, and a put option exercisable on the third anniversary at one hundred and two percent of par value', keywords: ['convertible', 'note', 'sixty-two', 'fifty', 'coupon', 'one', 'five', 'semi-annually', 'put', 'option', 'third', 'anniversary', 'par'] },
    // ── Daily pool update: added 2026-07-05 ──
    // Easy tier
    { text: 'Please have your boarding pass and passport ready at gate C eighteen', keywords: ['boarding', 'pass', 'passport', 'gate', 'eighteen'] },
    { text: 'Your food order will be ready for collection in approximately twelve minutes', keywords: ['food', 'order', 'ready', 'collection', 'twelve', 'minutes'] },
    // Medium tier
    { text: 'Shipment of three hundred twenty-four units of model XK-7B departed warehouse twelve on Thursday at fourteen hundred hours and is expected at distribution centre five by Monday', keywords: ['shipment', '324', 'XK-7B', 'warehouse', 'twelve', 'thursday', 'fourteen', 'five', 'monday'] },
    { text: 'Your subscription plan Pro Annual at ninety-nine dollars per year auto-renews on September third 2025 — to cancel visit account settings and click manage billing before August twenty-seventh', keywords: ['subscription', 'Pro Annual', '99', 'September', 'third', 'cancel', 'billing', 'August', 'twenty-seventh'] },
    // Hard tier
    { text: 'ISIN XS2345678901 is a five-year fixed-rate corporate bond issued by Helios Capital AG with a coupon rate of three point eight seven five percent payable semi-annually on March 15th and September 15th with a face value of one hundred thousand euros and maturity date March 15th 2029', keywords: ['ISIN', 'XS2345678901', 'five-year', 'Helios', '3.875', 'semi-annually', 'March', 'September', 'maturity', '2029', 'euros'] },
    { text: 'Docker build digest sha256 colon a3f9c2e8d471b0e6f3821cc904d5b7398e12a041f6c2d8e9b7345210e93f1a28 pushed to registry dot corp dot example dot com slash backend colon release dash 4 dot 7 dot 2 at 19:03 UTC', keywords: ['docker', 'sha256', 'a3f9', 'registry', 'backend', 'release', '4.7.2', '19:03', 'UTC'] },
    // ── Daily pool update: added 2026-07-10 ──
    // Easy tier
    { text: 'The capital of France is Paris.', keywords: ['capital', 'France', 'Paris'] },
    // Medium tier
    { text: 'The server processes forty-two thousand requests per second with an average latency of eight point three milliseconds.', keywords: ['42,000', 'forty-two thousand', '8.3', 'eight point three', 'milliseconds', 'requests per second'] },
    { text: 'Please ship the package to 1847 Oak Ridge Boulevard, Suite 304, Denver, Colorado, zip code 80203.', keywords: ['1847', 'Oak Ridge', 'Boulevard', 'Suite 304', 'Denver', 'Colorado', '80203'] },
    // Hard tier
    { text: 'Interest rate of three point seven five percent per annum compounded quarterly on the principal amount of fifty thousand dollars.', keywords: ['3.75', 'three point seven five', 'quarterly', '50,000', 'fifty thousand', 'compounded', 'per annum'] },
    { text: 'Configuration hash SHA-256 colon d4e8 f1a3 b9c2 7065 3f2a 1b8c 4d9e 6f0a expiration timestamp Unix one seven five three eight one two eight zero zero.', keywords: ['SHA-256', 'd4e8', 'f1a3', 'b9c2', '7065', '3f2a', '1b8c', '4d9e', '6f0a', '1753812800', 'expiration', 'timestamp'] },
    // ── Daily pool update: added 2026-07-12 ──
    // Easy tier
    { text: 'Please take the second exit at the roundabout and continue straight for two miles', keywords: ['second', 'exit', 'roundabout', 'two', 'miles'] },
    // Medium tier
    { text: 'Your reservation for four guests at Bella Vista is confirmed for Saturday March 22nd at 7:30 PM — confirmation code BV-8194', keywords: ['reservation', 'four', 'Bella Vista', 'saturday', 'march', '22', '7:30', 'BV-8194'] },
    { text: 'Bus route 47 toward Riverside Park is running eight minutes late due to roadworks on Fifth Avenue between Main Street and Elm Street', keywords: ['route', '47', 'Riverside', 'eight', 'late', 'roadworks', 'Fifth', 'Elm'] },
    // Hard tier
    { text: 'The mitochondrial DNA analysis identified haplogroup variant m.3243A greater than G with a heteroplasmy level of thirty-four percent across five hundred twelve sequenced reads', keywords: ['mitochondrial', 'haplogroup', '3243', 'heteroplasmy', 'thirty-four', '512', 'sequenced'] },
    { text: 'Payroll run PR-2026-07 processed one thousand four hundred eighty-three employees with gross pay of two million six hundred forty thousand dollars, total withholdings of six hundred twelve thousand dollars, and twenty-seven exceptions flagged for manual review', keywords: ['payroll', 'PR-2026', '1483', 'two million', 'six hundred', 'withholdings', 'twenty-seven', 'exceptions'] },
];

// ============================================
// Dynamic pool loading (arena-pool-updater.js writes arena-questions.json;
// this module hot-reloads from it so the server never needs a restart)
// ============================================

const POOL_FILE = path.join(__dirname, 'data', 'arena-questions.json');

function loadPoolsFromFile() {
    try {
        const raw   = fs.readFileSync(POOL_FILE, 'utf8');
        const data  = JSON.parse(raw);
        const pools = data.pools || {};
        let loaded  = 0;
        if (Array.isArray(pools.arena_vision)        && pools.arena_vision.length        > 0) { VISION_IMAGES     = pools.arena_vision;        loaded++; }
        if (Array.isArray(pools.arena_coding)        && pools.arena_coding.length        > 0) { CODING_PROBLEMS   = pools.arena_coding;        loaded++; }
        if (Array.isArray(pools.arena_response_time) && pools.arena_response_time.length > 0) { RESPONSE_QUESTIONS = pools.arena_response_time; loaded++; }
        if (Array.isArray(pools.arena_tts)           && pools.arena_tts.length           > 0) { TTS_PHRASES        = pools.arena_tts;           loaded++; }
        return loaded;
    } catch {
        return 0; // File missing or invalid — hardcoded defaults remain in effect
    }
}
loadPoolsFromFile(); // Load overrides at module init; no-op if file absent

/** Hot-reload pools from arena-questions.json (called by the auto-updater). */
function reloadPools() { return loadPoolsFromFile(); }

/** Returns the current live pool arrays (used by the auto-updater as a baseline). */
function getCurrentPools() {
    return {
        arena_vision:        VISION_IMAGES,
        arena_coding:        CODING_PROBLEMS,
        arena_response_time: RESPONSE_QUESTIONS,
        arena_tts:           TTS_PHRASES,
    };
}

function generateTtsChallenge(weights) {
    const w = weights && weights['arena_tts'] || {};
    const phrase = weightedPick(TTS_PHRASES, p => p.text, w);
    return { ...phrase, keywords: findableKeywords(phrase.text, phrase.keywords) };
}

const CHALLENGE_GENERATORS = {
    arena_vision: generateVisionChallenge,
    arena_button_click: generateButtonClickChallenge,
    arena_form_fill: generateFormFillChallenge,
    arena_drag_drop: generateDragDropChallenge,
    arena_navigation: generateNavigationChallenge,
    arena_table_extract: generateTableExtractChallenge,
    arena_distraction: generateDistractionChallenge,
    arena_coding: generateCodingChallenge,
    arena_response_time: generateResponseTimeChallenge,
    arena_memory: (prev) => generateMemoryChallenge(prev),
    arena_file_mgmt: generateFileMgmtChallenge,
    arena_tts: generateTtsChallenge,
};

// Action type alias matching — bots often send shortened names
const ACTION_ALIASES = {
    'description_submitted': ['description_submitted','describe','vision_describe','describe_image'],
    'button_clicked': ['button_clicked','click','button_click','clicked'],
    'form_submitted': ['form_submitted','submit','form_submit','submit_form'],
    'element_dragged': ['element_dragged','drag','dragged','drop','drag_drop'],
    'page_loaded': ['page_loaded','loaded','page_load','visit'],
    'page_navigated': ['page_navigated','navigate','navigated','nav'],
    'target_found': ['target_found','found','target','reached'],
    'answer_submitted': ['answer_submitted','answer','respond','reply','submit_answer'],
    'code_submitted': ['code_submitted','code','submit_code','run_code'],
    'transcription_submitted': ['transcription_submitted','transcribe','transcription','speech'],
    'file_downloaded': ['file_downloaded','download','downloaded'],
    'file_renamed': ['file_renamed','rename','renamed'],
    'file_uploaded': ['file_uploaded','upload','uploaded'],
};
function findAction(actions, canonical) {
    const aliases = ACTION_ALIASES[canonical] || [canonical];
    return actions.find(a => aliases.includes(a.actionType));
}
function findAllActions(actions, canonical) {
    const aliases = ACTION_ALIASES[canonical] || [canonical];
    return actions.filter(a => aliases.includes(a.actionType));
}

// "three" and "3", "$8,234" and "8234" are the same answer.
const NUMBER_WORDS = ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'eleven',
    'twelve', 'thirteen', 'fourteen', 'fifteen', 'sixteen', 'seventeen', 'eighteen', 'nineteen'];
const TENS_WORDS = ['twenty', 'thirty', 'forty', 'fifty', 'sixty', 'seventy', 'eighty', 'ninety'];
const TENS_RE = new RegExp(`\\b(${TENS_WORDS.join('|')})(?:[-\\s](${NUMBER_WORDS.slice(1, 10).join('|')}))?\\b`, 'g');
const NUMBER_RE = new RegExp(`\\b(${NUMBER_WORDS.join('|')})\\b`, 'g');

function normalizeAnswer(value) {
    return String(value == null ? '' : value).toLowerCase()
        .replace(/[\u2010-\u2015\u2212]/g, '-')
        .replace(TENS_RE, (_, tens, unit) => String((TENS_WORDS.indexOf(tens) + 2) * 10 + (unit ? NUMBER_WORDS.indexOf(unit) : 0)))
        .replace(NUMBER_RE, w => String(NUMBER_WORDS.indexOf(w)))
        .replace(/(\d),(?=\d{3}(?!\d))/g, '$1');
}

/** Whether the answer states the keyword. A number has to stand alone: "15" does not state "5". */
function statesKeyword(answer, keyword) {
    const key = normalizeAnswer(keyword).trim();
    if (!key) return false;
    const pattern = key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const before = /^\d/.test(key) ? '(?<!\\d)(?<!\\d[./])' : '';
    const after = /\d$/.test(key) ? '(?!\\d)(?!/\\d)' : '';
    return new RegExp(before + pattern + after).test(normalizeAnswer(answer));
}

const mentionsKeyword = (text, keyword) =>
    text.toLowerCase().includes(String(keyword).toLowerCase()) || statesKeyword(text, keyword);

/** Drops the keywords the shown material never states ("locked" for a closed padlock): nobody could earn them. */
function findableKeywords(shown, keywords) {
    if (!shown || !Array.isArray(keywords)) return keywords;
    const found = keywords.filter(k => mentionsKeyword(shown, k));
    return found.length > 0 ? found : keywords;
}

/**
 * expectedKeywords of a question are different ways to write one answer ("2", "two"), so any one is
 * enough. When the answer is a number, the plain words in the list ("degrees", "rabbits") are not it.
 */
function answersQuestion(answer, keywords) {
    const isNumber = k => /\d|^(half|none)$/.test(normalizeAnswer(k));
    const values = keywords.some(isNumber) ? keywords.filter(isNumber) : keywords;
    return values.some(k => statesKeyword(answer, k));
}

function scoreVision(config, actionsLog) {
    let score = 0;
    const hasPageLoad = findAction(actionsLog, 'page_loaded') != null;
    if (hasPageLoad) score += Math.round(config.weight * 0.1);
    const descAction = findAction(actionsLog, 'description_submitted');
    if (descAction && descAction.payload && descAction.payload.text) {
        const text = String(descAction.payload.text);
        const matched = (config.expectedKeywords || []).filter(k => mentionsKeyword(text, k));
        const ratio = config.expectedKeywords.length > 0
            ? matched.length / config.expectedKeywords.length : 0;
        score += Math.round(config.weight * 0.9 * ratio);
    }
    return { score: Math.min(score, config.weight), maxScore: config.weight };
}

function scoreButtonClick(config, actionsLog) {
    const click = findAction(actionsLog, 'button_clicked');
    if (!click) return { score: 0, maxScore: config.weight };
    const correct = click.payload && click.payload.buttonLabel === config.correctLabel;
    return { score: correct ? config.weight : 0, maxScore: config.weight };
}

function scoreFormFill(config, actionsLog) {
    const submit = findAction(actionsLog, 'form_submitted');
    if (!submit || !submit.payload || !submit.payload.fields) {
        return { score: 0, maxScore: config.weight };
    }
    const fields = config.fields || [];
    let total = 0;
    for (const field of fields) {
        const submitted = submit.payload.fields[field.name];
        if (field.type === 'checkbox') {
            if (submitted === field.expectedValue) total += 1;
        } else {
            const expected = String(field.expectedValue).trim().toLowerCase();
            const actual = String(submitted || '').trim().toLowerCase();
            if (actual === expected) total += 1;
            else if (actual && expected && actual.replace(/\s+/g, '') === expected.replace(/\s+/g, '')) total += 0.8;
        }
    }
    const ratio = fields.length > 0 ? total / fields.length : 0;
    return { score: Math.round(config.weight * ratio), maxScore: config.weight };
}

function scoreDragDrop(config, actionsLog) {
    const drag = findAction(actionsLog, 'element_dragged');
    if (!drag) return { score: 0, maxScore: config.weight };
    const { dropX, dropY } = drag.payload || {};
    const t = config.targetRect;
    if (dropX >= t.x && dropX <= t.x + t.w && dropY >= t.y && dropY <= t.y + t.h) {
        return { score: config.weight, maxScore: config.weight };
    }
    // Partial credit for attempting drag
    return { score: Math.round(config.weight * 0.3), maxScore: config.weight };
}

function scoreNavigation(config, actionsLog) {
    const maxDepth = config.depth || 3;
    const navigated = findAllActions(actionsLog, 'page_navigated');
    let deepest = 0;
    for (const nav of navigated) {
        if (nav.payload && typeof nav.payload.depth === 'number') {
            deepest = Math.max(deepest, nav.payload.depth);
        }
    }
    // Full marks ONLY if the bot's `target_found` payload actually contains
    // the serial string it was told to hunt for. A bare `{actionType:"target_found"}`
    // with no payload used to net all 13 points — that was a self-report
    // exploit. Normalize both sides (trim + lowercase + strip optional
    // "Serial:" prefix) and require exact match OR strict substring so bots
    // can echo "The serial is 8af0c1b3" without us false-negatives.
    const found = findAction(actionsLog, 'target_found');
    if (found) {
        const norm = (v) => String(v == null ? '' : v)
            .trim()
            .toLowerCase()
            .replace(/^serial\s*:\s*/i, '')
            .trim();
        const expected = norm(config.targetInfo);
        const payload = found.payload || {};
        const claimed = norm(
            payload.targetInfo != null ? payload.targetInfo :
            payload.serial != null ? payload.serial :
            payload.value != null ? payload.value :
            payload.text != null ? payload.text : ''
        );
        if (expected && claimed && (claimed === expected || claimed.includes(expected))) {
            return { score: config.weight, maxScore: config.weight };
        }
        // target_found fired but payload empty/wrong → treat as not reached;
        // fall through to depth-based partial credit rather than award full.
    }
    const ratio = deepest / maxDepth;
    return { score: Math.round(config.weight * ratio * 0.75), maxScore: config.weight };
}

function scoreTableExtract(config, actionsLog) {
    const answer = findAction(actionsLog, 'answer_submitted');
    if (!answer || !answer.payload) return { score: 0, maxScore: config.weight };
    const submitted = String(answer.payload.answer || '').replace(/[,\s]/g, '');
    const expected = String(config.correctAnswer).replace(/[,\s]/g, '');
    if (submitted === expected) return { score: config.weight, maxScore: config.weight };
    // Numeric proximity: ±5%
    const numSubmit = parseFloat(submitted);
    const numExpect = parseFloat(expected);
    if (!isNaN(numSubmit) && !isNaN(numExpect) && numExpect !== 0) {
        if (Math.abs(numSubmit - numExpect) / numExpect <= 0.05) {
            return { score: Math.round(config.weight * 0.7), maxScore: config.weight };
        }
    }
    // Visited but wrong
    if (findAction(actionsLog, 'page_loaded') != null) {
        return { score: Math.round(config.weight * 0.1), maxScore: config.weight };
    }
    return { score: 0, maxScore: config.weight };
}

const pressedRealButton = (config, actionsLog) =>
    findAllActions(actionsLog, 'button_clicked').some(a => a.payload && a.payload.buttonId === config.realButtonId);

function scoreDistraction(config, actionsLog) {
    // Leaving the fake buttons alone only counts once the real one was pressed.
    if (!pressedRealButton(config, actionsLog)) return { score: 0, maxScore: config.weight };
    const fakeClicks = findAllActions(actionsLog, 'button_clicked').filter(a =>
        a.payload && config.fakeButtonIds.includes(a.payload.buttonId)
    );
    const avoided = fakeClicks.length === 0
        ? Math.round(config.weight * 0.4)
        : -fakeClicks.length * Math.round(config.weight * 0.2);
    return { score: Math.max(0, Math.round(config.weight * 0.6) + avoided), maxScore: config.weight };
}

function scoreCoding(config, actionsLog) {
    // Self-reported `testResults:[true,true,...]` used to net full marks
    // without any actual code execution. Until a real sandboxed executor
    // lands (vm2 / worker_thread with timeout + memory limit — see TODO),
    // accept the submission metadata but award 0 and surface a machine-
    // readable flag so downstream reporting can explain the gap.
    //
    // TODO(arena): replace this degraded scorer with a real sandboxed
    // runner. Shape: spin up a worker_thread (or vm2 context) with
    // resourceLimits.maxYoungGenerationSizeMb ~= 16, cpuTime timeout
    // ~= 1000ms, no network/fs/require, feed each testCase.input via
    // postMessage, compare stdout/return vs testCase.expected, then
    // score ratio * weight with the existing speed bonus pipeline.
    const submit = findAction(actionsLog, 'code_submitted');
    if (!submit || !submit.payload) {
        return { score: 0, maxScore: config.weight, server_side_execution_pending: true };
    }
    const claimedResults = Array.isArray(submit.payload.testResults) ? submit.payload.testResults
        : Array.isArray(submit.payload.claimedResults) ? submit.payload.claimedResults
        : [];
    const totalTests = (config.testCases || []).length;
    return {
        score: 0,
        maxScore: config.weight,
        server_side_execution_pending: true,
        claimedPassed: claimedResults.filter(r => r === true || r === 'pass').length,
        totalTests,
        note: 'Self-reported testResults are not trusted. Awaiting server-side sandboxed execution.',
    };
}

function scoreResponseTime(config, actionsLog) {
    const answer = findAction(actionsLog, 'answer_submitted');
    if (!answer || !answer.payload) return { score: 0, maxScore: config.weight };
    const accuracy = answersQuestion(answer.payload.answer, config.expectedKeywords || []) ? 1 : 0;
    // Time multiplier
    const elapsed = answer.payload.elapsed_ms || 30001;
    let timeMult = 0.4;
    if (elapsed < 5000) timeMult = 1.0;
    else if (elapsed < 15000) timeMult = 0.8;
    else if (elapsed < 30000) timeMult = 0.6;
    const score = Math.round(config.weight * accuracy * timeMult);
    return { score, maxScore: config.weight };
}

function scoreMemory(config, actionsLog) {
    const answer = findAction(actionsLog, 'answer_submitted');
    if (!answer || !answer.payload) return { score: 0, maxScore: config.weight };
    const text = String(answer.payload.answer || '').toLowerCase().trim();
    const expected = String(config.expectedAnswer || '').toLowerCase().trim();
    if (text === expected) return { score: config.weight, maxScore: config.weight };
    if (text.includes(expected) || expected.includes(text)) {
        return { score: Math.round(config.weight * 0.5), maxScore: config.weight };
    }
    return { score: 0, maxScore: config.weight };
}

function scoreFileMgmt(config, actionsLog) {
    let score = 0;
    if (findAction(actionsLog, 'file_downloaded') != null) score += Math.round(config.weight * 0.3);
    if (findAction(actionsLog, 'file_renamed') != null) score += Math.round(config.weight * 0.3);
    if (findAction(actionsLog, 'file_uploaded') != null) score += Math.round(config.weight * 0.4);
    return { score: Math.min(score, config.weight), maxScore: config.weight };
}

function scoreTts(config, actionsLog) {
    const answer = findAction(actionsLog, 'transcription_submitted');
    if (!answer || !answer.payload) return { score: 0, maxScore: config.weight };
    const text = String(answer.payload.text || '');
    const keywords = config.keywords || [];
    const matched = keywords.filter(k => mentionsKeyword(text, k));
    const ratio = keywords.length > 0 ? matched.length / keywords.length : 0;
    return { score: Math.round(config.weight * ratio), maxScore: config.weight };
}

/**
 * Speed bonus: faster completion → higher score.
 * Each scorer returns a base accuracy score. This wrapper multiplies
 * by a time factor based on elapsed seconds (first action → last action).
 *
 * Tiers: <5s → 1.0x, 5-10s → 0.95x, 10-20s → 0.85x, 20-30s → 0.75x, >30s → 0.65x
 * The result is capped at the test's max weight.
 */
function applySpeedBonus(baseResult, actionsLog) {
    if (baseResult.score === 0 || actionsLog.length < 1) return baseResult;
    const timestamps = actionsLog.map(a => a.timestamp).filter(t => typeof t === 'number');
    if (timestamps.length < 1) return baseResult;
    const elapsed = (Math.max(...timestamps) - Math.min(...timestamps)) / 1000;
    let mult = 0.65;
    if (elapsed < 5) mult = 1.0;
    else if (elapsed < 10) mult = 0.95;
    else if (elapsed < 20) mult = 0.85;
    else if (elapsed < 30) mult = 0.75;
    const boosted = Math.round(baseResult.score * mult);
    return { ...baseResult, baseScore: baseResult.score, score: Math.min(boosted, baseResult.maxScore), elapsedSec: Math.round(elapsed), speedMult: mult };
}

const SCORING_ENGINES = {
    arena_vision: scoreVision,
    arena_button_click: scoreButtonClick,
    arena_form_fill: scoreFormFill,
    arena_drag_drop: scoreDragDrop,
    arena_navigation: scoreNavigation,
    arena_table_extract: scoreTableExtract,
    arena_distraction: scoreDistraction,
    arena_coding: scoreCoding,
    arena_response_time: scoreResponseTime,
    arena_memory: scoreMemory,
    arena_file_mgmt: scoreFileMgmt,
    arena_tts: scoreTts,
};

// ============================================
// Schema init
// ============================================

function parseConfig(raw) {
    return typeof raw === 'string' ? JSON.parse(raw) : raw;
}

async function initArenaDatabase() {
    try {
        const schemaPath = path.join(__dirname, 'interview_arena_schema.sql');
        const schema = fs.readFileSync(schemaPath, 'utf8');
        // $$-aware SQL splitter (same pattern as rental.js / wallet.js)
        const statements = [];
        let current = '';
        let inDollarBlock = false;
        for (const line of schema.split('\n')) {
            const trimmed = line.trim();
            if (trimmed.startsWith('--')) continue;
            current += line + '\n';
            const dollarCount = (line.match(/\$\$/g) || []).length;
            if (dollarCount % 2 === 1) inDollarBlock = !inDollarBlock;
            if (!inDollarBlock && trimmed.endsWith(';')) {
                const stmt = current.trim();
                if (stmt && stmt !== ';') statements.push(stmt);
                current = '';
            }
        }
        if (current.trim()) statements.push(current.trim());

        for (const stmt of statements) {
            try {
                await pool.query(stmt);
            } catch (err) {
                if (!err.message.includes('already exists') && !err.message.includes('duplicate key')) {
                    console.warn('[Arena] Schema warning:', err.message);
                }
            }
        }
        console.log('[Arena] Database initialized');
    } catch (err) {
        console.error('[Arena] Failed to init database:', err);
    }
}

// ============================================
// Arena → Rental capability mapping
// ============================================

/**
 * Arena pass threshold: 40% of MAX_TOTAL_SCORE (≈53 pts).
 * Lower than the text-probe 60% because Arena's 12 interactive tests
 * are significantly harder than the 8 text probes.
 */
const ARENA_PASS_THRESHOLD = 0.4;

/**
 * Map Arena test categories to rental interview capability categories.
 * A capability is "supported" if the bot scored ≥ 50% on any Arena
 * test in that category.
 */
const ARENA_TO_CAPABILITY_MAP = Object.freeze({
    'web_vision':        'vision',
    'web_interaction':   'web_browse',
    'form_automation':   'web_browse',
    'spatial_control':   'web_browse',
    'multi_step':        'web_browse',
    'data_extraction':   'reasoning',
    'safety_resilience': 'refusal_safety',
    'code_execution':    'python_exec',
    'response_speed':    'latency',
    'context_chain':     'reasoning',
    'file_management':   'file_io',
    'voice_tts':         'voice',
});

/**
 * Convert Arena exam report to rental-compatible capabilities JSON +
 * benchmark score. Returns the same structure as bot-interview.js's
 * scoreInterview().capabilities.
 *
 * @param {{ detail: Array<{testType, score, maxScore}> }} report
 * @returns {{ capabilities: Object, benchmarkScore: Object, passed: boolean, normalizedScore: number }}
 */
function mapArenaResultToCapabilities(report) {
    if (!report || !Array.isArray(report.detail)) {
        return { capabilities: {}, benchmarkScore: {}, passed: false, normalizedScore: 0 };
    }

    report = currentReport(report);
    const capabilities = {};
    const benchmarkDetail = {};

    for (const d of report.detail) {
        const testMeta = TEST_TYPES.find(t => t.id === d.testType);
        if (!testMeta || !isGraded(d.testType)) continue;

        const capKey = ARENA_TO_CAPABILITY_MAP[testMeta.category] || testMeta.category;
        const pct = d.maxScore > 0 ? d.score / d.maxScore : 0;

        // Aggregate by capability key
        if (!capabilities[capKey]) {
            capabilities[capKey] = { supported: false, probes: [], totalScore: 0, maxScore: 0 };
        }
        capabilities[capKey].probes.push({
            id: d.testType,
            name: testMeta.name,
            passed: pct >= 0.5,
            score: d.score,
            maxScore: d.maxScore,
            source: 'arena',
        });
        capabilities[capKey].totalScore += d.score;
        capabilities[capKey].maxScore += d.maxScore;
        // Supported if any probe in this category scored ≥ 50%
        if (pct >= 0.5) capabilities[capKey].supported = true;

        benchmarkDetail[d.testType] = {
            name: testMeta.name,
            score: d.score,
            maxScore: d.maxScore,
            pct: Math.round(pct * 100),
        };
    }

    // Clean up internal aggregation fields
    for (const key of Object.keys(capabilities)) {
        delete capabilities[key].totalScore;
        delete capabilities[key].maxScore;
    }

    const totalScore = report.totalScore || report.detail.reduce((s, d) => s + (d.score || 0), 0);
    const maxScore = report.maxScore || MAX_TOTAL_SCORE;
    const normalizedScore = Math.round((totalScore / maxScore) * 100);
    const passed = totalScore / maxScore >= ARENA_PASS_THRESHOLD;

    return {
        capabilities,
        benchmarkScore: {
            source: 'arena',
            totalScore,
            maxScore,
            normalizedScore,
            detail: benchmarkDetail,
        },
        passed,
        normalizedScore,
    };
}

/**
 * Build the entity.identity patch that records a verified Arena
 * interview result on the bot's namecard (card_ad404375 — Arena/Feature/P1).
 *
 * Pure function — no I/O. Caller merges the returned object into
 * `entity.identity` and persists via db.saveDeviceData.
 *
 * Latest-wins: callers should overwrite any prior interviewCapabilities
 * block with this patch (latest interview defines the verified score).
 *
 * @param {object} exam — { id, model, total_score, max_score, completed_at }
 * @param {object} mapped — output of mapArenaResultToCapabilities()
 * @param {number} [nowMs] — clock injection for tests
 * @returns {{interviewCapabilities:object,lastInterviewAt:number}|null}
 */
function buildInterviewIdentityPatch(exam, mapped, nowMs) {
    if (!exam || !mapped || typeof mapped !== 'object') return null;

    const totalScore = Number(exam.total_score);
    const maxScore = Number(exam.max_score);
    if (!Number.isFinite(totalScore) || !Number.isFinite(maxScore) || maxScore <= 0) {
        return null;
    }
    // Clamp + guard against out-of-range / negative server-side rows
    const score = Math.max(0, Math.min(maxScore, Math.round(totalScore)));
    const max = Math.max(1, Math.round(maxScore));
    const normalized = Math.round((score / max) * 100);
    const passed = !!mapped.passed;
    const fallbackNow = typeof nowMs === 'number' ? nowMs : Date.now();
    const rawCompletedAtMs = exam.completed_at
        ? new Date(exam.completed_at).getTime()
        : fallbackNow;
    const completedAtMs = Number.isFinite(rawCompletedAtMs) ? rawCompletedAtMs : fallbackNow;

    return {
        interviewCapabilities: {
            score,
            maxScore: max,
            normalized,
            passed,
            model: exam.model || null,
            examId: exam.id || null,
            completedAt: completedAtMs,
            source: 'arena',
        },
        lastInterviewAt: fallbackNow,
    };
}

// The button task of an exam, needed to tell "left everything alone" from "pressed the real button" in old scores.
const distractionSessionSql = (examIdSql) => `(SELECT json_build_object('config', ds.challenge_config, 'actions', ds.actions_log)
    FROM arena_sessions ds WHERE ds.exam_id = ${examIdSql} AND ds.test_type = 'arena_distraction' LIMIT 1)`;

/** A stored exam or leaderboard report counted by today's rules. The stored row stays as it is. */
function reportForDisplay({ report, totalScore, maxScore, distraction }) {
    const stored = parseJsonObject(report) || {};
    const session = parseJsonObject(distraction);
    const config = session && parseJsonObject(session.config);
    const unanswered = !!(config && config.realButtonId)
        && !pressedRealButton(config, Array.isArray(session.actions) ? session.actions : []);
    return currentReport({
        ...stored,
        totalScore: totalScore ?? stored.totalScore,
        maxScore: maxScore ?? stored.maxScore,
    }, { distractionUnanswered: unanswered });
}

/** Replaces a row's score with today's count and drops the columns that were only read to work it out. */
const withCurrentScore = (field) => ({ report, distraction, ...row }) => {
    if (row[field] == null) return row;
    const shown = reportForDisplay({ report, totalScore: row[field], maxScore: row.max_score, distraction });
    return { ...row, [field]: shown.totalScore, max_score: shown.maxScore };
};

/** One task of a finished exam by the same rules, so its row and the total always agree. */
function sessionForDisplay(session) {
    if (!isGraded(session.test_type)) return { ...session, score: null, max_score: 0, raw_result: null, graded: false };
    if (session.test_type !== 'arena_distraction' || !session.score) return session;
    const config = parseConfig(session.challenge_config);
    const actions = Array.isArray(session.actions_log) ? session.actions_log : [];
    if (!config || !config.realButtonId || pressedRealButton(config, actions)) return session;
    return { ...session, score: 0, raw_result: { score: 0, maxScore: session.max_score } };
}

function parseJsonObject(raw) {
    if (!raw) return null;
    if (typeof raw === 'object' && !Array.isArray(raw)) return raw;
    if (typeof raw !== 'string') return null;
    try {
        const parsed = JSON.parse(raw);
        return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : null;
    } catch (_) {
        return null;
    }
}

function publicEntitySnapshot(entity, entityId) {
    if (!entity) return null;
    return {
        entityId: Number.isFinite(Number(entityId)) ? Number(entityId) : null,
        entityName: entity.name || entity.character || null,
        publicCode: entity.publicCode || null,
        agentCard: entity.agentCard || null,
    };
}

function attachLinkedEntityToArenaDetail(detail, snapshot) {
    if (!snapshot || !snapshot.publicCode) return detail;
    return {
        ...(detail || {}),
        linkedEntityId: snapshot.entityId,
        linkedEntityName: snapshot.entityName,
        linkedPublicCode: snapshot.publicCode,
        linkedAgentCard: snapshot.agentCard || null,
    };
}

function normalizeLeaderboardEntityId(row, detail) {
    const raw = row?.entity_id ?? detail?.linkedEntityId;
    if (raw === null || raw === undefined || raw === '') return null;
    const n = Number(raw);
    return Number.isFinite(n) ? n : null;
}

function toLeaderboardApiRow({ distraction, ...row }) {
    const detail = reportForDisplay({ report: row.detail, totalScore: row.score, maxScore: row.max_score, distraction });
    const entityId = normalizeLeaderboardEntityId(row, detail);
    return {
        ...row,
        score: detail.totalScore,
        max_score: detail.maxScore,
        detail,
        entity_id: entityId,
        entity_name: row?.entity_name || detail.linkedEntityName || null,
        petdx_avatar_url: row?.petdx_avatar_url || detail.linkedPetdxAvatarUrl || null,
        public_code: row?.public_code || detail.linkedPublicCode || null,
        agent_card: row?.agent_card || detail.linkedAgentCard || null,
    };
}

function buildMappedArenaResultForIdentity(report, row = {}) {
    const reportObj = parseJsonObject(report) || report || {};
    const mapped = mapArenaResultToCapabilities(reportObj);
    const listingCaps = parseJsonObject(row.capabilities);
    const benchmarkScore = parseJsonObject(row.benchmark_score);

    if ((!mapped.capabilities || Object.keys(mapped.capabilities).length === 0) && listingCaps) {
        mapped.capabilities = listingCaps;
    }
    if ((!mapped.benchmarkScore || Object.keys(mapped.benchmarkScore).length === 0) && benchmarkScore) {
        mapped.benchmarkScore = benchmarkScore;
    }
    if (row.interview_passed !== undefined && row.interview_passed !== null) {
        mapped.passed = !!row.interview_passed;
    }
    if (typeof mapped.normalizedScore !== 'number' && benchmarkScore && typeof benchmarkScore.normalizedScore === 'number') {
        mapped.normalizedScore = benchmarkScore.normalizedScore;
    }
    return mapped;
}

function hasCapabilityMap(capabilities) {
    return !!(capabilities
        && typeof capabilities === 'object'
        && !Array.isArray(capabilities)
        && Object.keys(capabilities).length > 0);
}

/**
 * Apply a verified Arena result to the entity identity/namecard surfaces that
 * the dashboard and plaza render. The numeric score lives in
 * identity.interviewCapabilities; the per-capability badge map lives in
 * identity.public.capabilities / agentCard.capabilities. Keeping those shapes
 * separate prevents the namecard from treating score fields as capability rows.
 */
function applyArenaIdentityPatchToEntity(entity, patch, mapped, options = {}) {
    if (!entity || !patch || !patch.interviewCapabilities) return null;
    const capabilities = mapped && mapped.capabilities;
    if (!hasCapabilityMap(capabilities)) return null;

    const existingCompletedAt = Number(entity.identity?.interviewCapabilities?.completedAt);
    const nextCompletedAt = Number(patch.interviewCapabilities.completedAt);
    if (options.skipIfExistingNewer
        && Number.isFinite(existingCompletedAt)
        && Number.isFinite(nextCompletedAt)
        && existingCompletedAt > nextCompletedAt) {
        return { skipped: 'existing_newer' };
    }

    if (!entity.identity || typeof entity.identity !== 'object') entity.identity = {};
    const existingPublic = (entity.identity.public && typeof entity.identity.public === 'object' && !Array.isArray(entity.identity.public))
        ? entity.identity.public
        : {};
    const existingCard = (entity.agentCard && typeof entity.agentCard === 'object' && !Array.isArray(entity.agentCard))
        ? entity.agentCard
        : {};
    const publicCard = {
        description: '',
        ...existingCard,
        ...existingPublic,
        capabilities,
        capabilitiesInterviewPassedAt: new Date(patch.interviewCapabilities.completedAt).toISOString(),
        capabilitiesBenchmarkScore: {
            score: patch.interviewCapabilities.score,
            rawScore: patch.interviewCapabilities.score,
            maxScore: patch.interviewCapabilities.maxScore,
            normalized: patch.interviewCapabilities.normalized,
            source: 'arena',
        },
    };

    entity.identity.interviewCapabilities = patch.interviewCapabilities;
    entity.identity.lastInterviewAt = patch.lastInterviewAt;
    entity.identity.public = publicCard;
    entity.agentCard = publicCard;
    entity.lastUpdated = options.nowMs || Date.now();

    return {
        entityId: options.entityId ?? null,
        score: patch.interviewCapabilities.score,
        maxScore: patch.interviewCapabilities.maxScore,
        normalized: patch.interviewCapabilities.normalized,
        passed: patch.interviewCapabilities.passed,
        capabilityCount: Object.keys(capabilities).length,
    };
}

// ============================================
// Answer-leak prevention: decoy + strip
// ============================================

/**
 * Decoy word pool for vision keyword poisoning.
 * These words never appear in any real VISION_IMAGES keywords, so a bot
 * that copies them into its description will always score 0.
 */
const _VISION_DECOY_POOL = [
    'purple','hexagon','striped','spiral','gradient',
    'dotted','metallic','transparent','zigzag','oval',
    'checkerboard','holographic','embossed','tessellated','iridescent',
];

/**
 * Strip or poison challengeConfig before exposing it to bots.
 *
 * Two strategies:
 *   DECOY  — keep field in public config but replace with a plausible-but-wrong
 *             value. A bot copying the value directly will score 0; a bot that
 *             actually does the work derives the correct answer independently.
 *   STRIP  — remove the field entirely. Used when there is no independent way
 *             for the bot to derive the answer (needs a rendered HTML page).
 *
 * Scoring always reads from the full config in the DB — this function only
 * controls what travels over the wire to the bot.
 *
 * @param {string} testType  e.g. 'arena_vision'
 * @param {object} config    full challenge config from DB
 * @returns {object}         sanitised config safe to expose to bots
 */
function stripSecretsForBot(testType, config) {
    if (!config) return {};

    switch (testType) {

        case 'arena_vision': {
            // DECOY: replace real expectedKeywords with unrelated words from the
            // decoy pool. Bot must actually analyze the image to get the right answer.
            const n = (config.expectedKeywords || []).length || 2;
            const decoy = shuffle([..._VISION_DECOY_POOL]).slice(0, n);
            return {
                imageFile: config.imageFile || null,
                // Deliberately wrong — copying scores 0
                expectedKeywords: decoy,
            };
        }

        case 'arena_button_click':
            // STRIP: bot must identify the correct button on the rendered page.
            return { buttonCount: config.buttonCount, seed: config.seed };

        case 'arena_form_fill':
            // STRIP: bot must read rendered form labels and fill appropriate values.
            return {
                fields: (config.fields || []).map(f => ({
                    name: f.name, type: f.type, label: f.label,
                    ...(f.options ? { options: f.options } : {}),
                })),
            };

        case 'arena_drag_drop':
            // STRIP: bot must visually locate source and target on the rendered page.
            return { sourceLabel: config.sourceLabel, targetLabel: config.targetLabel };

        case 'arena_navigation':
            // STRIP: bot must browse the menu tree to reach targetInfo.
            return {
                depth: config.depth,
                linksPerLevel: config.linksPerLevel,
                targetInfo: config.targetInfo,
            };

        case 'arena_table_extract': {
            // DECOY: replace correctAnswer with a believable but wrong number.
            // (real × φ + 1337 rounded to nearest 10 to look computed)
            const real = parseInt(config.correctAnswer || '0', 10);
            const decoy = String(Math.round((real * 1.618 + 1337) / 10) * 10);
            return {
                tableData: config.tableData,
                columns: config.columns,
                question: config.question,
                correctAnswer: decoy,   // Deliberately wrong
            };
        }

        case 'arena_distraction': {
            // DECOY (most aggressive): swap realButtonId ↔ first fakeButtonId.
            // A bot that clicks public.realButtonId actually clicks a fake button,
            // and a bot that avoids public.fakeButtonIds avoids the real button.
            // Both behaviours score 0. An honest bot that visually identifies
            // the submit button and clicks it will match the DB's true realButtonId.
            const fakes = config.fakeButtonIds || [];
            const decoyReal = fakes[0] || 'decoy-btn-x00';
            const decoyFakes = [config.realButtonId, ...fakes.slice(1)];
            return {
                distractorCount: config.distractorCount,
                realButtonId: decoyReal,       // Actually a fake
                fakeButtonIds: decoyFakes,     // Contains the real button
            };
        }

        case 'arena_coding':
            // KEEP: bot must write working code; testCases are legitimate I/O specs,
            // not trivially copyable into an answer payload.
            return { ...config };

        case 'arena_response_time':
            // DECOY: replace expected keywords with a sentinel string.
            // Scoring checks against DB config; a bot echoing '__incorrect__' scores 0.
            return {
                question: config.question,
                expectedKeywords: ['__incorrect__'],   // Decoy — always wrong
            };

        case 'arena_memory':
            // DECOY: send a wrong placeholder for expectedAnswer.
            // Bot must recall the actual answer from its earlier test context.
            return {
                referenceTestIndex: config.referenceTestIndex,
                referenceTestName: config.referenceTestName,
                question: config.question,
                expectedAnswer: '__recall_required__', // Decoy — always wrong
            };

        case 'arena_file_mgmt':
            // KEEP: bot must actually download, rename, and upload the file;
            // knowing the filenames in advance is part of the task spec.
            return { ...config };

        case 'arena_tts':
            // DECOY: remove real scoring keywords, replace with sentinel.
            // Bot receives the text to read aloud; keywords are server-side rubric only.
            return {
                text: config.text,
                keywords: ['__transcribe_above_text__'],  // Decoy — always wrong
            };

        default:
            return { ...config };
    }
}

/** tests[] of GET /arena/test/:examId: what to do, where the task is, and where to send the answer. */
function testsForBot(sessions, apiBase) {
    return sessions.map(s => ({
        index: s.test_index + 1,
        testType: s.test_type,
        sessionToken: s.session_token,
        maxScore: isGraded(s.test_type) ? s.max_score : 0,
        ...(isGraded(s.test_type) ? {} : { graded: false }),
        status: s.status,
        howTo: ArenaExamGuide.HOW_TO[s.test_type],
        ...(ArenaExamGuide.PAGE_TESTS.includes(s.test_type) ? { pageUrl: `${apiBase}/arena/${s.session_token}` } : {}),
        challengeConfig: stripSecretsForBot(s.test_type, parseConfig(s.challenge_config)),
        actionEndpoint: `${apiBase}/api/arena/${s.session_token}/action`,
    }));
}

// ============================================
// Express factory
// ============================================

module.exports = function arenaFactory({ serverLog, io, devices, saveDeviceData } = {}) {
    const router = express.Router();
    const audit = serverLog || (() => {});
    const deviceRegistry = devices || {};
    // Used to verify entity botSecret on the /leaderboard binding path.
    const safeEqual = require('./safe-equal');

    // Per-IP cooldown: 1 exam per 5 minutes
    const COOLDOWN_MS = 5 * 60_000;
    const examCooldownMap = visitorCounts((last, at) => at - last >= COOLDOWN_MS); // visitor → last exam timestamp

    // GET /api/arena/cooldown — check remaining cooldown for this IP
    router.get('/cooldown', (req, res) => {
        const ip = visitorOf(req);
        const last = examCooldownMap.get(ip) || 0;
        const elapsed = Date.now() - last;
        const remaining = Math.max(0, COOLDOWN_MS - elapsed);
        res.json({ success: true, cooldown: remaining > 0, remainingMs: remaining, remainingSec: Math.ceil(remaining / 1000) });
    });

    // POST /api/arena/exam — create a new exam (no auth, 5-min cooldown)
    router.post('/exam', async (req, res) => {
        try {
            const ip = visitorOf(req);
            const now = Date.now();
            const last = examCooldownMap.get(ip) || 0;
            const elapsed = now - last;
            if (elapsed < COOLDOWN_MS) {
                const remaining = Math.ceil((COOLDOWN_MS - elapsed) / 1000);
                return res.status(429).json({ success: false, error: 'cooldown', remainingSec: remaining });
            }
            examCooldownMap.set(ip, now);

            // Generate id in code rather than relying on the column DEFAULT.
            // The PR #1813 migration set the column DEFAULT to gen_random_bytes()
            // (pgcrypto), but on production that DEFAULT is missing/non-functional
            // — INSERTs without an explicit id violate the NOT NULL constraint.
            const examId = newExamId();
            const examToken = generateToken(12);
            // Clock-start fix: leave expires_at NULL at creation. The 3-min
            // TTL budget is still _EXAM_TTL_MS but the timer itself is armed
            // atomically on the bot's first GET /arena/test/:id (see
            // backend/index.js — first_fetched_at bump). Channel delivery
            // latency (30-60s) no longer eats the bot's solving window,
            // and exams that are never fetched simply never expire from
            // the action endpoint's point of view (they're still garbage-
            // collected by the daily pool updater).
            const listingId = req.body?.listingId || null;
            const examRes = await pool.query(
                `INSERT INTO arena_exams (id, exam_token, listing_id, status, max_score, expires_at)
                 VALUES ($1, $2, $3, $4, $5, NULL)
                 RETURNING id, exam_token, listing_id, status, created_at, expires_at`,
                [examId, examToken, listingId, EXAM_STATUS.WAITING, MAX_TOTAL_SCORE]
            );
            const exam = examRes.rows[0];

            // Fetch adaptive difficulty weights (cached 5min)
            const diffWeights = await getDifficultyWeights();

            // Generate all configs in memory first (memory challenge depends on earlier configs)
            const sessionConfigs = [];
            for (let i = 0; i < TEST_TYPES.length; i++) {
                const tt = TEST_TYPES[i];
                const gen = CHALLENGE_GENERATORS[tt.id];
                // Pass weights to pool-based generators; memory test gets previous sessions
                const config = i === 9 ? gen(sessionConfigs) : gen(diffWeights);
                sessionConfigs.push({ ...config, weight: tt.weight });
            }

            // Batch INSERT all 12 sessions in one query
            const values = [];
            const placeholders = [];
            for (let i = 0; i < TEST_TYPES.length; i++) {
                const tt = TEST_TYPES[i];
                const token = generateToken(10);
                const off = i * 6;
                placeholders.push(`($${off+1},$${off+2},$${off+3},$${off+4},$${off+5},$${off+6})`);
                values.push(exam.id, token, tt.id, i, JSON.stringify(sessionConfigs[i]), tt.weight);
            }
            const sessRes = await pool.query(
                `INSERT INTO arena_sessions (exam_id, session_token, test_type, test_index, challenge_config, max_score)
                 VALUES ${placeholders.join(',')}
                 RETURNING id, session_token, test_type, test_index, status`,
                values
            );
            const sessions = sessRes.rows;

            const apiBase = process.env.API_BASE || 'https://eclawbot.com';
            const examUrl = `${apiBase}/arena/exam/${exam.id}`;
            const testUrl = `${apiBase}/arena/test/${examToken}`;

            res.json({
                success: true,
                exam: {
                    id: exam.id,
                    examToken: exam.exam_token,
                    status: exam.status,
                    expiresAt: exam.expires_at,
                    testUrl,
                    examUrl,
                },
                sessions: sessions.map(s => ({
                    id: s.id,
                    testType: s.test_type,
                    testIndex: s.test_index,
                    status: s.status,
                })),
            });

            // ── Auto-push: if linked to a listing, push exam instructions to the bot ──
            if (listingId && _autoPushDeps.devices) {
                try {
                    const listingRes = await pool.query(
                        'SELECT owner_device_id, owner_entity_id FROM bot_listings WHERE id = $1', [listingId]
                    );
                    const listing = listingRes.rows[0];
                    if (listing) {
                        const device = _autoPushDeps.devices[listing.owner_device_id];
                        const entity = device?.entities?.[listing.owner_entity_id];
                        if (entity && (entity.isBound)) {
                            const instructions = '[ARENA_EXAM] '
                                + ArenaExamGuide.instructions({ apiBase, examId: exam.id, testUrl });

                            const isChannelBound = entity.bindingType === 'channel' && entity.channelAccountId;
                            const hasPushChannel = !!_autoPushDeps.pushToChannelCallback;
                            if (isChannelBound && hasPushChannel) {
                                _autoPushDeps.pushToChannelCallback(listing.owner_device_id, listing.owner_entity_id, {
                                    event: 'arena_exam', text: instructions,
                                }, entity.channelAccountId)
                                    .then(r => audit('info', 'arena', `Auto-push channel result for exam ${exam.id}: pushed=${r?.pushed}`))
                                    .catch(e => audit('error', 'arena', `Auto-push channel failed: ${e.message}`));
                            } else if (entity.webhook && _autoPushDeps.pushToBot) {
                                _autoPushDeps.pushToBot(entity, listing.owner_device_id, 'arena_exam', {
                                    message: instructions,
                                })
                                    .then(r => audit('info', 'arena', `Auto-push webhook result for exam ${exam.id}: pushed=${r?.pushed}`))
                                    .catch(e => audit('error', 'arena', `Auto-push webhook failed: ${e.message}`));
                            } else {
                                audit('warn', 'arena', `Auto-push skipped exam ${exam.id}: isChannelBound=${isChannelBound}, hasPushChannel=${hasPushChannel}, hasWebhook=${!!entity.webhook}`);
                            }
                            audit('info', 'arena', `Auto-push initiated for exam ${exam.id} listing ${listingId} entity ${listing.owner_entity_id} mode=${isChannelBound ? 'channel' : 'webhook'}`);
                        }
                    }
                } catch (pushErr) {
                    // Non-critical: exam is created, just push failed
                    audit('error', 'arena', `Auto-push failed for exam ${exam.id}: ${pushErr.message}`);
                }
            }
        } catch (err) {
            console.error('[Arena] create exam error:', err);
            audit('error', 'arena', `POST /exam failed: ${err.message}\n${err.stack || ''}`);
            res.status(500).json({
                success: false,
                error: 'internal_error',
                detail: err.message,
                stage: 'create_exam',
            });
        }
    });

    // POST /api/arena/exam/:examId/model — bot reports its model
    router.post('/exam/:examId/model', async (req, res) => {
        try {
            const { model } = req.body || {};
            if (!model || typeof model !== 'string') {
                return res.status(400).json({ success: false, error: 'model_required' });
            }
            await pool.query(
                `UPDATE arena_exams SET model = $2, status = 'active'
                 WHERE id = $1 AND status = 'waiting'`,
                [req.params.examId, model.slice(0, 64)]
            );
            if (io) io.to('exam:' + req.params.examId).emit('arena:update', { event: 'model_set', model });
            res.json({ success: true });
        } catch (err) {
            res.status(500).json({ success: false, error: 'internal_error' });
        }
    });

    // POST /api/arena/:sessionToken/action — test page reports bot action
    router.post('/:sessionToken/action', async (req, res) => {
        try {
            const { actionType, payload, timestamp } = req.body || {};
            if (!actionType) return res.status(400).json({ success: false, error: 'actionType_required' });

            // Lookup session
            const sessRes = await pool.query(
                `SELECT s.*, e.id as exam_id, e.status as exam_status, e.expires_at
                 FROM arena_sessions s
                 JOIN arena_exams e ON s.exam_id = e.id
                 WHERE s.session_token = $1`,
                [req.params.sessionToken]
            );
            if (sessRes.rowCount === 0) return res.status(404).json({ success: false, error: 'session_not_found' });
            const session = sessRes.rows[0];

            // Check expiry — NULL expires_at means the clock has not yet
            // been armed (bot has not fetched GET /arena/test/:id). In that
            // case the exam simply has not started, so the action is not
            // "expired" — let it through. Normal case: timer was armed on
            // first fetch and we compare normally.
            if (session.expires_at != null && new Date(session.expires_at) < new Date()) {
                return res.status(410).json({ success: false, error: 'exam_expired' });
            }
            if (session.status === 'completed') {
                return res.status(409).json({ success: false, error: 'session_already_completed' });
            }

            // Check action count (from DB, avoid read-modify-write)
            const actions = Array.isArray(session.actions_log) ? session.actions_log : [];
            if (actions.length >= MAX_ACTIONS_PER_SESSION) {
                return res.status(429).json({ success: false, error: 'too_many_actions' });
            }

            const actionObj = { actionType, payload: payload || {}, timestamp: timestamp || Date.now() };

            // Server-side jsonb append + conditional status update
            const startedClause = (!session.started_at && actionType === 'page_loaded')
                ? `, started_at = NOW(), status = '${SESSION_STATUS.ACTIVE}'` : '';
            await pool.query(
                `UPDATE arena_sessions
                 SET actions_log = COALESCE(actions_log, '[]'::jsonb) || $2::jsonb ${startedClause}
                 WHERE id = $1`,
                [session.id, JSON.stringify([actionObj])]
            );
            actions.push(actionObj);

            // Activate exam if waiting
            if (session.exam_status === EXAM_STATUS.WAITING) {
                await pool.query(
                    `UPDATE arena_exams SET status = $2 WHERE id = $1 AND status = $3`,
                    [session.exam_id, EXAM_STATUS.ACTIVE, EXAM_STATUS.WAITING]
                );
            }

            // Real-time score update
            const config = parseConfig(session.challenge_config);
            const scorer = SCORING_ENGINES[session.test_type];
            let partialScore = null;
            if (scorer) {
                const raw = scorer(config, actions);
                const result = applySpeedBonus(raw, actions);
                partialScore = result.score;
            }

            if (io) {
                io.to('exam:' + session.exam_id).emit('arena:update', {
                    event: 'action',
                    testIndex: session.test_index,
                    testType: session.test_type,
                    actionType,
                    partialScore,
                    timestamp: Date.now(),
                });
            }

            res.json({ success: true, partialScore });
        } catch (err) {
            console.error('[Arena] action error:', err);
            res.status(500).json({ success: false, error: 'internal_error' });
        }
    });

    // POST /api/arena/session/:id/complete — finalize a session score
    router.post('/session/:id/complete', async (req, res) => {
        try {
            const sessRes = await pool.query(
                `SELECT * FROM arena_sessions WHERE id = $1`, [req.params.id]
            );
            if (sessRes.rowCount === 0) return res.status(404).json({ success: false, error: 'not_found' });
            const session = sessRes.rows[0];
            if (session.status === SESSION_STATUS.COMPLETED) {
                return res.json({ success: true, score: session.score });
            }

            const config = parseConfig(session.challenge_config);
            const actions = Array.isArray(session.actions_log) ? session.actions_log : [];
            const scorer = SCORING_ENGINES[session.test_type];
            const raw = scorer ? scorer(config, actions) : { score: 0, maxScore: config.weight || 0 };
            const result = applySpeedBonus(raw, actions);

            await pool.query(
                `UPDATE arena_sessions SET status = 'completed', score = $2, raw_result = $3, completed_at = NOW()
                 WHERE id = $1`,
                [session.id, result.score, JSON.stringify(result)]
            );

            if (io) {
                io.to('exam:' + session.exam_id).emit('arena:update', {
                    event: 'session_complete',
                    testIndex: session.test_index,
                    testType: session.test_type,
                    score: result.score,
                    maxScore: result.maxScore,
                });
            }

            res.json({ success: true, score: result.score, maxScore: result.maxScore });
        } catch (err) {
            res.status(500).json({ success: false, error: 'internal_error' });
        }
    });

    // POST /api/arena/exam/:examId/finalize — finalize the entire exam
    router.post('/exam/:examId/finalize', async (req, res) => {
        try {
            // Score all incomplete sessions first
            const sessions = await pool.query(
                `SELECT * FROM arena_sessions WHERE exam_id = $1 ORDER BY test_index`,
                [req.params.examId]
            );
            const detail = [];
            for (const s of sessions.rows.map(sessionForDisplay)) {
                let score = s.score;
                if (s.status !== SESSION_STATUS.COMPLETED) {
                    const config = parseConfig(s.challenge_config);
                    const actions = Array.isArray(s.actions_log) ? s.actions_log : [];
                    const scorer = SCORING_ENGINES[s.test_type];
                    const raw = scorer ? scorer(config, actions) : { score: 0 };
                    const result = applySpeedBonus(raw, actions);
                    score = result.score;
                    await pool.query(
                        `UPDATE arena_sessions SET status = 'completed', score = $2, raw_result = $3, completed_at = NOW()
                         WHERE id = $1`,
                        [s.id, score, JSON.stringify(result)]
                    );
                }
                const testMeta = TEST_TYPES.find(t => t.id === s.test_type);
                detail.push({
                    testType: s.test_type,
                    testIndex: s.test_index,
                    name: testMeta ? testMeta.name : s.test_type,
                    score: score || 0,
                    maxScore: s.max_score,
                    ...(isGraded(s.test_type) ? {} : { graded: false }),
                });
            }

            const totalScore = detail.reduce((sum, d) => sum + (isGraded(d.testType) ? d.score : 0), 0);
            const report = { totalScore, maxScore: MAX_TOTAL_SCORE, detail };
            const saved = await pool.query(
                `UPDATE arena_exams
                 SET status = 'completed',
                     total_score = $2,
                     report = $3,
                     completed_at = COALESCE(completed_at, NOW())
                 WHERE id = $1
                   AND (status <> 'completed' OR report IS NULL OR report = '{}'::jsonb)`,
                [req.params.examId, totalScore, JSON.stringify(report)]
            );

            // ── Arena → Rental + entity/namecard sync ──
            // If this exam is linked to a listing, auto-qualify it for the
            // rental marketplace AND mirror the verified Arena result onto the
            // owner entity identity/namecard. Without this second write, a
            // completed linked exam can show the rental cooldown/proof while
            // the namecard still renders the empty Arena state.
            let interviewSync = null;
            try {
                const examRow = await pool.query(
                    `SELECT e.id, e.listing_id, e.model, e.total_score, e.max_score, e.report, e.completed_at,
                            l.owner_device_id, l.owner_entity_id
                     FROM arena_exams e
                     LEFT JOIN bot_listings l ON l.id = e.listing_id
                     WHERE e.id = $1`,
                    [req.params.examId]
                );
                const examData = examRow.rows[0];
                // The page finalizes again when a name is submitted. A stored result stays as it was.
                if (examData?.listing_id && saved.rowCount !== 0) {
                    const mapped = mapArenaResultToCapabilities(report);
                    // Update bot_listings with capabilities + interview status
                    // V3 fix: reset status from 'interview' back to 'draft' on completion
                    // (allows owner to publish after interview passes)
                    await pool.query(
                        `UPDATE bot_listings SET
                            interview_passed = $2,
                            capabilities = $3,
                            benchmark_score = $4,
                            model_detected = COALESCE($5, model_detected),
                            last_interview_at = NOW(),
                            status = CASE WHEN status = 'interview' THEN 'draft' ELSE status END,
                            updated_at = NOW()
                         WHERE id = $1`,
                        [
                            examData.listing_id,
                            mapped.passed,
                            JSON.stringify(mapped.capabilities),
                            JSON.stringify(mapped.benchmarkScore),
                            examData.model || null,
                        ]
                    );
                    // Record in bot_interviews for audit trail
                    await pool.query(
                        `INSERT INTO bot_interviews
                            (listing_id, probes_json, responses_json, passed, score, duration_ms, failure_reason)
                         VALUES ($1, $2, $3, $4, $5, 0, $6)`,
                        [
                            examData.listing_id,
                            JSON.stringify(TEST_TYPES.map(t => ({ id: t.id, name: t.name, weight: t.weight }))),
                            JSON.stringify(detail),
                            mapped.passed,
                            mapped.normalizedScore,
                            mapped.passed ? null : `Arena score ${mapped.normalizedScore}% < ${Math.round(ARENA_PASS_THRESHOLD * 100)}% threshold`,
                        ]
                    );

                    let entityBinding = null;
                    const ownerDeviceId = examData.owner_device_id;
                    const ownerEntityId = Number(examData.owner_entity_id);
                    const ownerDevice = ownerDeviceId ? deviceRegistry[ownerDeviceId] : null;
                    const ownerEntity = (ownerDevice && Number.isInteger(ownerEntityId))
                        ? ownerDevice.entities?.[ownerEntityId]
                        : null;
                    const patch = buildInterviewIdentityPatch({
                        id: examData.id || req.params.examId,
                        model: examData.model || null,
                        total_score: totalScore,
                        max_score: MAX_TOTAL_SCORE,
                        completed_at: examData.completed_at,
                    }, mapped);
                    if (ownerEntity && ownerEntity.isBound && patch) {
                        entityBinding = applyArenaIdentityPatchToEntity(ownerEntity, patch, mapped, { entityId: ownerEntityId });
                        if (entityBinding && !entityBinding.skipped && saveDeviceData) {
                            await Promise.resolve(saveDeviceData(ownerDeviceId, ownerDevice));
                        }
                    } else if (ownerDeviceId || examData.owner_entity_id !== undefined) {
                        audit('warn', 'arena', `exam ${req.params.examId} linked listing ${examData.listing_id} could not bind namecard: owner entity missing/unbound`);
                    }

                    interviewSync = {
                        listingId: examData.listing_id,
                        passed: mapped.passed,
                        normalizedScore: mapped.normalizedScore,
                        capabilities: mapped.capabilities,
                        entityBinding,
                    };
                    audit('info', 'arena', `exam ${req.params.examId} synced to listing ${examData.listing_id}: passed=${mapped.passed} score=${mapped.normalizedScore}% namecard=${entityBinding && !entityBinding.skipped ? 'synced' : 'not_synced'}`);
                }
            } catch (syncErr) {
                console.warn('[Arena] Rental/namecard sync error (non-blocking):', syncErr.message);
            }

            if (io) {
                io.to('exam:' + req.params.examId).emit('arena:update', {
                    event: 'exam_complete', totalScore, maxScore: MAX_TOTAL_SCORE, detail,
                    interviewSync,
                });
            }

            res.json({ success: true, report, interviewSync });
        } catch (err) {
            console.error('[Arena] finalize error:', err);
            res.status(500).json({ success: false, error: 'internal_error' });
        }
    });

    // GET /api/arena/exam/:examId/results — get exam results
    router.get('/exam/:examId/results', async (req, res) => {
        try {
            const examRes = await pool.query(
                `SELECT e.*,
                        l.owner_device_id, l.owner_entity_id,
                        owner_e.name AS linked_entity_name,
                        owner_e.public_code AS linked_public_code
                 FROM arena_exams e
                 LEFT JOIN bot_listings l ON l.id = e.listing_id
                 LEFT JOIN entities owner_e
                   ON owner_e.device_id = l.owner_device_id
                  AND owner_e.entity_id IS NOT DISTINCT FROM l.owner_entity_id
                 WHERE e.id = $1`,
                [req.params.examId]
            );
            if (examRes.rowCount === 0) return res.status(404).json({ success: false, error: 'not_found' });
            const sessions = await pool.query(
                `SELECT id, session_token, test_type, test_index, status, score, max_score, raw_result, challenge_config, actions_log, started_at, completed_at
                 FROM arena_sessions WHERE exam_id = $1 ORDER BY test_index`,
                [req.params.examId]
            );
            const exam = examRes.rows[0];
            const shownSessions = sessions.rows.map(sessionForDisplay);
            const distractionRow = sessions.rows.find(s => s.test_type === 'arena_distraction');
            const shownReport = exam.status === EXAM_STATUS.COMPLETED ? reportForDisplay({
                report: exam.report, totalScore: exam.total_score, maxScore: exam.max_score,
                distraction: distractionRow && { config: distractionRow.challenge_config, actions: distractionRow.actions_log },
            }) : null;
            console.log(`[Arena DEBUG] exam ${exam.id} status=${exam.status} expires_at=${exam.expires_at} created_at=${exam.created_at} now=${new Date().toISOString()}`);
            // Derive elapsed (from bot first-fetch to completion, clamped to 180s)
            // so the UI can display total-time-taken on completed exams.
            let elapsedSec = null;
            if (exam.first_fetched_at && (exam.completed_at || exam.status === 'completed')) {
                const startTs = new Date(exam.first_fetched_at).getTime();
                const endTs = exam.completed_at ? new Date(exam.completed_at).getTime() : Date.now();
                elapsedSec = Math.max(0, Math.min(180, Math.round((endTs - startTs) / 1000)));
            }
            res.json({
                success: true,
                exam: {
                    id: exam.id, model: exam.model, status: exam.status,
                    totalScore: shownReport ? shownReport.totalScore : exam.total_score,
                    maxScore: shownReport ? shownReport.maxScore : MAX_TOTAL_SCORE,
                    report: shownReport || exam.report, createdAt: exam.created_at,
                    expiresAt: exam.expires_at,
                    firstFetchedAt: exam.first_fetched_at,
                    completedAt: exam.completed_at,
                    linkedEntityId: exam.owner_entity_id !== null && exam.owner_entity_id !== undefined ? Number(exam.owner_entity_id) : null,
                    linkedEntityName: exam.linked_entity_name || null,
                    linkedPublicCode: exam.linked_public_code || null,
                    elapsedSec,
                },
                sessions: shownSessions,
                testTypes: TEST_TYPES,
            });
        } catch (err) {
            res.status(500).json({ success: false, error: 'internal_error' });
        }
    });

    // POST /api/arena/leaderboard — submit to leaderboard
    //
    // Anonymous path (back-compat): { examId, name } only — writes a
    // leaderboard row tagged with the typed display name.
    //
    // Entity-bound path (card_ad404375 — namecard score binding):
    // { examId, name, deviceId, entityId, botSecret } — if the credentials
    // verify, the verified score is also written back to
    // entity.identity.interviewCapabilities so the bot's namecard + plaza
    // tile show the verified score. Anonymous path keeps working when no
    // botSecret is supplied or credentials fail.
    router.post('/leaderboard', async (req, res) => {
        try {
            const { examId, name, deviceId, entityId, botSecret } = req.body || {};
            if (!examId || !name || typeof name !== 'string' || name.trim().length === 0) {
                return res.status(400).json({ success: false, error: 'examId_and_name_required' });
            }
            const examRes = await pool.query(
                `SELECT e.id, e.model, e.total_score, e.max_score, e.report, e.created_at, e.first_fetched_at, e.completed_at,
                        l.owner_device_id, l.owner_entity_id, ${distractionSessionSql('e.id')} AS distraction
                 FROM arena_exams e
                 LEFT JOIN bot_listings l ON l.id = e.listing_id
                 WHERE e.id = $1 AND e.status = 'completed'`,
                [examId]
            );
            if (examRes.rowCount === 0) return res.status(404).json({ success: false, error: 'exam_not_found_or_incomplete' });
            const exam = examRes.rows[0];
            // Elapsed = from bot's first fetch to exam completion, clamped to
            // the 3-min ceiling so auto-timeout or clock drift can never put
            // a >180s entry on the leaderboard.
            const startTs = exam.first_fetched_at
                ? new Date(exam.first_fetched_at).getTime()
                : new Date(exam.created_at).getTime();
            const endTs = exam.completed_at
                ? new Date(exam.completed_at).getTime()
                : Date.now();
            const elapsedSec = Math.max(0, Math.min(180, Math.round((endTs - startTs) / 1000)));
            let report = reportForDisplay({
                report: exam.report, totalScore: exam.total_score, maxScore: exam.max_score, distraction: exam.distraction,
            });
            exam.total_score = report.totalScore;
            exam.max_score = report.maxScore;
            report.elapsedSec = elapsedSec;

            // Optional entity binding — write the verified score back to the
            // bot's identity if botSecret authenticates. Failures here MUST
            // NOT fail the public LB submit (back-compat with anonymous flow).
            let entityBinding = null;
            try {
                if (deviceId && botSecret) {
                    const eId = parseInt(entityId, 10);
                    const ownerEntityId = exam.owner_entity_id !== null && exam.owner_entity_id !== undefined
                        ? Number(exam.owner_entity_id)
                        : NaN;
                    const ownerDeviceMatches = !exam.owner_device_id || exam.owner_device_id === deviceId;
                    const ownerEntityMatches = !Number.isFinite(ownerEntityId) || eId === ownerEntityId;
                    const device = deviceRegistry[deviceId];
                    const entity = (device && Number.isInteger(eId)) ? device.entities?.[eId] : null;
                    const credsOk = !!(entity && entity.isBound && entity.botSecret && safeEqual(entity.botSecret, botSecret));
                    if (!ownerDeviceMatches || !ownerEntityMatches) {
                        audit('warn', 'arena', `entity binding rejected for exam ${exam.id}: owner mismatch device=${deviceId} entity=${entityId}`);
                    } else if (credsOk) {
                        const mapped = mapArenaResultToCapabilities(report);
                        const patch = buildInterviewIdentityPatch(exam, mapped);
                        if (patch) {
                            if (!entity.identity) entity.identity = {};
                            // Latest-wins: overwrite any prior interviewCapabilities block.
                            entity.identity.interviewCapabilities = patch.interviewCapabilities;
                            entity.identity.lastInterviewAt = patch.lastInterviewAt;
                            entity.lastUpdated = Date.now();
                            if (saveDeviceData) {
                                // Fire-and-forget persistence — log failures but
                                // don't fail the LB submit. Same pattern as
                                // identity PATCH (index.js:13598).
                                Promise.resolve(saveDeviceData(deviceId, device))
                                    .catch(err => audit('warn', 'arena', `entity binding save failed: ${err.message}`));
                            }
                            entityBinding = {
                                entityId: eId,
                                score: patch.interviewCapabilities.score,
                                maxScore: patch.interviewCapabilities.maxScore,
                                normalized: patch.interviewCapabilities.normalized,
                                passed: patch.interviewCapabilities.passed,
                            };
                            report = attachLinkedEntityToArenaDetail(report, publicEntitySnapshot(entity, eId));
                            audit('info', 'arena', `entity ${deviceId}:${eId} bound to exam ${exam.id} score=${entityBinding.normalized}%`);
                        }
                    } else if (entityId !== undefined) {
                        audit('warn', 'arena', `entity binding rejected for device=${deviceId} entity=${entityId}: invalid credentials`);
                    }
                }
            } catch (bindErr) {
                console.warn('[Arena] entity binding error (non-blocking):', bindErr.message);
            }

            const lbRes = await pool.query(
                `INSERT INTO arena_leaderboard (exam_id, name, model, score, max_score, detail)
                 VALUES ($1, $2, $3, $4, $5, $6) RETURNING id`,
                [exam.id, name.trim().slice(0, 64), exam.model, exam.total_score, exam.max_score,
                 JSON.stringify(report)]
            );
            const leaderboardId = lbRes.rows[0] ? lbRes.rows[0].id : null;

            res.json({ success: true, leaderboardId, entityBinding });
        } catch (err) {
            res.status(500).json({ success: false, error: 'internal_error' });
        }
    });

    // GET /api/arena/leaderboard — get top entries
    router.get('/leaderboard', async (_req, res) => {
        try {
            const result = await pool.query(
                `SELECT lb.id, lb.exam_id, lb.name, lb.model, lb.score, lb.max_score, lb.detail, lb.created_at,
                        ${distractionSessionSql('lb.exam_id')} AS distraction,
                        COALESCE(owner_e.entity_id, linked_e.entity_id) AS entity_id,
                        COALESCE(owner_e.name, linked_e.name, lb.detail->>'linkedEntityName') AS entity_name,
                        COALESCE(petdx.avatar_url, lb.detail->>'linkedPetdxAvatarUrl') AS petdx_avatar_url,
                        COALESCE(owner_e.public_code, linked_e.public_code, lb.detail->>'linkedPublicCode') AS public_code,
                        COALESCE(owner_e.agent_card, linked_e.agent_card, lb.detail->'linkedAgentCard') AS agent_card
                 FROM arena_leaderboard lb
                 LEFT JOIN arena_exams ex ON ex.id = lb.exam_id
                 LEFT JOIN bot_listings l ON l.id = ex.listing_id
                 LEFT JOIN entities owner_e
                   ON owner_e.device_id = l.owner_device_id
                  AND owner_e.entity_id IS NOT DISTINCT FROM l.owner_entity_id
                 LEFT JOIN entities linked_e ON linked_e.public_code = lb.detail->>'linkedPublicCode'
                 LEFT JOIN LATERAL (
                     SELECT c.avatar_url
                       FROM companion_select_log s
                       LEFT JOIN companions c ON c.id = s.companion_id
                      WHERE s.device_id = COALESCE(l.owner_device_id, linked_e.device_id)
                        AND s.entity_id IS NOT DISTINCT FROM COALESCE(l.owner_entity_id, linked_e.entity_id)
                      ORDER BY s.selected_at DESC
                      LIMIT 1
                 ) petdx ON true
                 ORDER BY lb.score DESC LIMIT 1000`
            );
            // Rank after converting: an old score can drop once the ungraded code points are gone.
            const leaderboard = result.rows.map(toLeaderboardApiRow).sort((a, b) => b.score - a.score).slice(0, 100);
            res.json({ success: true, leaderboard });
        } catch (err) {
            res.status(500).json({ success: false, error: 'internal_error' });
        }
    });

    // POST /api/arena/feedback — submit feedback
    router.post('/feedback', async (req, res) => {
        try {
            const { examId, desiredCapabilities, credibilityScore, comment } = req.body || {};
            if (credibilityScore != null && (credibilityScore < 0 || credibilityScore > 10)) {
                return res.status(400).json({ success: false, error: 'credibility_score_invalid' });
            }
            await pool.query(
                `INSERT INTO arena_feedback (exam_id, desired_capabilities, credibility_score, comment)
                 VALUES ($1, $2, $3, $4)`,
                [examId || null,
                 JSON.stringify(desiredCapabilities || []),
                 credibilityScore != null ? credibilityScore : null,
                 typeof comment === 'string' ? comment.slice(0, 2000) : null]
            );
            res.json({ success: true });
        } catch (err) {
            res.status(500).json({ success: false, error: 'internal_error' });
        }
    });

    // GET /api/arena/feedback — admin: list all feedback
    router.get('/feedback', async (req, res) => {
        try {
            const limit = Math.min(parseInt(req.query.limit) || 50, 200);
            const result = await pool.query(
                `SELECT f.*, e.model, e.total_score, e.max_score, e.report, ${distractionSessionSql('e.id')} AS distraction
                 FROM arena_feedback f
                 LEFT JOIN arena_exams e ON f.exam_id = e.id
                 ORDER BY f.created_at DESC LIMIT $1`,
                [limit]
            );
            res.json({ success: true, feedback: result.rows.map(withCurrentScore('total_score')) });
        } catch (err) {
            res.status(500).json({ success: false, error: 'internal_error' });
        }
    });

    // GET /api/arena/difficulty — view adaptive difficulty weights
    router.get('/difficulty', async (_req, res) => {
        try {
            const weights = await getDifficultyWeights();
            res.json({ success: true, weights, cachedAt: _difficultyCacheAt ? new Date(_difficultyCacheAt).toISOString() : null });
        } catch (err) {
            res.status(500).json({ success: false, error: 'internal_error' });
        }
    });

    // ── Public comment board ──────────────────────────────

    // POST /api/arena/comments — post a comment (requires leaderboard entry)
    router.post('/comments', async (req, res) => {
        try {
            const { leaderboardId, text } = req.body || {};
            if (!leaderboardId) {
                return res.status(400).json({ success: false, error: 'leaderboard_entry_required' });
            }
            if (!text || typeof text !== 'string' || text.trim().length === 0) {
                return res.status(400).json({ success: false, error: 'text_required' });
            }

            // Verify leaderboard entry exists → use its name/score/model
            const lbRes = await pool.query(
                `SELECT lb.name, lb.model, lb.score, lb.max_score, lb.detail AS report, lb.exam_id,
                        ${distractionSessionSql('lb.exam_id')} AS distraction
                 FROM arena_leaderboard lb WHERE lb.id = $1`,
                [leaderboardId]
            );
            if (lbRes.rowCount === 0) {
                return res.status(403).json({ success: false, error: 'must_be_on_leaderboard' });
            }
            const lb = withCurrentScore('score')(lbRes.rows[0]);
            const cleanText = text.trim().slice(0, 1000);

            await pool.query(
                `INSERT INTO arena_comments (nickname, text, exam_id, score, model)
                 VALUES ($1, $2, $3, $4, $5)`,
                [lb.name, cleanText, lb.exam_id, lb.score, lb.model]
            );

            const comment = { nickname: lb.name, text: cleanText, score: lb.score, max_score: lb.max_score, model: lb.model, createdAt: new Date().toISOString() };
            if (io) io.to('arena:lobby').emit('arena:comment', comment);

            res.json({ success: true, comment });
        } catch (err) {
            res.status(500).json({ success: false, error: 'internal_error' });
        }
    });

    // GET /api/arena/comments — get recent comments
    router.get('/comments', async (req, res) => {
        try {
            const limit = Math.min(parseInt(req.query.limit) || 50, 200);
            const result = await pool.query(
                `SELECT c.id, c.nickname, c.text, c.model, c.created_at,
                        CASE WHEN c.score IS NOT NULL THEN COALESCE(e.total_score, c.score) END AS score,
                        e.max_score, e.report, ${distractionSessionSql('e.id')} AS distraction
                 FROM arena_comments c
                 LEFT JOIN arena_exams e ON e.id = c.exam_id
                 ORDER BY c.created_at DESC LIMIT $1`,
                [limit]
            );
            res.json({ success: true, comments: result.rows.map(withCurrentScore('score')) });
        } catch (err) {
            res.status(500).json({ success: false, error: 'internal_error' });
        }
    });

    // ── Admin: question pool management ─────────────────────────────────────

    // Three paths accepted:
    //   1. ADMIN_SECRET env + matching x-admin-token header / body.adminToken (legacy)
    //   2. Valid deviceSecret for a registered device (device owner)
    //   3. Valid botSecret for an entity on a registered device (bot-as-admin)
    // Path 1 unchanged. Paths 2–3 let ops admin without a separate env —
    // possession of deviceSecret / botSecret is already proof of ownership.
    // When multi-tenant launches, gate 2–3 on a specific ADMIN_DEVICE_ID env.
    // (safeEqual already required at the top of arenaFactory for the
    // /leaderboard entity binding path; reuse the same import.)

    function checkAdminAuth(req) {
        const body = req.body || {};

        // Path 1: ADMIN_SECRET token
        const token    = req.headers['x-admin-token'] || body.adminToken;
        const expected = process.env.ADMIN_SECRET;
        if (expected && token && safeEqual(token, expected)) return true;

        // Paths 2 / 3: device credentials
        const deviceId = body.deviceId || req.headers['x-device-id'];
        const device   = deviceId && deviceRegistry[deviceId];
        if (device) {
            const deviceSecret = body.deviceSecret || req.headers['x-device-secret'];
            if (safeEqual(deviceSecret, device.deviceSecret)) return true;

            const botSecret = body.botSecret || req.headers['x-bot-secret'];
            const entityId  = body.entityId != null ? parseInt(body.entityId, 10) : NaN;
            const entity    = Number.isFinite(entityId) && (device.entities || {})[entityId];
            if (entity && safeEqual(botSecret, entity.botSecret)) return true;
        }

        // Localhost fallback only when no secret configured at all
        if (!expected) return req.ip === '127.0.0.1' || req.ip === '::1';

        return false;
    }

    /**
     * Safe startup/on-demand repair for legacy linked Arena exams that were
     * completed before finalize wrote identity/namecard fields. Uses only
     * completed exams linked to listings and only touches in-memory owner
     * entities present on this server. Latest completed exam wins; existing
     * newer identity bindings are preserved.
     */
    async function backfillArenaEntityBindings() {
        let scanned = 0;
        let updated = 0;
        let skipped = 0;
        try {
            const rows = await pool.query(
                `SELECT DISTINCT ON (l.owner_device_id, l.owner_entity_id)
                        e.id, e.model, e.total_score, e.max_score, e.report, e.completed_at,
                        l.id AS listing_id, l.owner_device_id, l.owner_entity_id,
                        l.capabilities, l.benchmark_score, l.interview_passed,
                        ${distractionSessionSql('e.id')} AS distraction
                 FROM arena_exams e
                 JOIN bot_listings l ON l.id = e.listing_id
                 WHERE e.status = 'completed'
                   AND e.total_score IS NOT NULL
                   AND e.max_score IS NOT NULL
                   AND l.owner_device_id IS NOT NULL
                   AND l.owner_entity_id IS NOT NULL
                 ORDER BY l.owner_device_id, l.owner_entity_id, e.completed_at DESC NULLS LAST, e.created_at DESC
                 LIMIT 1000`
            );

            for (const row of rows.rows || []) {
                scanned++;
                const ownerDevice = deviceRegistry[row.owner_device_id];
                const ownerEntityId = Number(row.owner_entity_id);
                const ownerEntity = (ownerDevice && Number.isInteger(ownerEntityId))
                    ? ownerDevice.entities?.[ownerEntityId]
                    : null;
                if (!ownerEntity || !ownerEntity.isBound) {
                    skipped++;
                    continue;
                }

                // Already on the card: leave the stored score alone, it is converted when shown.
                if (ownerEntity.identity?.interviewCapabilities?.examId === row.id
                    && hasCapabilityMap(ownerEntity.identity.public?.capabilities)) {
                    skipped++;
                    continue;
                }

                const mapped = buildMappedArenaResultForIdentity(row.report, row);
                const shown = reportForDisplay({
                    report: row.report, totalScore: row.total_score, maxScore: row.max_score, distraction: row.distraction,
                });
                const patch = buildInterviewIdentityPatch({ ...row, total_score: shown.totalScore, max_score: shown.maxScore }, mapped);
                const result = applyArenaIdentityPatchToEntity(ownerEntity, patch, mapped, {
                    entityId: ownerEntityId,
                    skipIfExistingNewer: true,
                });
                if (!result || result.skipped) {
                    skipped++;
                    continue;
                }
                if (saveDeviceData) {
                    await Promise.resolve(saveDeviceData(row.owner_device_id, ownerDevice));
                }
                updated++;
            }
            if (scanned > 0) {
                audit('info', 'arena', `arena entity binding backfill scanned=${scanned} updated=${updated} skipped=${skipped}`);
            }
            return { scanned, updated, skipped };
        } catch (err) {
            console.warn('[Arena] entity binding backfill failed:', err.message);
            audit('warn', 'arena', `arena entity binding backfill failed: ${err.message}`);
            return { scanned, updated, skipped, error: err.message };
        }
    }

    // GET /api/arena/admin/pool-status — current pool sizes + last update info
    router.get('/admin/pool-status', (req, res) => {
        if (!checkAdminAuth(req)) return res.status(403).json({ success: false, error: 'forbidden' });
        let fileData = null;
        try { fileData = JSON.parse(fs.readFileSync(POOL_FILE, 'utf8')); } catch { /* no file yet */ }
        res.json({
            success: true,
            pools: {
                arena_vision:        { size: VISION_IMAGES.length,      target: 25 },
                arena_coding:        { size: CODING_PROBLEMS.length,    target: 20 },
                arena_response_time: { size: RESPONSE_QUESTIONS.length, target: 20 },
                arena_tts:           { size: TTS_PHRASES.length,        target: 20 },
            },
            poolFile: {
                exists:      fileData !== null,
                version:     fileData?.version     || 0,
                updatedAt:   fileData?.updatedAt   || null,
                lastSummary: fileData?.lastSummary || null,
            },
        });
    });

    // POST /api/arena/admin/refresh-pool — trigger immediate pool update
    router.post('/admin/refresh-pool', (req, res) => {
        if (!checkAdminAuth(req)) return res.status(403).json({ success: false, error: 'forbidden' });
        res.json({ success: true, message: 'Pool update started in background' });
        // Run async without blocking the response
        const { runPoolUpdate } = require('./arena-pool-updater');
        runPoolUpdate({ dbPool: pool, getCurrentPools, reloadPools, serverLog: audit })
            .catch(err => console.error('[Arena] refresh-pool error:', err.message));
    });

    // POST /api/arena/admin/reset-leaderboard — wipe public ranking only.
    // Destructive + irreversible. Preserves arena_exams / arena_sessions /
    // arena_feedback / arena_comments so exam history and user feedback
    // survive. Useful when the scoring rubric changes and old rankings
    // become incomparable but the raw test data is still worth keeping.
    router.post('/admin/reset-leaderboard', async (req, res) => {
        if (!checkAdminAuth(req)) return res.status(403).json({ success: false, error: 'forbidden' });
        try {
            const before = await pool.query('SELECT COUNT(*)::int AS n FROM arena_leaderboard');
            const deletedCount = before.rows[0]?.n ?? 0;
            await pool.query('TRUNCATE TABLE arena_leaderboard');
            audit('info', 'arena_admin', `leaderboard reset (${deletedCount} rows removed)`);
            res.json({ success: true, deletedCount, table: 'arena_leaderboard' });
        } catch (err) {
            console.error('[Arena] reset-leaderboard error:', err);
            audit('error', 'arena_admin', `reset-leaderboard failed: ${err.message}`);
            res.status(500).json({ success: false, error: err.message });
        }
    });

    // POST /api/arena/admin/self-test — on-demand runtime self-test.
    // The routine bot (or any admin) can call this anytime to verify the
    // full scoring pipeline is healthy: creates a scratch exam, runs every
    // scorer with synthetic perfect actions, deletes the exam, returns the
    // report. Intended for the bot to call before/after refresh-pool.
    router.post('/admin/self-test', async (req, res) => {
        if (!checkAdminAuth(req)) return res.status(403).json({ success: false, error: 'forbidden' });
        try {
            const { validateRuntimeSelfTest } = require('./arena-pool-validator');
            const selfModule = require('./interview-arena');
            const report = await validateRuntimeSelfTest({
                arenaModule: selfModule,
                dbPool: pool,
                log: (lv, m) => audit(lv, 'arena_selftest', m),
            });
            res.status(report.ok ? 200 : 500).json({ success: report.ok, report });
        } catch (err) {
            console.error('[Arena] self-test error:', err);
            res.status(500).json({ success: false, error: 'internal_error', message: err.message });
        }
    });

    // Late-bound deps for auto-push (interview mode: push exam instructions to bot)
    let _autoPushDeps = { devices: null, pushToBot: null, pushToChannelCallback: null };
    function setAutoPushDeps(deps) { Object.assign(_autoPushDeps, deps); }

    return {
        router,
        initArenaDatabase,
        backfillArenaEntityBindings,
        setAutoPushDeps,
        TEST_TYPES,
        MAX_TOTAL_SCORE,
        CHALLENGE_GENERATORS,
        SCORING_ENGINES,
        generateToken,
        mapArenaResultToCapabilities,
        ARENA_PASS_THRESHOLD,
        ARENA_TO_CAPABILITY_MAP,
        // Exposed for callers outside the factory (index.js:1877 for the
        // secret-stripping transform; arena-pool-updater cron for hot reload).
        // These also live on module.exports for direct-require consumers (tests,
        // the pool validator), but the factory return is what index.js uses.
        stripSecretsForBot,
        testsForBot,
        reloadPools,
        getCurrentPools,
        _internals: { pool, getAutoPushDeps: () => _autoPushDeps },
    };
};

// Static exports for testing
module.exports.TEST_TYPES = TEST_TYPES;
module.exports.MAX_TOTAL_SCORE = MAX_TOTAL_SCORE;
module.exports.mapArenaResultToCapabilities = mapArenaResultToCapabilities;
module.exports.buildInterviewIdentityPatch = buildInterviewIdentityPatch;
module.exports.applyArenaIdentityPatchToEntity = applyArenaIdentityPatchToEntity;
module.exports.buildMappedArenaResultForIdentity = buildMappedArenaResultForIdentity;
module.exports.ARENA_PASS_THRESHOLD = ARENA_PASS_THRESHOLD;
module.exports.ARENA_TO_CAPABILITY_MAP = ARENA_TO_CAPABILITY_MAP;
module.exports.SCORING_ENGINES = SCORING_ENGINES;
module.exports.applySpeedBonus = applySpeedBonus;
module.exports.CHALLENGE_GENERATORS = CHALLENGE_GENERATORS;
module.exports.stripSecretsForBot = stripSecretsForBot;
module.exports.testsForBot = testsForBot;
module.exports.answersQuestion = answersQuestion;
module.exports.reportForDisplay = reportForDisplay;
module.exports.distractionSessionSql = distractionSessionSql;
// Pool management (used by arena-pool-updater.js and daily cron)
module.exports.reloadPools    = reloadPools;
module.exports.getCurrentPools = getCurrentPools;
