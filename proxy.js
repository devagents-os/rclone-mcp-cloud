const http = require('http');

const TOKEN = process.env.RCLONE_MCP_TOKEN;
const PORT = process.env.PORT || 10000;
const PREFIX = `/${TOKEN}`;

http.createServer((req, res) => {
  if (!TOKEN || !req.url.startsWith(PREFIX + '/')) {
    res.writeHead(401, { 'Content-Type': 'text/plain' });
    return res.end('Unauthorized');
  }

  const targetPath = req.url.slice(PREFIX.length);
  const proxyReq = http.request(
    {
      hostname: '127.0.0.1',
      port: 3000,
      path: targetPath,
      method: req.method,
      headers: { ...req.headers, host: '127.0.0.1:3000' },
    },
    (proxyRes) => {
      res.writeHead(proxyRes.statusCode, proxyRes.headers);
      proxyRes.pipe(res, { end: true });
    }
  );

  proxyReq.on('error', () => {
    res.writeHead(502);
    res.end('Bad Gateway');
  });

  req.pipe(proxyReq, { end: true });
}).listen(PORT, '0.0.0.0', () => {
  console.log(`Auth proxy listening on port ${PORT}`);
});
