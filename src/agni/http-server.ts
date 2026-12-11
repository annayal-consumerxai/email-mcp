import http from 'node:http';
import { timingSafeEqual } from 'node:crypto';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { AccountManager } from '../account-manager.js';
import { createServer } from '../server.js';

/**
 * One shared email MCP for every Claude chat on the VPS (Ankit, 2026-12-11).
 *
 * Over stdio each chat started its own copy (~75 MB each, 31 copies = 2.4 GB). Here one
 * process listens on loopback only and answers every chat over Streamable HTTP in
 * stateless mode: each POST gets a fresh McpServer + transport, while the account
 * manager (and its mail connections) is shared. A bearer token is required.
 */
export async function startHttpServer(port: number, token: string): Promise<void> {
  const accountManager = new AccountManager();
  const expected = Buffer.from(`Bearer ${token}`);

  const authorised = (req: http.IncomingMessage): boolean => {
    const got = Buffer.from(req.headers.authorization ?? '');
    return got.length === expected.length && timingSafeEqual(got, expected);
  };

  const httpServer = http.createServer(async (req, res) => {
    const path = (req.url ?? '').split('?')[0];
    if (path === '/health') {
      res.writeHead(200).end('ok');
      return;
    }
    if (path !== '/mcp') {
      res.writeHead(404).end();
      return;
    }
    if (!authorised(req)) {
      res.writeHead(401).end();
      return;
    }
    if (req.method !== 'POST') {
      res.writeHead(405, { Allow: 'POST' }).end();
      return;
    }
    try {
      const { server } = await createServer(accountManager);
      const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
      res.on('close', () => {
        void transport.close();
        void server.close();
      });
      await server.connect(transport);
      await transport.handleRequest(req, res);
    } catch (error) {
      console.error('email-mcp http request failed:', error);
      if (!res.headersSent) res.writeHead(500).end();
    }
  });

  await new Promise<void>((resolve) => httpServer.listen(port, '127.0.0.1', resolve));
  console.error(`email-mcp listening on http://127.0.0.1:${port}/mcp`);
}
