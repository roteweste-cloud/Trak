// Liefert die Messseite aus und schreibt ihr Ergebnis in eine Datei: node server.ts <Ordner> <Ergebnis> <Port>
import { createServer } from 'node:http';
import { readFile, writeFile } from 'node:fs/promises';
import { extname, join, normalize } from 'node:path';

const [dir, out, port] = process.argv.slice(2);
const TYPES: Record<string, string> = { '.html': 'text/html', '.js': 'text/javascript', '.mp4': 'video/mp4', '.css': 'text/css' };
createServer(async (q, a) => {
  if (q.method === 'POST') {
    const parts: Buffer[] = [];
    for await (const c of q) parts.push(c as Buffer);
    await writeFile(out!, Buffer.concat(parts));
    return a.end('ok');
  }
  const path = normalize(new URL(q.url!, 'http://x').pathname).replace(/^[\\/]+/, '') || 'index.html';
  try {
    const data = await readFile(join(dir!, path));
    a.writeHead(200, { 'content-type': TYPES[extname(path)] ?? 'application/octet-stream' }).end(data);
  } catch {
    a.writeHead(404).end();
  }
}).listen(Number(port), '127.0.0.1');
