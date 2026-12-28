// SPDX-License-Identifier: AGPL-3.0-or-later
// Browser checks use a temporary local server unless SITE_URL is supplied.
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { mkdir, readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import AxeBuilder from '@axe-core/playwright';
import { checkThemes } from './themes.mjs';

const root = fileURLToPath(new URL('../../site/', import.meta.url));
const releases = JSON.parse(await readFile(new URL('./releases.json', import.meta.url), 'utf8'));
const mascots = { imvault: 'imvault-keeper', witmoot: 'witmoot-knight', songstead: 'songstead-jukebox', folkweave: 'folkweave-loom', tidings: 'tidings-town-crier', overlook: 'overlook-lookout' };
const routes = ['/', '/imvault/', '/witmoot/', '/songstead/', '/folkweave/', '/tidings/', '/folkweave/docs/', '/tidings/docs/', '/comfylib/', '/overlook/', '/overlook/docs/', '/comfysso/', '/principles/', '/imvault/docs/', '/witmoot/docs/', '/songstead/docs/', '/404.html'];
const screenshotDir = process.env.SCREENSHOT_DIR;
let server;
let browser;
let checks = 0;
function check(condition, message) { assert.ok(condition, message); checks++; }

async function checkMenu(browser, base) {
  const page = await browser.newPage({ viewport: { width: 360, height: 800 } });
  const external = [];
  await page.route('**/*', route => {
    if (new URL(route.request().url()).origin === new URL(base).origin) return route.continue();
    external.push(route.request().url());
    return route.abort();
  });
  await page.goto(base);
  await page.getByRole('link', {name: 'Connect their menus'}).click();
  const list = page.locator('#menu-list');
  const copy = page.locator('#copy-menu');
  const photo = page.getByLabel('Imvault address');
  const reader = page.getByLabel('Tidings address');
  await reader.fill('https://read.example.org/news');
  for (const bad of ['data:text/plain,no', 'javascript:void(0)', 'https:///bad', 'https://@bad', 'https://user:p@bad',
    'https://bad/#', 'https://bad/?token=q', 'https://bad:0', 'https://bad:70000', 'https://bad/%xx', 'https://bad/a b',
    'https://read.example.org/news/', 'https://bad\\host']) {
    await photo.fill(bad);
    check(await copy.isDisabled() && !await list.inputValue() && await photo.getAttribute('aria-invalid') === 'true',
      'Invalid address clears the entire menu: ' + bad);
  }
  await photo.fill('http://[::1]:8080/photos');
  const good = await list.inputValue();
  assert.deepEqual(JSON.parse(good), [
    { id: 'imvault', url: 'http://[::1]:8080/photos' },
    { id: 'tidings', url: 'https://read.example.org/news' }
  ]);
  await page.evaluate(() => Object.defineProperty(navigator, 'clipboard', { value: {
    writeText: async text => { window.copied = text; }
  }, configurable: true }));
  await copy.click();
  assert.equal(await page.evaluate(() => window.copied), good);
  await page.evaluate(() => Object.defineProperty(navigator, 'clipboard', { value: undefined }));
  await copy.click();
  check(await list.evaluate(el => document.activeElement === el && el.selectionStart === 0 && el.selectionEnd === el.value.length),
    'Clipboard fallback selects the full menu');
  const ids = ['imvault', 'folkweave', 'tidings', 'overlook', 'songstead', 'witmoot'];
  const states = await page.evaluate(() => {
    const boxes = [...document.querySelectorAll('#app-fields input[type=checkbox]')];
    const addresses = [...document.querySelectorAll('#app-fields input[type=url]')];
    const result = document.querySelector('#menu-list');
    const copy = document.querySelector('#copy-menu');
    addresses.forEach(el => { el.value = ''; });
    const states = Array.from({ length: 1 << boxes.length }, (_, mask) => {
      boxes.forEach((el, i) => { el.checked = Boolean(mask & (1 << i)); });
      boxes[0].dispatchEvent(new Event('input', { bubbles: true }));
      return { value: result.value, disabled: copy.disabled };
    });
    addresses.forEach(el => { el.value = el.placeholder + '/' + 'a'.repeat(1400); });
    addresses[0].dispatchEvent(new Event('input', { bubbles: true }));
    if (result.value || !copy.disabled) throw Error('Oversize menu was accepted');
    return states;
  });
  assert.equal(states.length, 64);
  states.forEach(({value, disabled}, mask) => {
    const apps = ids.filter((id, i) => mask & (1 << i));
    assert.equal(disabled, apps.length < 2);
    if (disabled) assert.equal(value, '');
    else assert.deepEqual(JSON.parse(value), apps.map(id => ({id, url: 'https://' + id + '.example.org/'})));
  });
  assert.deepEqual(external, []);
  check(await page.evaluate(() => !JSON.stringify([localStorage, sessionStorage]).includes('example.org')), 'No stored addresses');
  await page.close();
}

try {
  for (const url of ['http://example.org', 'http://127.0.0.1.example.org', 'https://127.0.0.1', 'file:///tmp/demo', 'http://user:password@127.0.0.1']) {
    const result = spawnSync(process.execPath, [fileURLToPath(new URL('./capture-imvault.mjs', import.meta.url)), url], { timeout: 5000 });
    check(result.status === 1, `Screenshot capture refuses unsafe destination: ${url}`);
  }
  let base = process.env.SITE_URL;
  if (!base) {
    server = spawn('python3', ['-u', '-c', `
from http.server import ThreadingHTTPServer, SimpleHTTPRequestHandler
from functools import partial
import sys
server = ThreadingHTTPServer(('127.0.0.1', 0), partial(SimpleHTTPRequestHandler, directory=sys.argv[1]))
print(server.server_address[1], flush=True)
server.serve_forever()
`, root], { stdio: ['ignore', 'pipe', 'pipe'] });
    let output = '';
    const port = await new Promise((resolvePort, reject) => {
      const timer = setTimeout(() => reject(new Error('Preview server did not start')), 10000);
      server.once('error', error => { clearTimeout(timer); reject(error); });
      server.once('exit', code => { clearTimeout(timer); reject(new Error(`Preview server exited: ${code}`)); });
      server.stdout.on('data', chunk => {
        output += chunk;
        if (/^\d+\n/.test(output)) { clearTimeout(timer); resolvePort(Number(output.trim())); }
      });
      server.stderr.on('data', () => {});
    });
    base = `http://127.0.0.1:${port}`;
  }
  browser = await chromium.launch({ executablePath: process.env.CHROMIUM || undefined });
  const assetPage = await browser.newPage();
  await assetPage.goto(base);
  for (const [asset, budget] of [['comfy-robot.webp', 45000], ['comfy-robot.png', 100000]]) {
    const result = await assetPage.evaluate(async asset => {
      const response = await fetch(`/assets/${asset}`);
      const blob = await response.blob();
      const image = await createImageBitmap(blob);
      const canvas = document.createElement('canvas');
      canvas.width = image.width;
      canvas.height = image.height;
      const ctx = canvas.getContext('2d');
      ctx.drawImage(image, 0, 0);
      return { ok: response.ok, bytes: blob.size, width: image.width, height: image.height,
        corner: ctx.getImageData(0, 0, 1, 1).data[3], center: ctx.getImageData(340, 340, 1, 1).data[3] };
    }, asset);
    check(result.ok && result.bytes <= budget, `${asset}: download budget`);
    check(result.width === 680 && result.height === 680, `${asset}: decodes at intended resolution`);
    check(result.corner === 0 && result.center >= 250, `${asset}: transparent margin and visible artwork`);
  }
  for (const [app, filename] of Object.entries(mascots)) {
    const result = await assetPage.evaluate(async filename => {
      const response = await fetch(`/assets/${filename}.webp`);
      const blob = await response.blob();
      const image = await createImageBitmap(blob);
      const canvas = document.createElement('canvas');
      canvas.width = image.width;
      canvas.height = image.height;
      const ctx = canvas.getContext('2d');
      ctx.drawImage(image, 0, 0);
      return { ok: response.ok, bytes: blob.size, width: image.width, height: image.height,
        corner: ctx.getImageData(0, 0, 1, 1).data[3],
        center: ctx.getImageData(image.width / 2, image.height / 2, 1, 1).data[3] };
    }, filename);
    check(result.ok && result.bytes <= 25000, `${app}: mascot download budget`);
    check(result.width === 256 && result.height === (app === 'tidings' ? 270 : 256), `${app}: mascot intrinsic dimensions`);
    check(result.corner === 0 && result.center > 0, `${app}: transparent margin and visible mascot`);
  }
  await assetPage.close();
  await checkMenu(browser, base);
  if (screenshotDir) await mkdir(screenshotDir, { recursive: true });
  for (const colorScheme of ['light', 'dark']) {
    for (const width of [320, 390, 768, 1440]) {
      const context = await browser.newContext({ colorScheme, viewport: { width, height: 960 }, reducedMotion: 'reduce' });
      const page = await context.newPage();
      const problems = [];
      page.on('pageerror', error => problems.push(error.message));
      page.on('requestfailed', request => problems.push(request.url()));
      page.on('response', response => { if (response.status() >= 400 && !response.url().endsWith('/404.html')) problems.push(`${response.status()} ${response.url()}`); });
      for (const route of routes) {
        const response = await page.goto(new URL(route, base).href);
        check(response.ok() || (route === '/404.html' && response.status() === 404), `${route} should load`);
        await page.evaluate(async () => {
          await Promise.all([...document.images].map(image => { image.loading = 'eager'; return image.decode(); }));
        });
        check(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), `${route}: overflow at ${width}px`);
        check(await page.locator('h1').count() === 1, `${route}: one main heading`);
        if (route === '/') {
          const appCount = Object.keys(mascots).length;
          check(await page.locator('#software .project-mascot').count() === appCount, 'Every app card has its mascot');
          const colors = await page.locator('#software .project-preview').evaluateAll(items => items.map(item => getComputedStyle(item).backgroundColor));
          check(colors.length === appCount && new Set(colors).size === 1, `Preview frames share a color in ${colorScheme} at ${width}px`);
          const demos = page.locator('#software .project-links').getByRole('link', { name: 'Try the local demo', exact: true });
          check(await demos.count() === 5, 'The five local demo links are visible on their cards');
          for (const [app, filename] of Object.entries(mascots)) {
            const image = page.locator(`.project[aria-labelledby="${app}-title"] .project-mascot[data-mascot="${app}"]`);
            check(await image.count() === 1 && await image.isVisible(), `${app}: visible mascot in its home card`);
            check(await image.getAttribute('src') === `/assets/${filename}.webp`, `${app}: correct home mascot artwork`);
            const box = await image.boundingBox();
            check(box.width === 100 && box.height === 106, `${app}: consistent home mascot size at ${width}px`);
          }
        }
        const app = route.split('/')[1];
        if (route === `/${app}/` && app in mascots) {
          const hero = page.locator('.product-hero.with-mascot');
          const image = hero.locator(`:scope > .product-mascot[data-mascot="${app}"]`);
          check(await image.count() === 1 && await image.isVisible(), `${app}: visible product mascot`);
          check(await image.getAttribute('src') === `/assets/${mascots[app]}.webp`, `${app}: correct product mascot artwork`);
          const box = await image.boundingBox();
          const copy = await hero.locator(':scope > div').boundingBox();
          check(box.width === (width <= 760 ? 140 : 220), `${app}: consistent product mascot size at ${width}px`);
          check(width <= 760 ? box.y + box.height <= copy.y : box.x >= copy.x + copy.width,
            `${app}: mascot above copy on mobile and beside copy on desktop`);
        }
        if (route === `/${app}/` && app in mascots) {
          const height = await page.evaluate(() => document.documentElement.scrollHeight);
          check(height < (width >= 1100 ? 4300 : 6000), `${route}: product page length at ${width}px (${height}px)`);
        }
        if (route === '/overlook/') {
          const preview = page.locator('figure.screenshot img[data-screenshot="overlook"]');
          const ratio = await preview.evaluate(image => image.width / image.height);
          check(await preview.isVisible() && Math.abs(ratio - 1280 / 1000) < 0.02, `Overlook screenshot preserves its aspect ratio at ${width}px`);
        }
        if (route === '/' && width === 1440) {
          const cards = await page.locator('#software .project').evaluateAll(cards => cards.map(card => {
            const box = card.getBoundingClientRect();
            return { top: box.top, width: box.width };
          }));
          check(cards.length === 6 && cards.every(card => Math.abs(card.width - cards[0].width) < 1)
            && cards.every((card, i) => Math.abs(card.top - cards[i - i % 2].top) < 1)
            && cards[2].top > cards[0].top + 1 && cards[4].top > cards[2].top + 1, 'Six equal app cards fill three rows of two on desktop');
        }
        if (route === '/' || route === '/songstead/') {
          const screenshot = await page.locator((route === '/' ? '#software ' : '') + 'img[src="/assets/songstead-recent.webp"]').evaluate(image => {
            const box = image.getBoundingClientRect();
            return { width: box.width, height: box.height, naturalWidth: image.naturalWidth, naturalHeight: image.naturalHeight };
          });
          check(screenshot.width > 0 && screenshot.naturalWidth === 1280 && screenshot.naturalHeight === 1141, `${route}: real Songstead screenshot at ${width}px`);
          if (route === '/songstead/') {
            check(Math.abs(screenshot.width / screenshot.height - 1280 / 1141) < 0.01, `Songstead screenshot preserves its full aspect ratio at ${width}px`);
            check(await page.getByRole('link', { name: 'View the full Songstead screenshot' }).getAttribute('href') === '/assets/songstead-recent.webp', 'Full screenshot link');
          }
        }
        const accessibility = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21aa', 'best-practice']).analyze();
        assert.deepEqual(accessibility.violations.map(v => ({ id: v.id, nodes: v.nodes.map(n => n.target) })), [], `${route}: ${colorScheme} accessibility at ${width}px`);
        checks++;
        if (screenshotDir && [390, 1440].includes(width)) {
          const name = route === '/' ? 'home' : route.replaceAll('/', '').replace('.html', '');
          await page.screenshot({ path: resolve(screenshotDir, `${name}-${colorScheme}-${width}.png`), fullPage: true });
        }
      }
      check(problems.length === 0, `Browser errors: ${problems.join(', ')}`);
      await context.close();
    }
  }
  await checkThemes(browser, base, check);
  const context = await browser.newContext({ javaScriptEnabled: false, colorScheme: 'dark', viewport: { width: 390, height: 844 } });
  const page = await context.newPage();
  await page.goto(base);
  check(!await page.getByLabel('Color theme').isVisible(), 'No inactive theme control without JavaScript');
  check(await page.locator('html').evaluate(el => getComputedStyle(el).colorScheme) === 'dark', 'System dark mode works without JavaScript');
  await page.emulateMedia({ colorScheme: 'light' });
  check(await page.locator('html').evaluate(el => getComputedStyle(el).colorScheme) === 'light', 'System changes work without JavaScript');
  await page.keyboard.press('Tab');
  check(await page.locator('.skip-link').evaluate(el => el === document.activeElement), 'Skip link is first keyboard stop');
  await page.keyboard.press('Enter');
  check(await page.locator('main').evaluate(el => el === document.activeElement), 'Skip link focuses main content');
  check(await page.locator('.builder').isHidden(), 'No inactive menu controls without JavaScript');
  await page.locator('#family').focus();
  for (const app of ['imvault', 'tidings', 'songstead']) {
    const demo = page.locator('.path:visible .button');
    check(await demo.getAttribute('href') === '/' + app + '/docs/#demo', app + ' guide works with the keyboard');
    await page.keyboard.press('ArrowRight');
  }
  const question = page.getByText('Can I sign up for an account here?', { exact: true });
  await question.focus();
  await page.keyboard.press('Enter');
  check(await page.locator('details').first().getAttribute('open') !== null, 'FAQ opens with keyboard and JavaScript disabled');
  await page.keyboard.press('Enter');
  check(await page.locator('details').first().getAttribute('open') === null, 'FAQ closes with keyboard');
  await page.getByRole('link', { name: 'Meet Imvault' }).click();
  check(new URL(page.url()).pathname === '/imvault/', 'Imvault navigation works without JavaScript');
  await page.getByRole('link', { name: 'ShareX', exact: true }).click();
  check(new URL(page.url()).pathname === '/imvault/docs/' && new URL(page.url()).hash === '#sharex', 'Imvault links directly to ShareX setup without JavaScript');
  check(await page.getByRole('heading', { name: 'Upload screenshots from ShareX.', exact: true }).isVisible(), 'ShareX setup is readable');
  await page.goBack();
  await page.getByRole('link', { name: 'Meet Witmoot' }).click();
  check(new URL(page.url()).pathname === '/witmoot/', 'Cross-project navigation works without JavaScript');
  await page.getByRole('link', { name: 'Comfyware home' }).click();
  check(new URL(page.url()).pathname === '/', 'Home navigation works without JavaScript');
  await page.getByRole('link', { name: 'Meet Songstead' }).click();
  check(new URL(page.url()).pathname === '/songstead/', 'Songstead navigation works without JavaScript');
  check(await page.getByRole('link',{name:`Songstead ${releases.songstead}`,exact:true}).isVisible(), 'Songstead release version is visible');
  for (const [app,name] of [['imvault','Imvault'],['witmoot','Witmoot'],['songstead','Songstead'],['folkweave','Folkweave'],['tidings','Tidings']]) {
    const version = releases[app];
    for (const route of ['/',`/${app}/`]) {
      await page.goto(base+route);
      const release=page.getByRole('link',{name:`${name} ${version}`,exact:true});
      check(await release.isVisible(),`${name} version is visible on ${route} without JavaScript`);
      check(await release.getAttribute('href')===`https://github.com/airencracken/${app}/releases/tag/v${version}`,`${name} version links to matching release notes`);
    }
  }
  for (const app of ['imvault', 'witmoot', 'songstead', 'folkweave', 'tidings']) {
    for (const route of ['/', `/${app}/`, `/${app}/docs/`]) {
      await page.goto(base+route);
      const docker = page.locator(`[data-container="${app}"]`);
      check(await docker.count() === 1 && await docker.isVisible(), `${app}: Docker installation is visible on ${route} without JavaScript`);
      check(await docker.getAttribute('href') === `https://github.com/airencracken/${app}/blob/master/docs/containers.md`, `${app}: Docker installation links to the matching maintained guide`);
    }
    const packages = page.getByRole('link', { name: 'Published container images', exact: true });
    check(await packages.isVisible(), `${app}: published container images are discoverable`);
    check(await packages.getAttribute('href') === `https://github.com/airencracken/${app}/pkgs/container/${app}`, `${app}: image catalog links to the matching package`);
  }
  await page.goto(base + '/');
  for (const [app, name] of [['folkweave', 'Folkweave'], ['tidings', 'Tidings']]) {
    await page.goto(base + '/');
    await page.getByRole('link', { name: `Meet ${name}`, exact: true }).click();
    check(new URL(page.url()).pathname === `/${app}/`, `${name}: discoverable without JavaScript`);
    check(await page.locator(`[data-release="${app}"]`).isVisible(), `${name}: visible initial release`);
    await page.getByRole('link', { name: `Get started with ${name}`, exact: true }).click();
    check(new URL(page.url()).pathname === `/${app}/docs/`, `${name}: installation documentation`);
    await page.getByRole('link', { name: 'Sponsor', exact: true }).click();
    check(new URL(page.url()).pathname === '/' && new URL(page.url()).hash === '#sponsor', `${name}: sponsorship navigation`);
    check(await page.getByRole('link', { name: 'Sponsor on Ko-fi', exact: true }).getAttribute('href') === 'https://ko-fi.com/airencracken', `${name}: existing sponsorship destination`);
  }
  await page.goto(base + '/');
  await page.getByRole('link', { name: 'Explore the library', exact: true }).click();
  await page.waitForURL('**/comfylib/');
  check(await page.getByRole('heading', { name: 'Comfylib.', exact: true }).isVisible(), 'Comfylib is discoverable from the homepage');
  check(await page.locator('[data-module="comfylib"]').innerText() === `go get github.com/airencracken/comfylib@v${releases.comfylib}`, 'Comfylib command pins the current library release');
  check(await page.getByRole('link', { name: `Comfylib ${releases.comfylib}`, exact: true }).getAttribute('href') === `https://github.com/airencracken/comfylib/releases/tag/v${releases.comfylib}`, 'Comfylib version links to the published release');
  await page.goto(base + '/');
  for (const [name, app, section, link, heading] of [
    ['Overlook', 'overlook', '#software .project', 'Meet Overlook', 'Build your own start page.'],
    ['ComfySSO', 'comfysso', '.workshop-links', 'ComfySSO', 'ComfySSO'],
  ]) {
    await page.locator(section).getByRole('link', { name: link, exact: true }).click();
    await page.waitForURL('**/' + app + '/');
    check(await page.getByRole('link', { name, exact: true }).getAttribute('aria-current') === 'page',
      name + ' is marked as the current page');
    check(await page.getByRole('heading', { name: heading, exact: true }).isVisible(), name + ' is discoverable from home');
    check(await page.getByRole('link', { name: 'Download for Linux' }).getAttribute('href') ===
      'https://github.com/airencracken/' + app + '/releases/latest', name + ' links to its downloads');
    await page.getByRole('link', { name: 'All our software', exact: true }).click();
    check(new URL(page.url()).hash === (app === 'comfysso' ? '#workshop-heading' : '#software'), name + ' links back to its homepage section');
    await page.goto(base + '/');
  }
  const ariseRelease=page.getByRole('link',{name:"Latest Arise release",exact:true});
  check(await ariseRelease.isVisible(),'Arise release is visible alongside its experimental status');
  check(await ariseRelease.getAttribute('href')==="https://github.com/airencracken/arise/releases/latest",'Arise release links to matching notes');
  await page.getByRole('link', { name: 'Try it locally', exact: true }).click();
  check(new URL(page.url()).pathname === '/overlook/docs/' && new URL(page.url()).hash === '#local-preview', 'Overlook local preview is linked from home');
  await page.getByRole('link', { name: 'Back to Overlook', exact: true }).click();
  check(new URL(page.url()).pathname === '/overlook/', 'Overlook documentation links back to the product page');
  check(await page.getByRole('link', { name: 'View the full screenshot', exact: true }).getAttribute('href') === '/assets/overlook-sunday-paper.webp', 'Overlook preview links to the complete screenshot');
  await page.getByRole('link', { name: 'Get started with Overlook', exact: true }).click();
  check(new URL(page.url()).pathname === '/overlook/docs/' && new URL(page.url()).hash === '#install', 'Overlook primary action opens installation instructions');
  for (const app of Object.keys(mascots)) {
    await page.goto(base+`/${app}/`);
    await page.getByRole('link', { name: 'Documentation', exact: true }).click();
    check(new URL(page.url()).pathname === `/${app}/docs/`, `${app}: documentation navigation without JavaScript`);
    await page.getByRole('link', { name: 'Back up', exact: true }).click();
    check(new URL(page.url()).hash === '#backups', `${app}: backup topic navigation without JavaScript`);
    check(await page.getByRole('heading', { name: 'Back up and recover.', exact: true }).isVisible(), `${app}: recovery guidance is readable`);
  }
  await page.goto(base+'/songstead/');
  const privacyQuestion = page.getByText('Who can see what I share?', { exact: true });
  await privacyQuestion.focus();
  await page.keyboard.press('Enter');
  check(await page.getByText('Everyone here means people signed in to your Songstead installation.', { exact: false }).isVisible(), 'Songstead audience explanation opens with the keyboard without JavaScript');
  await page.keyboard.press('Enter');
  check(!await page.getByText('Everyone here means people signed in to your Songstead installation.', { exact: false }).isVisible(), 'Songstead audience explanation closes with the keyboard');
  await page.getByRole('link', { name: 'Comfyware home' }).click();
  await page.getByRole('link', { name: 'Read the Comfyware principles' }).click();
  check(new URL(page.url()).origin === new URL(base).origin && new URL(page.url()).pathname === '/principles/', 'Principles open as a page on this site without JavaScript');
  check(await page.getByRole('heading', { name: 'Local sovereignty', exact: true }).count() === 1, 'The principles page contains the full principles');
  await page.getByRole('link', { name: 'Back to Comfyware' }).click();
  check(new URL(page.url()).pathname === '/' && new URL(page.url()).hash === '#about', 'Principles link back to the homepage approach section');
  await context.close();
  console.log(`Passed ${checks} browser checks, including both themes at four viewport widths, saved preferences, and navigation without JavaScript.`);
} finally {
  if (browser) await browser.close();
  if (server && server.exitCode === null) { const exited = once(server, 'exit'); server.kill(); await exited; }
}
