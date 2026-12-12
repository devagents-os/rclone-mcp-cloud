const http = require('http');

const TOKEN = (process.env.RCLONE_MCP_TOKEN || '').trim();
const PORT = Number(process.env.PORT) || 10000;
const TARGET_HOST = '127.0.0.1';
const TARGET_PORT = 3000;
const PREFIX = `/${TOKEN}`;

if (!TOKEN) {
  console.error('WARNING: RCLONE_MCP_TOKEN is not set. All MCP requests will return 404.');
}

const server = http.createServer((req, res) => {
  const url = req.url || '/';

  // Safe health/keep-alive endpoint (for Render or cron-job.org)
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

  const headers = { ...req.headers, host: `${TARGET_HOST}:${TARGET_PORT}` };
  delete headers['content-length']; // Let Node recalculate if needed, or keep for non-chunked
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
      // Ensure SSE / streaming responses flush immediately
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

  // Clean up upstream request if the client disconnects early (common with MCP/SSE)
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

// Keep connections alive for long-running MCP tool calls
server.keepAliveTimeout = 65000;
server.headersTimeout = 66000;

server.listen(PORT, '0.0.0.0', () => {
  console.log(`Auth proxy listening on 0.0.0.0:${PORT} -> http://${TARGET_HOST}:${TARGET_PORT}`);
});
