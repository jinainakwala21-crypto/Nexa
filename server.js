const http = require('http');
const net = require('net');
const { WebSocketServer } = require('ws');

const PORT = Number(process.env.PORT) || 3000;
const UUID = (process.env.UUID || 'd342d11e-d424-4583-b36e-524ab1f0afa4').trim();
const SUB_NAME = (process.env.SUB_NAME || 'MyNode').trim();
const CUSTOM_DOMAIN = (process.env.DOMAIN || '').trim();
const WS_PATH = (process.env.WS_PATH || '/').trim();

const UUID_HEX = UUID.replace(/-/g, '').toLowerCase();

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

function getActiveDomain(req) {
  if (CUSTOM_DOMAIN) return CUSTOM_DOMAIN;
  const hostHeader = req.headers['x-forwarded-host'] || req.headers.host || 'localhost';
  return hostHeader.split(':')[0];
}

function buildNodes(domain) {
  const encodedPath = encodeURIComponent(WS_PATH);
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
    uri: `vless://${UUID}@${n.address}:${n.port}?encryption=none&security=tls&sni=${n.domain}&type=ws&host=${n.domain}&path=${encodedPath}#${encodeURIComponent(n.name)}`
  }));
}

function buildClashYaml(nodes) {
  const proxies = nodes.map((n) => [
    `  - name: "${n.name}"`,
    `    type: vless`,
    `    server: ${n.address}`,
    `    port: ${n.port}`,
    `    uuid: ${UUID}`,
    `    tls: true`,
    `    servername: ${n.domain}`,
    `    network: ws`,
    `    ws-opts:`,
    `      path: "${WS_PATH}"`,
    `      headers:`,
    `        Host: ${n.domain}`
  ].join('\n')).join('\n');

  const names = nodes.map((n) => `      - "${n.name}"`).join('\n');

  return [
    'port: 7890',
    'allow-lan: true',
    'mode: rule',
    'log-level: info',
    'proxies:',
    proxies,
    'proxy-groups:',
    `  - name: "${SUB_NAME}"`,
    '    type: url-test',
    '    url: http://www.gstatic.com/generate_204',
    '    interval: 300',
    '    proxies:',
    names,
    'rules:',
    `  - MATCH,${SUB_NAME}`
  ].join('\n');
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
      type: 'ws',
      path: WS_PATH,
      headers: {
        Host: n.domain
      }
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

  if (pathname === '/' || pathname === '') {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end('<!doctype html><html><head><meta charset="utf-8"><title>Service Online</title></head><body style="font-family:system-ui;max-width:600px;margin:60px auto;padding:0 16px"><h1>Service Running</h1><p>Status: OK</p></body></html>');
    return;
  }

  if (pathname === '/health') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ status: 'ok' }));
    return;
  }

  if (pathname === `/${UUID}`) {
    const domain = getActiveDomain(req);
    const nodes = buildNodes(domain);
    const target = (url.searchParams.get('target') || '').toLowerCase();
    const ua = (req.headers['user-agent'] || '').toLowerCase();

    if (target === 'clash' || (!target && ua.includes('clash'))) {
      res.writeHead(200, { 'Content-Type': 'text/yaml; charset=utf-8' });
      res.end(buildClashYaml(nodes));
      return;
    }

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
  <p><strong>V2Ray / Shadowrocket / DarkTunnel / NekoBox:</strong><br><code>${baseUrl}?target=v2ray</code></p>
  <p><strong>Clash / Mihomo:</strong><br><code>${baseUrl}?target=clash</code></p>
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

const wss = new WebSocketServer({ noServer: true });

server.on('upgrade', (req, socket, head) => {
  const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
  if (url.pathname !== WS_PATH) {
    socket.destroy();
    return;
  }
  wss.handleUpgrade(req, socket, head, (ws) => {
    wss.emit('connection', ws, req);
  });
});

wss.on('connection', (ws) => {
  let remoteSocket = null;
  let remoteConnected = false;
  let headerParsed = false;
  const pendingChunks = [];

  ws.on('message', (msg) => {
    const buf = Buffer.isBuffer(msg) ? msg : Buffer.from(msg);

    if (headerParsed) {
      if (remoteConnected && remoteSocket && !remoteSocket.destroyed) {
        remoteSocket.write(buf);
      } else {
        pendingChunks.push(buf);
      }
      return;
    }

    try {
      if (buf.length < 24) {
        ws.close();
        return;
      }

      const version = buf[0];
      const clientUuid = buf.subarray(1, 17).toString('hex').toLowerCase();
      if (clientUuid !== UUID_HEX) {
        ws.close();
        return;
      }

      const addonLen = buf[17];
      let offset = 18 + addonLen;
      if (buf.length < offset + 4) {
        ws.close();
        return;
      }

      const cmd = buf[offset];
      if (cmd !== 1) {
        ws.close();
        return;
      }
      offset += 1;

      const targetPort = buf.readUInt16BE(offset);
      offset += 2;

      const addrType = buf[offset];
      offset += 1;

      let targetHost = '';
      if (addrType === 1) {
        targetHost = Array.from(buf.subarray(offset, offset + 4)).join('.');
        offset += 4;
      } else if (addrType === 2) {
        const domainLen = buf[offset];
        offset += 1;
        targetHost = buf.subarray(offset, offset + domainLen).toString('utf8');
        offset += domainLen;
      } else if (addrType === 3) {
        const parts = [];
        for (let i = 0; i < 16; i += 2) {
          parts.push(buf.readUInt16BE(offset + i).toString(16));
        }
        targetHost = parts.join(':');
        offset += 16;
      } else {
        ws.close();
        return;
      }

      headerParsed = true;
      const initialPayload = buf.subarray(offset);
      if (initialPayload.length > 0) {
        pendingChunks.push(initialPayload);
      }

      remoteSocket = net.connect({ host: targetHost, port: targetPort }, () => {
        remoteConnected = true;
        if (ws.readyState === ws.OPEN) {
          ws.send(Buffer.from([version, 0]));
        }
        while (pendingChunks.length > 0) {
          const chunk = pendingChunks.shift();
          if (remoteSocket && !remoteSocket.destroyed) {
            remoteSocket.write(chunk);
          }
        }
      });

      remoteSocket.on('data', (chunk) => {
        if (ws.readyState === ws.OPEN) {
          ws.send(chunk);
        }
      });

      remoteSocket.on('close', () => {
        if (ws.readyState === ws.OPEN || ws.readyState === ws.CONNECTING) {
          ws.close();
        }
      });

      remoteSocket.on('error', () => {
        if (ws.readyState === ws.OPEN || ws.readyState === ws.CONNECTING) {
          ws.close();
        }
      });
    } catch {
      ws.close();
    }
  });

  ws.on('close', () => {
    if (remoteSocket && !remoteSocket.destroyed) {
      remoteSocket.destroy();
    }
  });

  ws.on('error', () => {
    if (remoteSocket && !remoteSocket.destroyed) {
      remoteSocket.destroy();
    }
  });
});

server.listen(PORT, () => {
  console.log(`Server listening on port ${PORT}`);
});
