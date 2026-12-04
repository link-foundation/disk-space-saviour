/** Capture the Bun command example with a locally installed Playwright/Chrome.
 * PLAYWRIGHT_MODULE=/path/to/playwright/index.mjs bun experiments/issue-62/capture-preview.mjs
 * Browsers are closed and the original source is restored even on failure.
 */
import { execFileSync } from 'node:child_process';
import { createServer } from 'node:http';
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { join, extname } from 'node:path';

const { chromium } = await import(
  process.env.PLAYWRIGHT_MODULE ?? 'playwright'
);
const app = 'examples/universal-app';
const source = join(app, 'src/App.js');
const original = readFileSync(source, 'utf8');
const screenshots = 'docs/screenshots/issue-62';
mkdirSync(screenshots, { recursive: true });
const types = {
  '.html': 'text/html',
  '.js': 'application/javascript',
  '.css': 'text/css',
};
const server = createServer((request, response) => {
  try {
    const path =
      request.url === '/' ? '/index.html' : request.url.split('?')[0];
    if (path.includes('..')) {
      throw new Error('invalid path');
    }
    response.setHeader(
      'content-type',
      types[extname(path)] ?? 'application/octet-stream'
    );
    response.end(readFileSync(join(app, 'dist', path)));
  } catch {
    response.writeHead(404).end();
  }
});
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
let browser;
try {
  browser = await chromium.launch({
    executablePath: '/usr/bin/google-chrome',
    args: ['--no-sandbox'],
  });
  const page = await browser.newPage({
    viewport: { width: 1280, height: 900 },
  });
  const url = `http://127.0.0.1:${server.address().port}/`;
  for (const stage of ['before', 'after']) {
    writeFileSync(
      source,
      stage === 'before'
        ? original.replace(
            'bunx --bun disk-space-saviour',
            'npx disk-space-saviour'
          )
        : original
    );
    execFileSync('bun', ['run', '--cwd', app, 'build'], { stdio: 'inherit' });
    await page.goto(url, { waitUntil: 'networkidle' });
    await page
      .getByText(
        stage === 'before'
          ? 'npx disk-space-saviour scan --json > report.json'
          : 'bunx --bun disk-space-saviour scan --json > report.json',
        { exact: true }
      )
      .waitFor();
    await page.screenshot({
      path: `${screenshots}/${stage}.png`,
      fullPage: true,
    });
  }
} finally {
  writeFileSync(source, original);
  await browser?.close();
  await new Promise((resolve) => server.close(resolve));
}
