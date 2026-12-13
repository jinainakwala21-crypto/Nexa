const http = require('http');
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const { spawn } = require('child_process');

const PORT = Number(process.env.PORT) || 3000;
const UUID = (process.env.UUID || 'd342d11e-d424-4583-b36e-524ab1f0afa4').trim();
const SUB_NAME = (process.env.SUB_NAME || 'MyNode').trim();
const CUSTOM_DOMAIN = (process.env.DOMAIN || '').trim();
const XHTTP_PATH = (process.env.XHTTP_PATH || '/xhttp').trim();

const XRAY_BIN = '/tmp/xray';
const XRAY_CONFIG = '/tmp/xray-config.json';
const XRAY_PORT = 10000;

let xrayProcess = null;
let xrayReady = false;

const CF_ENDPOINTS = [
  { host: '104.16.0.0', label: 'CF-01' },
  { host: '104.17.0.0', label: 'CF-02' },
  { host: '104.18.0.0', label: 'CF-03' },
  { host: '104.19.0.0', label: 'CF-04' },
  { host: '104.21.0.0', label: 'CF-05' },
  { host: '172.66.44.1', label: 'CF-06' },
  { host: '172.67.0.0', label: 'CF-07' },
  { host: '162.159.192.0', label: 'CF-08' },
  { host: 'engage.cloudflareclient.com', label: 'CF-09' },
  { host: 'icook.hk', label: 'CF-10' }
];

function extractFileFromZipBuffer(zipBuf, targetName) {
  let eocdOffset = -1;
  for (let i = zipBuf.length - 22; i >= Math.max(0, zipBuf.length - 65557); i--) {
    if (zipBuf.readUInt32LE(i) === 0x06054b50) {
      eocdOffset = i;
      break;
    }
  }
  if (eocdOffset === -1) throw new Error('Invalid ZIP: EOCD not found');

  const cdCount = zipBuf.readUInt16LE(eocdOffset + 10);
  let cdOffset = zipBuf.readUInt32LE(eocdOffset + 16);

  for (let i = 0; i < cdCount; i++) {
    if (zipBuf.readUInt32LE(cdOffset) !== 0x02014b50) {
      throw new Error('Invalid ZIP central directory');
    }
    const method = zipBuf.readUInt16LE(cdOffset + 10);
    const compSize = zipBuf.readUInt32LE(cdOffset + 20);
    const nameLen = zipBuf.readUInt16LE(cdOffset + 28);
    const extraLen = zipBuf.readUInt16LE(cdOffset + 30);
    const commentLen = zipBuf.readUInt16LE(cdOffset + 32);
    const localHeaderOffset = zipBuf.readUInt32LE(cdOffset + 42);
    const fileName = zipBuf.subarray(cdOffset + 46, cdOffset + 46 + nameLen).toString('utf8');

    if (fileName === targetName) {
      const lfhNameLen = zipBuf.readUInt16LE(localHeaderOffset + 26);
      const lfhExtraLen = zipBuf.readUInt16LE(localHeaderOffset + 28);
      const dataStart = localHeaderOffset + 30 + lfhNameLen + lfhExtraLen;
      const compData = zipBuf.subarray(dataStart, dataStart + compSize);
      if (method === 0) return compData;
      if (method === 8) return zlib.inflateRawSync(compData);
      throw new Error(`Unsupported ZIP compression method: ${method}`);
    }

    cdOffset += 46 + nameLen + extraLen + commentLen;
  }
  throw new Error(`File ${targetName} not found in ZIP`);
}

async function ensureXray() {
  if (fs.existsSync(XRAY_BIN)) return;

  const arch = process.arch === 'arm64' ? 'Xray-linux-arm64-v8a.zip' : 'Xray-linux-64.zip';
  const url = `https://github.com/XTLS/Xray-core/releases/latest/download/${arch}`;
  console.log(`Downloading Xray-core from ${url}...`);

  const res = await fetch(url, { redirect: 'follow' });
  if (!res.ok) {
    throw new Error(`Failed to download Xray-core: HTTP ${res.status}`);
  }
  const zipBuf = Buffer.from(await res.arrayBuffer());
  const xrayBuf = extractFileFromZipBuffer(zipBuf, 'xray');
  fs.writeFileSync(XRAY_BIN, xrayBuf);
  fs.chmodSync(XRAY_BIN, 0o755);
  console.log('Xray-core extracted to', XRAY_BIN);
}

function startXray() {
  const config = {
    log: { loglevel: 'warning' },
    inbounds: [
      {
        listen: '127.0.0.1',
        port: XRAY_PORT,
        protocol: 'vless',
        settings: {
          clients: [{ id: UUID }],
          decryption: 'none'
        },
        streamSettings: {
          network: 'xhttp',
          xhttpSettings: {
            path: XHTTP_PATH,
            mode: 'auto'
          }
        }
      }
    ],
    outbounds: [{ protocol: 'freedom', tag: 'direct' }]
  };

  fs.writeFileSync(XRAY_CONFIG, JSON.stringify(config, null, 2));
  xrayProcess = spawn(XRAY_BIN, ['run', '-c', XRAY_CONFIG], { stdio: 'inherit' });
  xrayReady = true;

  xrayProcess.on('exit', (code) => {
    xrayReady = false;
    console.error(`Xray exited with code ${code}, restarting in 2s...`);
    setTimeout(startXray, 2000);
  });
}

function getActiveDomain(req) {
  if (CUSTOM_DOMAIN) return CUSTOM_DOMAIN;
  const hostHeader = req.headers['x-forwarded-host'] || req.headers.host || 'localhost';
  return hostHeader.split(':')[0];
}

function buildNodes(domain) {
  const encodedPath = encodeURIComponent(XHTTP_PATH);
  const nodes = [
    {
      name: `${SUB_NAME}-Direct`,
      address: domain,
      port: 443,
      domain
    },
    ...CF_ENDPOINTS.map((ep) => ({
      name: `${SUB_NAME}-${ep.label}`,
      address: ep.host,
      port: 443,
      domain
    }))
  ];

  return nodes.map((n) => ({
    ...n,
    uri: `vless://${UUID}@${n.address}:${n.port}?encryption=none&security=tls&sni=${n.domain}&type=xhttp&host=${n.domain}&path=${encodedPath}&mode=auto#${encodeURIComponent(n.name)}`
  }));
}

function buildSingboxJson(nodes) {
  const outbounds = nodes.map((n) => ({
    type: 'vless',
    tag: n.name,
    server: n.address,
    server_port: n.port,
    uuid: UUID,
    tls: {
      enabled: true,
      server_name: n.domain
    },
    transport: {
      type: 'http',
      host: [n.domain],
      path: XHTTP_PATH
    }
  }));

  return JSON.stringify({
    outbounds: [
      {
        type: 'urltest',
        tag: SUB_NAME,
        outbounds: nodes.map((n) => n.name),
        url: 'http://www.gstatic.com/generate_204',
        interval: '5m'
      },
      ...outbounds,
      { type: 'direct', tag: 'direct' }
    ]
  }, null, 2);
}

const server = http.createServer((req, res) => {
  const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
  const pathname = url.pathname;

  if (pathname.startsWith(XHTTP_PATH)) {
    if (!xrayReady) {
      res.writeHead(503, { 'Content-Type': 'text/plain' });
      res.end('Xray starting');
      return;
    }

    const proxyReq = http.request(
      {
        hostname: '127.0.0.1',
        port: XRAY_PORT,
        path: req.url,
        method: req.method,
        headers: req.headers,
        timeout: 0
      },
      (proxyRes) => {
        res.writeHead(proxyRes.statusCode || 200, proxyRes.headers);
        proxyRes.pipe(res);
      }
    );

    proxyReq.on('error', () => {
      if (!res.headersSent) {
        res.writeHead(502, { 'Content-Type': 'text/plain' });
      }
      res.end();
    });

    req.pipe(proxyReq);
    return;
  }

  if (pathname === '/' || pathname === '') {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end('<!doctype html><html><head><meta charset="utf-8"><title>Service Online</title></head><body style="font-family:system-ui;max-width:600px;margin:60px auto;padding:0 16px"><h1>Service Running</h1><p>Status: OK</p></body></html>');
    return;
  }

  if (pathname === '/health') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ status: 'ok', xray: xrayReady }));
    return;
  }

  if (pathname === `/${UUID}`) {
    const domain = getActiveDomain(req);
    const nodes = buildNodes(domain);
    const target = (url.searchParams.get('target') || '').toLowerCase();
    const ua = (req.headers['user-agent'] || '').toLowerCase();

    if (target === 'singbox' || (!target && (ua.includes('sing-box') || ua.includes('sfa')))) {
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(buildSingboxJson(nodes));
      return;
    }

    if (target === 'v2ray' || target === 'raw' || (!target && !ua.includes('mozilla'))) {
      const b64 = Buffer.from(nodes.map((n) => n.uri).join('\n')).toString('base64');
      res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end(b64);
      return;
    }

    const baseUrl = `https://${domain}/${UUID}`;
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end(`<!doctype html>
<html>
<head><meta charset="utf-8"><title>${SUB_NAME} Subscription</title></head>
<body style="font-family:system-ui;max-width:760px;margin:40px auto;padding:0 16px;line-height:1.6">
  <h2>${SUB_NAME} (${domain})</h2>
  <p><strong>V2RayNG / V2RayN / Shadowrocket / NekoBox (XHTTP):</strong><br><code>${baseUrl}?target=v2ray</code></p>
  <p><strong>Sing-box:</strong><br><code>${baseUrl}?target=singbox</code></p>
  <h3>Nodes (${nodes.length})</h3>
  <pre style="background:#f4f4f5;padding:12px;border-radius:8px;overflow:auto">${nodes.map((n) => n.uri).join('\n')}</pre>
</body>
</html>`);
    return;
  }

  res.writeHead(404, { 'Content-Type': 'text/plain' });
  res.end('Not Found');
});

server.requestTimeout = 0;
server.headersTimeout = 0;

ensureXray()
  .then(() => {
    startXray();
    server.listen(PORT, () => {
      console.log(`Server listening on port ${PORT}`);
    });
  })
  .catch((err) => {
    console.error('Startup error:', err);
    process.exit(1);
  });
