'use strict';

const http = require('http');
const fs = require('fs');
const path = require('path');

// —— 数据持久化:优先写平台的 /data(只有它会在重启/更新后保留),
//    本地开发时 /data 不可写则退回到项目内 .localdata。 ——
function resolveDataDir() {
  const candidates = ['/data', path.join(__dirname, '..', '.localdata')];
  for (const dir of candidates) {
    try {
      fs.mkdirSync(dir, { recursive: true });
      fs.accessSync(dir, fs.constants.W_OK);
      return dir;
    } catch (_) { /* 试下一个 */ }
  }
  return require('os').tmpdir();
}

const DATA_DIR = resolveDataDir();
const DATA_FILE = path.join(DATA_DIR, 'merit.json');
const PUBLIC_DIR = path.join(__dirname, 'public');

// —— 读取/初始化全站累计功德 ——
let state = { total: 0 };
try {
  state = JSON.parse(fs.readFileSync(DATA_FILE, 'utf8'));
  if (typeof state.total !== 'number' || !isFinite(state.total)) state.total = 0;
} catch (_) { /* 文件不存在:从 0 开始 */ }

// —— 原子写入(临时文件 + rename),并做节流避免高频落盘 ——
let writeTimer = null;
function persistSoon() {
  if (writeTimer) return;
  writeTimer = setTimeout(() => {
    writeTimer = null;
    const tmp = DATA_FILE + '.' + process.pid + '.tmp';
    try {
      fs.writeFileSync(tmp, JSON.stringify(state));
      fs.renameSync(tmp, DATA_FILE);
    } catch (e) {
      console.error('持久化失败:', e.message);
    }
  }, 500);
}

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.json': 'application/json; charset=utf-8',
};

function sendJSON(res, code, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(code, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  res.end(body);
}

function serveStatic(req, res) {
  let urlPath = decodeURIComponent(req.url.split('?')[0]);
  if (urlPath === '/') urlPath = '/index.html';
  // 防目录穿越
  const filePath = path.join(PUBLIC_DIR, path.normalize(urlPath));
  if (!filePath.startsWith(PUBLIC_DIR)) {
    res.writeHead(403); res.end('Forbidden'); return;
  }
  fs.readFile(filePath, (err, data) => {
    if (err) { res.writeHead(404); res.end('Not Found'); return; }
    const ext = path.extname(filePath).toLowerCase();
    res.writeHead(200, { 'Content-Type': MIME[ext] || 'application/octet-stream' });
    res.end(data);
  });
}

const server = http.createServer((req, res) => {
  const url = req.url.split('?')[0];

  // 查询全站累计功德
  if (req.method === 'GET' && url === '/api/merit') {
    return sendJSON(res, 200, { total: state.total });
  }

  // 敲木鱼:累加功德。body: {add: n}(1..100),缺省 +1
  if (req.method === 'POST' && url === '/api/merit') {
    let raw = '';
    req.on('data', (c) => {
      raw += c;
      if (raw.length > 1e4) req.destroy(); // 防滥用
    });
    req.on('end', () => {
      let add = 1;
      try {
        const body = raw ? JSON.parse(raw) : {};
        if (Number.isInteger(body.add)) add = body.add;
      } catch (_) { /* 用默认 +1 */ }
      add = Math.max(1, Math.min(100, add));
      state.total += add;
      persistSoon();
      sendJSON(res, 200, { total: state.total, added: add });
    });
    return;
  }

  return serveStatic(req, res);
});

const port = process.env.PORT || 3000;
server.listen(port, '0.0.0.0', () => {
  console.log(`赛博功德 running on 0.0.0.0:${port}  data=${DATA_FILE}  total=${state.total}`);
});

// 退出前尽量保存一次
function flushSync() {
  try {
    fs.writeFileSync(DATA_FILE, JSON.stringify(state));
  } catch (_) {}
}
process.on('SIGTERM', () => { flushSync(); process.exit(0); });
process.on('SIGINT', () => { flushSync(); process.exit(0); });
