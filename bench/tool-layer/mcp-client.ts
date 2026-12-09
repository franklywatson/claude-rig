/**
 * Minimal MCP stdio client (newline-delimited JSON-RPC) for the benchmark:
 * one long-lived server process, sequential requests matched by id.
 */
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';

export interface McpToolResult {
  /** concatenated text content — what the model would see */
  text: string;
  isError: boolean;
}

export class McpClient {
  private child: ChildProcessWithoutNullStreams;
  private buf = '';
  private nextId = 1;
  private pending = new Map<number, (msg: any) => void>();

  private constructor(command: string, args: string[], env?: NodeJS.ProcessEnv) {
    this.child = spawn(command, args, { stdio: ['pipe', 'pipe', 'pipe'], env: env ?? process.env });
    this.child.stdout.on('data', (b: Buffer) => {
      this.buf += b.toString('utf8');
      let i;
      while ((i = this.buf.indexOf('\n')) >= 0) {
        const line = this.buf.slice(0, i).trim();
        this.buf = this.buf.slice(i + 1);
        if (!line) continue;
        let msg: any;
        try { msg = JSON.parse(line); } catch { continue; }
        const cb = typeof msg.id === 'number' ? this.pending.get(msg.id) : undefined;
        if (cb) { this.pending.delete(msg.id); cb(msg); }
      }
    });
    this.child.stderr.on('data', () => { /* server logs: ignored */ });
  }

  static async start(command: string, args: string[], env?: NodeJS.ProcessEnv): Promise<McpClient> {
    const c = new McpClient(command, args, env);
    await c.request('initialize', {
      protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'rig-bench', version: '0' },
    }, 120_000);
    c.notify('notifications/initialized');
    return c;
  }

  notify(method: string, params?: unknown) {
    this.child.stdin.write(JSON.stringify({ jsonrpc: '2.0', method, ...(params ? { params } : {}) }) + '\n');
  }

  request(method: string, params: unknown, timeoutMs = 60_000): Promise<any> {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const t = setTimeout(() => { this.pending.delete(id); reject(new Error(method + ' timed out')); }, timeoutMs);
      this.pending.set(id, msg => {
        clearTimeout(t);
        if (msg.error) reject(new Error(msg.error.message ?? 'mcp error'));
        else resolve(msg.result);
      });
      this.child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
    });
  }

  async callTool(name: string, args: Record<string, unknown>, timeoutMs?: number): Promise<McpToolResult> {
    const r = await this.request('tools/call', { name, arguments: args }, timeoutMs);
    const text = Array.isArray(r?.content)
      ? r.content.map((c: any) => (typeof c?.text === 'string' ? c.text : '')).join('')
      : '';
    return { text, isError: r?.isError === true };
  }

  close() { this.child.kill(); }
}
