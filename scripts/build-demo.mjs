import { mkdir, readFile, writeFile, copyFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const root = fileURLToPath(new URL('../', import.meta.url));
const output = path.join(root, 'dist');
await mkdir(output, { recursive: true });
// Publish only browser assets; server code, databases and .env stay private.
for (const file of ['styles.css', 'polish.css', 'app.js', 'demo-data.js']) {
  await copyFile(path.join(root, 'public', file), path.join(output, file));
}
const html = await readFile(path.join(root, 'public/index.html'), 'utf8');
await writeFile(path.join(output, 'index.html'), html.replace('<head>', '<head>\n  <meta name="relay-mode" content="demo">'));
console.log('Portfolio demo built in dist/');
