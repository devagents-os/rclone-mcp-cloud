const http = require('http');
const { spawn } = require('child_process');

const TOKEN = (process.env.RCLONE_MCP_TOKEN || '').trim();
const PORT = Number(process.env.PORT) || 10000;
const TARGET_HOST = '127.0.0.1';
const TARGET_PORT = 3000;
const RCLONE_CONF = '/root/.config/rclone/rclone.conf';
const PREFIX = `/${TOKEN}`;

if (!TOKEN) {
  console.error('WARNING: RCLONE_MCP_TOKEN is not set. All requests will return 404.');
}

function sendJson(res, status, obj) {
  if (res.headersSent) return;
  res.writeHead(status, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(obj));
}

function handleDirectUpload(req, res, targetUrl) {
  if (req.method !== 'PUT' && req.method !== 'POST') {
    return sendJson(res, 405, { ok: false, error: 'Use PUT or POST for /upload' });
  }

  let parsed;
  try {
    parsed = new URL(targetUrl, 'http://localhost');
  } catch {
    return sendJson(res, 400, { ok: false, error: 'Invalid upload URL' });
  }

  let remote = '';
  let destPath = '';

  // Supports both:
  //   PUT /TOKEN/upload?remote=devagents-drive&path=watch-prepx/EP01.mp4
  //   PUT /TOKEN/upload/devagents-drive/watch-prepx/EP01.mp4
  if (parsed.pathname === '/upload' || parsed.pathname === '/upload/') {
    remote = (parsed.searchParams.get('remote') || '').replace(/:$/, '').trim();
    destPath = (parsed.searchParams.get('path') || '').replace(/^\/+/, '');
  } else {
    const rest = parsed.pathname.slice('/upload/'.length);
    const rawParts = rest.split('/').filter(Boolean);
    if (rawParts.length < 2) {
      return sendJson(res, 400, {
        ok: false,
        error: 'Expected /upload/<remote>/<path/to/file> or /upload?remote=<remote>&path=<path>',
      });
    }
    try {
      remote = decodeURIComponent(rawParts[0]).replace(/:$/, '').trim();
      destPath = rawParts.slice(1).map((p) => decodeURIComponent(p)).join('/');
    } catch {
      return sendJson(res, 400, { ok: false, error: 'Malformed URL encoding in path' });
    }
  }

  if (!/^[a-zA-Z0-9][a-zA-Z0-9_-]*$/.test(remote)) {
    return sendJson(res, 400, { ok: false, error: `Invalid remote name: ${remote}` });
  }

  const segments = destPath.split('/').filter(Boolean);
  if (segments.length === 0 || segments.some((s) => s === '.' || s === '..')) {
    return sendJson(res, 400, { ok: false, error: `Invalid destination path: ${destPath}` });
  }

  const cleanDest = segments.join('/');
  const rcloneTarget = `${remote}:${cleanDest}`;

  // Disable timeouts for large multi-hundred-MB / 1GB+ video uploads
  req.setTimeout(0);
  res.setTimeout(0);

  const startedAt = Date.now();
  let bytesReceived = 0;
  let stderrBuf = '';
  let finished = false;

  const rclone = spawn(
    'rclone',
    [
      'rcat',
      '--config',
      RCLONE_CONF,
      '--drive-chunk-size',
      '16M',
      '--low-level-retries',
      '5',
      rcloneTarget,
    ],
    { stdio: ['pipe', 'pipe', 'pipe'] }
  );

  rclone.stderr.on('data', (chunk) => {
    stderrBuf += chunk.toString();
    if (stderrBuf.length > 4096) {
      stderrBuf = stderrBuf.slice(-4096);
    }
  });

  // Prevent unhandled EPIPE if rclone exits before request finishes streaming
  rclone.stdin.on('error', () => {});

  req.on('data', (chunk) => {
    bytesReceived += chunk.length;
  });

  req.pipe(rclone.stdin);

  const abortUpload = () => {
    if (!finished) {
      finished = true;
      rclone.kill('SIGTERM');
    }
  };

  req.on('aborted', abortUpload);
  req.on('error', abortUpload);
  res.on('close', () => {
    if (!res.writableEnded) abortUpload();
  });

  rclone.on('error', (err) => {
    finished = true;
    console.error(`Upload spawn error [${rcloneTarget}]:`, err.message);
    sendJson(res, 500, { ok: false, error: `Failed to start rclone: ${err.message}` });
  });

  rclone.on('close', (code) => {
    finished = true;
    const elapsedSec = Number(((Date.now() - startedAt) / 1000).toFixed(1));
    if (code === 0) {
      console.log(`Uploaded ${bytesReceived} bytes -> ${rcloneTarget} (${elapsedSec}s)`);
      sendJson(res, 200, {
        ok: true,
        remote,
        path: cleanDest,
        bytes: bytesReceived,
        seconds: elapsedSec,
      });
    } else {
      console.error(`Upload failed [${rcloneTarget}] code=${code}: ${stderrBuf.trim()}`);
      sendJson(res, 500, {
        ok: false,
        code,
        remote,
        path: cleanDest,
        bytes: bytesReceived,
        error: stderrBuf.trim() || `rclone exited with code ${code}`,
      });
    }
  });
}

const server = http.createServer((req, res) => {
  const url = req.url || '/';

  // Safe health/keep-alive endpoint (for Render / UptimeRobot)
  if (url === '/health') {
    res.writeHead(200, { 'Content-Type': 'text/plain' });
    return res.end('ok');
  }

  // Return 404 (not 401) for any unauthorized or /.well-known OAuth probe paths
  if (!TOKEN || (url !== PREFIX && !url.startsWith(PREFIX + '/') && !url.startsWith(PREFIX + '?'))) {
    res.writeHead(404, { 'Content-Type': 'text/plain' });
    return res.end('Not Found');
  }

  const targetPath = url.slice(PREFIX.length) || '/';

  // Direct streaming file upload route (supports 1GB+ files, zero disk buffering)
  if (
    targetPath === '/upload' ||
    targetPath.startsWith('/upload/') ||
    targetPath.startsWith('/upload?')
  ) {
    return handleDirectUpload(req, res, targetPath);
  }

  // Forward all other paths (including /mcp) to local rclone-mcp
  const headers = { ...req.headers, host: `${TARGET_HOST}:${TARGET_PORT}` };
  delete headers['content-length'];
  if (req.headers['content-length']) {
    headers['content-length'] = req.headers['content-length'];
  }

  const proxyReq = http.request(
    {
      hostname: TARGET_HOST,
      port: TARGET_PORT,
      path: targetPath,
      method: req.method,
      headers,
    },
    (proxyRes) => {
      const resHeaders = { ...proxyRes.headers };
      if ((resHeaders['content-type'] || '').includes('text/event-stream')) {
        resHeaders['cache-control'] = 'no-cache';
        resHeaders['x-accel-buffering'] = 'no';
      }

      if (!res.headersSent) {
        res.writeHead(proxyRes.statusCode || 502, resHeaders);
      }
      proxyRes.pipe(res, { end: true });
    }
  );

  req.on('aborted', () => proxyReq.destroy());
  res.on('close', () => {
    if (!res.writableEnded) proxyReq.destroy();
  });

  proxyReq.on('error', (err) => {
    console.error(`Proxy error [${req.method} ${targetPath}]:`, err.message);
    if (!res.headersSent) {
      res.writeHead(502, { 'Content-Type': 'text/plain' });
      res.end('Bad Gateway: rclone-mcp is starting up or unreachable');
    } else {
      res.end();
    }
  });

  req.pipe(proxyReq, { end: true });
});

// Allow long-running streaming uploads and MCP calls without premature disconnects
server.requestTimeout = 0;
server.keepAliveTimeout = 65000;
server.headersTimeout = 66000;

server.listen(PORT, '0.0.0.0', () => {
  console.log(`Auth proxy + upload endpoint listening on 0.0.0.0:${PORT} -> http://${TARGET_HOST}:${TARGET_PORT}`);
});
