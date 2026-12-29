// Runs the page in a real browser against real git repos, videos and photos.
// Needs git, ffmpeg and Playwright with Chromium. Run with:
//   node --test aribase-asset-finder/test.mjs
import { describe, test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { createServer } from 'node:http';
import { deflateSync, crc32 } from 'node:zlib';
import { createHash } from 'node:crypto';
import { mkdtempSync, mkdirSync, appendFileSync, writeFileSync, readFileSync, readdirSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const { chromium } = createRequire(import.meta.url)('playwright');
const PAGE = join(dirname(fileURLToPath(import.meta.url)), 'index.html');
const SECRET = 'AKIA' + 'Q3EGR7ZLMNOP4567';

let browser, server, origin, work;

// ---------- test material ----------

const put = (path, body) => {
  mkdirSync(dirname(join(work, path)), { recursive: true });
  writeFileSync(join(work, path), body);
};

const git = (dir, ...args) => execFileSync('git', ['-C', join(work, dir), ...args], {
  encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], maxBuffer: 1 << 28,
  env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null' },
}).trim();

function png(width, height, text = '') {
  const chunk = (type, data) => {
    const body = Buffer.concat([Buffer.from(type), data]), out = Buffer.alloc(body.length + 8);
    out.writeUInt32BE(data.length, 0); body.copy(out, 4); out.writeUInt32BE(crc32(body), body.length + 4);
    return out;
  };
  const head = Buffer.alloc(13); head.writeUInt32BE(width, 0); head.writeUInt32BE(height, 4); head[8] = 1;
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', head),
    ...(text ? [chunk('tEXt', Buffer.from(text, 'latin1'))] : []),
    chunk('IDAT', deflateSync(Buffer.alloc((Math.ceil(width / 8) + 1) * height))), chunk('IEND', Buffer.alloc(0)),
  ]);
}

// A real JPEG with a real EXIF block that says when the photo was taken.
function jpeg(path, size, taken) {
  mkdirSync(dirname(join(work, path)), { recursive: true });
  ffmpeg('-f', 'lavfi', '-i', `color=gray:size=${size}`, '-frames:v', '1', join(work, path));
  const file = readFileSync(join(work, path)), date = Buffer.from(taken + '\0');
  const tiff = Buffer.alloc(8 + 18 + 18 + date.length);
  tiff.write('II*\0', 0, 'latin1'); tiff.writeUInt32LE(8, 4);
  tiff.writeUInt16LE(1, 8); tiff.writeUInt16LE(0x8769, 10); tiff.writeUInt16LE(4, 12); tiff.writeUInt32LE(1, 14); tiff.writeUInt32LE(26, 18);
  tiff.writeUInt16LE(1, 26); tiff.writeUInt16LE(0x9003, 28); tiff.writeUInt16LE(2, 30); tiff.writeUInt32LE(date.length, 32); tiff.writeUInt32LE(44, 36);
  date.copy(tiff, 44);
  const app1 = Buffer.concat([Buffer.from([0xff, 0xe1, 0, 0]), Buffer.from('Exif\0\0', 'latin1'), tiff]);
  app1.writeUInt16BE(app1.length - 2, 2);
  writeFileSync(join(work, path), Buffer.concat([file.subarray(0, 2), app1, file.subarray(2)]));
}

const ffmpeg = (...args) => execFileSync('ffmpeg', ['-v', 'error', '-y', ...args]);

function video(path, { seconds, size, shot, indexFirst }) {
  mkdirSync(dirname(join(work, path)), { recursive: true });
  ffmpeg('-f', 'lavfi', '-i', `color=gray:size=${size}:rate=1/60:duration=${seconds}`, '-c:v', 'libx264', '-preset', 'ultrafast',
    '-metadata', `creation_time=${shot}`, ...(indexFirst ? ['-movflags', '+faststart'] : []), join(work, path));
}

// Writes many commits fast. Each commit is { who, when, message }.
function commits(dir, list, { branch = 'main', repack = false } = {}) {
  mkdirSync(join(work, dir), { recursive: true });
  git(dir, 'init', '-q', '-b', branch);
  const bytes = s => Buffer.byteLength(s);
  const stream = list.map(({ who = 'Sam Lee <sam@studio.test>', when, message }, i) => {
    const at = Math.floor(Date.parse(when) / 1000), body = `export const step = ${i};\n`;
    return `commit refs/heads/${branch}\nauthor ${who} ${at} +0000\ncommitter ${who} ${at} +0000\ndata ${bytes(message)}\n${message}\n`
      + `M 100644 inline src/step.ts\ndata ${bytes(body)}\n${body}\n`;
  }).join('');
  execFileSync('git', ['-C', join(work, dir), 'fast-import', '--quiet'], { input: stream });
  git(dir, 'reset', '-q', '--hard');
  if (repack) git(dir, 'repack', '-adfq', '--depth=50', '--window=100');
}

const daily = (count, from, extra = () => ({})) => Array.from({ length: count }, (_, i) => ({
  when: new Date(Date.parse(from) + i * 864e5).toISOString(), message: `Change the booking calendar, step ${i}`, ...extra(i),
}));

const commitCount = dir => Number(git(dir, 'rev-list', '--count', '--branches', '--remotes', 'HEAD'));

// ---------- driving the page ----------

async function open(url = 'file://' + PAGE) {
  const page = await browser.newPage();
  page.setDefaultTimeout(5_000); // a missing part of the page should fail fast
  page.errors = [];
  page.on('pageerror', e => page.errors.push(e.message));
  await page.goto(url);
  return page;
}

async function scan(folder, page) {
  page ??= await open();
  await page.locator('#folder').setInputFiles(join(work, folder));
  await done(page);
  return page;
}

const done = page => page.locator('#status[data-state=done]').waitFor({ timeout: 60_000 });
const row = (page, name) => page.locator('#rows > li').filter({ has: page.getByRole('heading', { name, exact: true }) });
const says = async (page, name) => (await row(page, name).innerText()).replace(/\s+/g, ' ');
const answer = (page, name, choice) => row(page, name).getByRole('combobox').selectOption({ label: choice });
const form = page => page.locator('#answers').innerText();
const pick = async (page, group, question) => (await page.locator('#picks section').filter({ has: page.getByRole('heading', { name: group, exact: true }) })
  .locator('dl > div').filter({ hasText: question }).locator('dd').innerText()).replace(/\s+/g, ' ');
const OURS = 'We made it and own it', AGREED = 'Client’s, and they agreed in writing', NOT_ASKED = 'Client’s, not asked yet', NOT_OURS = 'Not ours to license';

describe('asset finder', { concurrency: 4 }, () => {

before(async () => {
  work = mkdtempSync(join(tmpdir(), 'asset-finder-'));
  browser = await chromium.launch();
  server = createServer((_, res) => res.setHeader('content-type', 'text/html').end(readFileSync(PAGE))).listen(0, '127.0.0.1');
  await new Promise(ok => server.once('listening', ok));
  origin = `http://127.0.0.1:${server.address().port}/`;
});

after(async () => {
  await browser?.close();
  server?.close();
  rmSync(work, { recursive: true, force: true });
});

// ---------- finding the work ----------

test('each folder inside the chosen folder is a project with its work counted', async () => {
  put('count/Cafe launch/brief.docx', 'x');
  put('count/Cafe launch/plan.pdf', 'x');
  put('count/Cafe launch/art/logo.ai', 'x');
  put('count/Cafe launch/art/menu.psd', 'x');
  put('count/Cafe launch/photos/a.png', png(3000, 2000));
  put('count/Cafe launch/photos/b.CR2', 'x');
  put('count/Results/spend.csv', 'day,spend\n1,20\n');
  const page = await scan('count');
  assert.match(await says(page, 'Cafe launch'), /2 images/);
  assert.match(await says(page, 'Cafe launch'), /2 design files/);
  assert.match(await says(page, 'Cafe launch'), /2 documents/);
  assert.match(await says(page, 'Results'), /1 spreadsheet/);
  assert.equal(await page.locator('#rows > li').count(), 2);
  assert.deepEqual(page.errors, []);
});

test('pictures inside a code project are part of the code, not photography', async () => {
  put('icons/Shop site/package.json', '{}');
  put('icons/Shop site/public/icon.png', png(64, 64));
  put('icons/Shop site/src/app.ts', 'const a = 1;\nconst b = 2;\n');
  const text = await says(await scan('icons'), 'Shop site');
  assert.match(text, /2 lines of code/);
  assert.doesNotMatch(text, /image/);
});

test('work kept inside a code project counts, the pictures and notes of its pages do not', async () => {
  commits('inside/Studio', daily(40, '2024-01-01'));
  put('inside/Studio/public/hero.png', png(1920, 1080));
  put('inside/Studio/README.md', '# Studio\n');
  jpeg('inside/Studio/public/team.jpg', '1200x800', '2024:03:02 09:30:00');
  put('inside/Studio/test/rows.csv', 'a,b\n1,2\n');
  put('inside/Studio/vitest.config.mts', 'export default {};\n');
  put('inside/Studio/server.key', '-----BEGIN ' + 'PRIVATE KEY-----\n');
  video('inside/Studio/ads/spot.mp4', { seconds: 1800, size: '1920x1080', shot: '2024-03-01T10:00:00Z' });
  put('inside/Studio/docs/screenshot.png', png(3000, 2000));
  jpeg('inside/Studio/ads/photo.jpg', '3000x2000', '2024:03:02 09:30:00');
  put('inside/Studio/ads/layers.psd', 'x');
  put('inside/Studio/proposal.pdf', 'x');
  const page = await scan('inside');
  assert.match(await says(page, 'Studio'), /30 minutes of video, 1 image, 1 design file, 1 document, 40 commits, 1 line of code/);
  assert.match(await says(page, 'Studio'), /1 file seems to hold passwords or keys: server\.key/);
  await answer(page, 'Studio', OURS);
  const text = await form(page);
  assert.match(text, /Video: 1 file, 30 minutes, March 2024/);
  assert.doesNotMatch(text, new RegExp(String(new Date().getFullYear())), 'the day a repo was copied is not the day its files were made');
});

test('downloaded and generated folders are not counted as your code', async () => {
  put('deps/Shop site/package.json', '{}');
  put('deps/Shop site/src/app.js', 'one\ntwo\nthree\n');
  put('deps/Shop site/node_modules/lib/index.js', 'x\n'.repeat(500));
  put('deps/Shop site/dist/app.js', 'x\n'.repeat(500));
  put('deps/Shop site/wp-includes/load.php', 'x\n'.repeat(500));
  put('deps/Film/dist/cut.png', png(3000, 2000));
  const page = await scan('deps');
  assert.match(await says(page, 'Shop site'), /3 lines of code/);
  assert.match(await says(page, 'Film'), /1 image/);
});

test('video length, size and shoot date come from the file, wherever its index sits', async () => {
  video('film/Shoots/wide.mp4', { seconds: 5400, size: '3840x2160', shot: '2021-05-14T10:00:00Z', indexFirst: true });
  video('film/Shoots/tall.mov', { seconds: 1800, size: '1080x1920', shot: '2023-02-03T10:00:00Z', indexFirst: false });
  put('film/Shoots/card.mxf', 'x');
  const page = await scan('film');
  assert.match(await says(page, 'Shoots'), /2\.0 hours of video/);
  await answer(page, 'Shoots', OURS);
  const text = await form(page);
  assert.match(text, /3 files, 2\.0 hours/);
  assert.match(text, /1\.5 hours in 4K/);
  assert.match(text, /1 file .*no readable length/);
  assert.match(text, /May 2021 to /);
});

test('photo size and date come from the photo, not from the day it was copied', async () => {
  jpeg('photo/Portraits/one.jpg', '6000x4000', '2019:06:15 09:30:00');
  jpeg('photo/Portraits/two.jpg', '6000x4000', '2020:08:02 09:30:00');
  const page = await scan('photo');
  await answer(page, 'Portraits', OURS);
  const text = await form(page);
  assert.match(text, /6000 × 4000/);
  assert.match(text, /June 2019 to August 2020/);
});

// ---------- reading code history ----------

test('commit history matches git across packed, delta-compressed and loose commits', async () => {
  // The same long text in every message is what makes git store commits as changes to one another.
  const long = Array.from({ length: 12 }, (_, i) => createHash('sha256').update(`line ${i}`).digest('hex')).join('\n');
  commits('history/Booking app', daily(3000, '2016-01-04', i => ({ who: i % 3 ? undefined : 'Ana Ruiz <ana@studio.test>', message: `Step ${i}\n\n${long}` })), { repack: true });
  const packed = git('history/Booking app', 'verify-pack', '-v', git('history/Booking app', 'rev-parse', '--git-dir') + '/objects/pack/'
    + readdirSync(join(work, 'history/Booking app/.git/objects/pack')).find(f => f.endsWith('.idx')));
  assert.match(packed, /^[0-9a-f]{40} commit +\d+ \d+ \d+ [1-9]\d* [0-9a-f]{40}$/m, 'the test repo should hold delta-compressed commits');
  const as = ['-c', 'user.name=Li Wei', '-c', 'user.email=li@studio.test'];
  git('history/Booking app', 'checkout', '-q', '-b', 'side', 'HEAD~4');
  git('history/Booking app', ...as, 'commit', '-q', '--allow-empty', '-m', 'Try a side idea');
  git('history/Booking app', 'checkout', '-q', 'main');
  git('history/Booking app', ...as, 'merge', '-q', '--no-ff', 'side', '-m', 'Merge pull request #12 from studio/side');
  const page = await scan('history');
  assert.equal(commitCount('history/Booking app'), 3002);
  const text = await says(page, 'Booking app');
  assert.match(text, /3,002 commits/);
  await answer(page, 'Booking app', OURS);
  assert.match(await form(page), /3,002 commits by 3 people, January 2016 to /);
  assert.match(await form(page), /1 commit mentions a pull request or issue/);
});

test('a long history is read once, not again for every commit', async () => {
  commits('long/App', daily(2000, '2016-01-04')); // fast-import stores the oldest commit first, git gc the newest
  const page = await open();
  await page.evaluate(() => {
    const read = Blob.prototype.arrayBuffer;
    window.read = 0;
    Blob.prototype.arrayBuffer = function () { window.read += this.size; return read.call(this); };
  });
  await scan('long', page);
  assert.match(await says(page, 'App'), /2,000 commits/);
  const packs = join(work, 'long/App/.git/objects/pack'), size = readdirSync(packs).reduce((n, f) => n + statSync(join(packs, f)).size, 0);
  const read = await page.evaluate(() => window.read);
  assert.ok(read < 2 * size, `read ${read} bytes to get through ${size}`);
});

test('a chosen folder that is itself a repo is one project', async () => {
  commits('single app', daily(40, '2022-01-01'));
  const page = await scan('single app');
  assert.equal(await page.locator('#rows > li').count(), 1);
  assert.match(await says(page, 'single app'), /40 commits/);
});

test('a branch moved after packing is counted from its new place', async () => {
  commits('moved/App', daily(60, '2022-01-01'));
  git('moved/App', 'pack-refs', '--all');
  git('moved/App', 'reset', '-q', '--hard', 'HEAD~20');
  assert.match(await says(await scan('moved'), 'App'), new RegExp(`${commitCount('moved/App')} commits`));
});

test('a shallow copy is called out because most of its history is missing', async () => {
  commits('origin app', daily(80, '2022-01-01'));
  mkdirSync(join(work, 'shallow'));
  execFileSync('git', ['clone', '-q', '--depth', '5', 'file://' + join(work, 'origin app'), join(work, 'shallow/App')]);
  const text = await says(await scan('shallow'), 'App');
  assert.match(text, /5 commits/);
  assert.match(text, /shallow copy/i);
});

test('a .git file that only points to another folder is not taken for a history', async () => {
  commits('linked/App', daily(40, '2022-01-01'));
  put('linked/App/theme/.git', 'gitdir: ../.git/modules/theme\n');
  put('linked/App/theme/style.css', 'a {}\n');
  put('linked/Second copy/.git', 'gitdir: /elsewhere/.git/worktrees/copy\n');
  put('linked/Second copy/index.html', '<h1>Hi</h1>\n');
  const page = await scan('linked');
  assert.doesNotMatch(await says(page, 'App'), /could not be read/);
  assert.match(await says(page, 'Second copy'), /no commit history/i);
});

test('commits marked as written with AI tools are counted, people who share a name with one are not', async () => {
  commits('ai/App', daily(40, '2025-01-01', i => i < 10
    ? { message: 'Add page\n\nCo-Authored-By: Claude <noreply@anthropic.com>' }
    : i === 10 ? { message: 'Fix page\n\nCo-Authored-By: Claude Martin <claude@studio.test>' } : {}));
  assert.match(await says(await scan('ai'), 'App'), /25% of commits are marked as written with AI tools/);
});

test('a repo that looks like someone else’s open-source project is called out', async () => {
  commits('oss/Framework', daily(60, '2020-01-01', i => ({ who: `Dev ${i % 30} <dev${i % 30}@oss.test>` })));
  put('oss/Framework/LICENSE', 'MIT License\n\nPermission is hereby granted, free of charge, to any person obtaining a copy');
  assert.match(await says(await scan('oss'), 'Framework'), /open-source project/);
});

test('a copied open-source project is called out when its history is gone', async () => {
  const mit = 'MIT License\n\nCopyright (c) 2024 Toolbox Contributors\n\nPermission is hereby granted, free of charge, to any person obtaining a copy';
  commits('copied/Studio', daily(40, '2025-01-01'));
  put('copied/Studio/LICENSE', mit);
  put('copied/Theme/package.json', '{}');
  put('copied/Theme/license.txt', mit);
  put('copied/Theme/index.js', 'x\n');
  put('copied/Shop/composer.json', '{}');
  put('copied/Shop/index.php', 'x\n');
  put('copied/Shop/COPYING', 'GNU GENERAL PUBLIC LICENSE\nVersion 3, 29 June 2007\n\nCopyright (C) 2007 Free Software Foundation, Inc.');
  put('copied/Own/package.json', '{}');
  put('copied/Own/index.js', 'x\n');
  const page = await scan('copied');
  for (const name of ['Studio', 'Theme']) assert.match(await says(page, name), /open-source licence \(MIT, “Copyright \(c\) 2024 Toolbox Contributors”\)\. If someone else started it, you can only license the parts your team wrote/);
  assert.match(await says(page, 'Shop'), /open-source licence \(GPL\)/, 'the foundation wrote the licence, not the project');
  assert.doesNotMatch(await says(page, 'Own'), /open-source/);
});

test('a short history is called out as weak', async () => {
  commits('young/App', daily(12, '2026-01-01'));
  assert.match(await says(await scan('young'), 'App'), /short history: 12 commits/i);
});

test('code without its history is called out', async () => {
  put('snapshot/Landing/index.html', '<h1>Hi</h1>\n');
  assert.match(await says(await scan('snapshot'), 'Landing'), /no commit history/i);
});

// ---------- things that would get a submission refused ----------

test('stock files and AI-made files are left out of what you offer', async () => {
  put('mixed/Campaign/shoot.png', png(3000, 2000));
  put('mixed/Campaign/shutterstock_123456.png', png(3000, 2000));
  put('mixed/Campaign/Stock photos/team.png', png(3000, 2000));
  put('mixed/Campaign/midjourney_cat.png', png(1024, 1024));
  put('mixed/Campaign/poster.png', png(1024, 1024, 'parameters\0a poster\nSteps: 20, Sampler: Euler a'));
  const page = await scan('mixed');
  const text = await says(page, 'Campaign');
  assert.match(text, /1 image\b/);
  assert.match(text, /2 stock files left out/);
  assert.match(text, /2 AI-made files left out/);
  await answer(page, 'Campaign', OURS);
  assert.match(await form(page), /Left out: 2 stock files, 2 AI-made files/);
});

test('AI-made videos and sound are found by the marks inside them, whatever they are called', async () => {
  const shot = '2025-05-14T10:00:00Z', path = f => join(work, 'marked/Ads', f);
  video('marked/Ads/one.mp4', { seconds: 600, size: '640x360', shot });
  const file = readFileSync(path('one.mp4')), after = file.readUInt32BE(0);
  const body = Buffer.concat([Buffer.from('d8fec3d61b0e483c92975828877ec481', 'hex'), Buffer.from('digitalSourceType\x78Fhttp://cv.iptc.org/newscodes/digitalsourcetype/trainedAlgorithmicMedia', 'latin1')]);
  const box = Buffer.alloc(8); box.writeUInt32BE(8 + body.length, 0); box.write('uuid', 4);
  writeFileSync(path('one.mp4'), Buffer.concat([file.subarray(0, after), box, body, file.subarray(after)])); // where content credentials sit
  const label = 'comment={"AIGC":{"Label":"1","ContentProducer":"001191","ProduceID":"a1"}}';
  video('marked/Ads/two.mov', { seconds: 600, size: '640x360', shot });
  ffmpeg('-i', path('two.mov'), '-c', 'copy', '-metadata', label, path('two.mp4'));
  rmSync(path('two.mov'));
  ffmpeg('-f', 'lavfi', '-i', 'sine=duration=1', '-metadata', label, path('three.mp3'));
  video('marked/Ads/filmed.mov', { seconds: 600, size: '640x360', shot });
  ffmpeg('-i', path('filmed.mov'), '-c', 'copy', '-metadata', 'comment=Day two, second camera', path('filmed.mp4'));
  rmSync(path('filmed.mov'));
  put('marked/Ads/four.png', png(1024, 1024, 'c2pa' + 'preview '.repeat(40_000) + '/trainedAlgorithmicMedia'));
  const text = await says(await scan('marked'), 'Ads');
  assert.match(text, /4 AI-made files left out: four\.png, one\.mp4, three\.mp3 and 1 more/);
  assert.match(text, /10 minutes of video/);
});

test('ordinary words that look like AI tool names do not count as AI-made', async () => {
  put('words/Fashion/runway show.png', png(3000, 2000));
  put('words/Fashion/sora wedding.png', png(3000, 2000));
  assert.match(await says(await scan('words'), 'Fashion'), /2 images/);
});

test('a password or key in the code is named by file and never shown', async () => {
  put('keys/App/package.json', '{}');
  put('keys/App/src/upload.ts', `const key = "${SECRET}";\n`);
  put('keys/App/.env', 'DB_PASSWORD=hunter2\n');
  put('keys/App/.env.example', 'DB_PASSWORD=\n');
  const page = await scan('keys');
  const text = await says(page, 'App');
  assert.match(text, /2 files .*passwords or keys/);
  assert.match(text, /src\/upload\.ts/);
  await answer(page, 'App', OURS);
  const all = await page.content();
  assert.ok(!all.includes(SECRET) && !all.includes('hunter2'));
});

test('a picture stored as text in the code is not taken for a key', async () => {
  const picture = `/9j/4AAQSkZJRgABAQ/EAA${'AAECAwQF'.repeat(9)}`, token = 'EAA' + 'GmZBx9Qk'.repeat(9);
  put('avatar/App/package.json', '{}');
  put('avatar/App/src/avatar.ts', `export const avatar = '${picture}';\n`);
  put('avatar/App/src/ads.ts', `export const token = '${token}';\n`);
  assert.match(await says(await scan('avatar'), 'App'), /1 file seems to hold passwords or keys: src\/ads\.ts\./);
});

test('a list of people’s contact details is called out and left out', async () => {
  put('people/Leads/export.csv', 'name,email\n' + Array.from({ length: 30 }, (_, i) => `P${i},p${i}@mail.test`).join('\n'));
  put('people/Leads/spend.csv', 'day,spend\n1,20\n');
  const text = await says(await scan('people'), 'Leads');
  assert.match(text, /1 contact list left out/);
  assert.match(text, /1 spreadsheet\b/);
});

test('contact lists inside Excel files and phone lists are found too', async () => {
  put('excel/src/xl/sharedStrings.xml', '<sst>' + Array.from({ length: 30 }, (_, i) => `<si><t>p${i}@mail.test</t></si>`).join('') + '</sst>');
  mkdirSync(join(work, 'excel/pick/Leads'), { recursive: true });
  execFileSync('python3', ['-m', 'zipfile', '-c', join(work, 'excel/pick/Leads/may.xlsx'), join(work, 'excel/src/xl')]);
  put('excel/src/xl/sharedStrings.xml', '<sst><si><t>Clicks</t></si></sst>');
  execFileSync('python3', ['-m', 'zipfile', '-c', join(work, 'excel/pick/Leads/clicks.xlsx'), join(work, 'excel/src/xl')]);
  put('excel/pick/Leads/calls.csv', 'name,phone\n' + Array.from({ length: 30 }, (_, i) => `P${i},+44 20 7946 0${100 + i}`).join('\n'));
  const text = await says(await scan('excel/pick'), 'Leads');
  assert.match(text, /2 contact lists left out: calls\.csv, may\.xlsx/);
  assert.match(text, /1 spreadsheet\b/);
});

// ---------- who can license it ----------

test('nothing is offered until you say who can license it', async () => {
  put('rights/Ours/a.png', png(3000, 2000));
  put('rights/Agreed/b.png', png(3000, 2000));
  put('rights/Waiting/c.png', png(3000, 2000));
  put('rights/Theirs/d.png', png(3000, 2000));
  const page = await scan('rights');
  assert.match(await form(page), /nothing to submit yet/i);
  assert.equal(await page.locator('#picks section').count(), 0);
  assert.ok(await page.locator('#hold').isHidden(), 'there is nothing to paste yet');
  await answer(page, 'Ours', OURS);
  assert.match(await form(page), /1 image\b/);
  await answer(page, 'Agreed', AGREED);
  await answer(page, 'Waiting', NOT_ASKED);
  await answer(page, 'Theirs', NOT_OURS);
  assert.match(await form(page), /2 images/);
});

// ---------- the answers for the form ----------

test('the answers use the amounts and questions of the form, and answer only what the files can prove', async () => {
  const shot = '2021-05-14T10:00:00Z';
  commits('form/App', daily(40, '2022-01-01', i => i ? {} : { message: 'Add the calendar (#12)' }));
  put('form/App/src/big.js', 'x\n'.repeat(20_000));
  video('form/Shoot/wide.mp4', { seconds: 1200, size: '1920x1080', shot });
  video('form/Shoot/small.mp4', { seconds: 1200, size: '640x360', shot });
  put('form/Shoot/wide.srt', '1\n00:00:01,000 --> 00:00:02,000\nHello\n');
  jpeg('form/Shoot/still.jpg', '6000x4000', '2021:05:14 09:30:00');
  put('form/Shoot/web.png', png(640, 480));
  put('form/Shoot/camera.cr2', 'x');
  put('form/Shoot/captioned.png', png(640, 480, 'XML:com.adobe.xmp\0<x:xmpmeta><dc:subject><rdf:Bag><rdf:li>cafe</rdf:li></rdf:Bag></dc:subject></x:xmpmeta>'));
  put('form/Results/spend.csv', 'day,spend\n' + '1,20\n'.repeat(120));
  put('form source/xl/worksheets/sheet1.xml', '<worksheet><sheetData>' + '<row r="1"><c><v>1</v></c></row>'.repeat(31) + '</sheetData></worksheet>');
  execFileSync('python3', ['-m', 'zipfile', '-c', join(work, 'form/Results/clicks.xlsx'), join(work, 'form source/xl')]);
  put('form/Results/plan.docx', 'x');
  const page = await scan('form');
  for (const name of ['App', 'Shoot', 'Results']) await answer(page, name, OURS);
  const expected = {
    'Code Repositories': { 'Lines of code': /^20,000 to 50,000 20,001 lines$/, 'Repositories': /^1$/, 'Commit history intact?': /^Yes 40 commits$/, 'Issues, reviews': /^Only you know 1 commit mentions/, 'real users': /^Only you know$/ },
    'Documents & Knowledge': { 'How many': /^Under 250 1 document$/, 'your team': /^Only you know$/, 'metadata': /^Yes dates and file types$/, 'not scans': /^Yes$/ },
    'Images': { 'How many': /^Under 2,500 4 images$/, 'metadata': /^Partly 3 images hold/, 'high-resolution': /^Partly 2 of 4/, 'Releases': /^Only you know$/ },
    'Video': { 'Hours': /^Under 25 40 minutes$/, 'high resolution': /^Partly 20 minutes in HD/, 'Captions': /^Partly 1 caption file$/, 'Releases': /^Only you know$/ },
    'Structured & Financial': { 'Rows': /^Under 1 million about 150 rows$/, 'gaps': /^Only you know$/ },
  };
  for (const [group, questions] of Object.entries(expected)) for (const [question, says] of Object.entries(questions)) assert.match(await pick(page, group, question), says, `${group}: ${question}`);
  assert.equal(await page.locator('#picks section').count(), 5);
});

test('phone photos are measured, and a photo that cannot be measured is not judged', async () => {
  mkdirSync(join(work, 'phone/Shoot'), { recursive: true }); // AVIF and the iPhone's HEIC share one container
  ffmpeg('-f', 'lavfi', '-i', 'color=gray:size=4032x3024', '-frames:v', '1', '-c:v', 'libaom-av1', '-cpu-used', '8', '-still-picture', '1', join(work, 'phone/Shoot/one.avif'));
  appendFileSync(join(work, 'phone/Shoot/one.avif'), Buffer.from('\0\0\0\x14ispe\0\0\0\0\0\0\0\xa0\0\0\0\x78', 'latin1')); // phones list a thumbnail as well
  const page = await scan('phone'), sharp = () => pick(page, 'Images', 'high-resolution');
  await answer(page, 'Shoot', OURS);
  assert.match(await form(page), /4032 × 3024/);
  assert.match(await sharp(), /^Yes/);
  put('phone/Shoot/two.bmp', 'x');
  await scan('phone', page);
  assert.match(await sharp(), /^Only you know .*1 could not be measured/);
});

test('footage that cannot be measured is not judged either', async () => {
  put('camera/Shoot/card.mxf', 'x');
  const page = await scan('camera');
  await answer(page, 'Shoot', OURS);
  assert.match(await pick(page, 'Video', 'Hours'), /^Only you know 1 file/);
  assert.match(await pick(page, 'Video', 'high resolution'), /^Only you know$/);
});

test('a very long spreadsheet is estimated from its first part', async () => {
  put('rows/Results/clicks.csv', 'day,spend\n' + '1,20\n'.repeat(2_500_000));
  const page = await scan('rows');
  await answer(page, 'Results', OURS);
  assert.match(await pick(page, 'Structured & Financial', 'Rows'), /^1 million to 10 million about 2,500,000 rows$/);
});

test('documents and results kept with the creative work are pointed out', async () => {
  put('together/Cafe/photo.png', png(3000, 2000));
  put('together/Cafe/brief.docx', 'x');
  put('together/Photos only/photo.png', png(3000, 2000));
  put('together/Papers only/plan.docx', 'x');
  const page = await scan('together');
  for (const name of ['Cafe', 'Photos only', 'Papers only']) await answer(page, name, OURS);
  assert.match(await form(page), /Context: in 1 project, documents or spreadsheets sit with/);
  assert.match(await form(page), /Documents: 2 Word files, /);
});

test('commit history is only called intact when all of it is there', async () => {
  commits('intact/Full', daily(40, '2022-01-01'));
  put('intact/Latest only/index.html', '<h1>Hi</h1>\n');
  execFileSync('git', ['clone', '-q', '--depth', '5', 'file://' + join(work, 'intact/Full'), join(work, 'intact/Cut short')]);
  const page = await scan('intact'), intact = () => pick(page, 'Code Repositories', 'Commit history intact?');
  await answer(page, 'Full', OURS);
  assert.match(await intact(), /^Yes 40 commits$/);
  await answer(page, 'Cut short', OURS);
  assert.match(await intact(), /^Partly 45 commits, missing or cut short in 1 project$/);
  assert.match(await pick(page, 'Code Repositories', 'Repositories'), /^2 to 5 2$/);
  await answer(page, 'Latest only', OURS);
  await answer(page, 'Cut short', NOT_OURS);
  assert.match(await intact(), /^Partly 40 commits, missing or cut short in 1 project$/);
  await answer(page, 'Full', NOT_OURS);
  assert.match(await intact(), /^No$/);
});

test('the description fits the form’s 1,500 characters even when everything is offered', async () => {
  commits('all/Work/app', daily(60, '2016-01-04', i => i < 9 ? { message: `Add page (#${i})\n\nCo-Authored-By: Claude <noreply@anthropic.com>` } : {}));
  for (const type of ['ts', 'php', 'css', 'html', 'py', 'sql', 'vue']) put(`all/Work/app/src/page.${type}`, 'line\n'.repeat(900));
  put('all/Work/app/.env', 'API_KEY=value\n');
  for (const f of ['a.docx', 'b.pdf', 'c.pptx', 'd.txt', 'logo.psd', 'cut.prproj', 'song.mp3', 'raw.cr2', 'midjourney_1.png', 'shutterstock_1.png']) put(`all/Work/files/${f}`, 'x');
  put('all/Work/files/photo.png', png(6000, 4000));
  put('all/Work/files/spend.csv', 'day,spend\n1,20\n');
  put('all/Work/files/leads.csv', 'name,email\n' + Array.from({ length: 30 }, (_, i) => `P${i},p${i}@mail.test`).join('\n'));
  video('all/Work/files/film.mp4', { seconds: 5400, size: '3840x2160', shot: '2021-05-14T10:00:00Z' });
  const page = await scan('all');
  await answer(page, 'Work', AGREED);
  const text = await form(page);
  for (const part of ['Rights:', 'Code:', 'Documents:', 'Images:', 'Audio:', 'Video:', 'Spreadsheets:', 'Context:', 'Left out:']) assert.ok(text.includes(part), part);
  assert.ok(text.length < 1300, `${text.length} characters leaves too little room for bigger numbers and your own words`);
  assert.match(await pick(page, 'Documents & Knowledge', 'not scans'), /^Only you know check 1 PDF$/);
  assert.match(await page.locator('#room').innerText(), new RegExp(`${text.length.toLocaleString('en')} characters.*1,500`));
});

test('your scan and answers survive a page refresh', async () => {
  put('keep/Ours/a.png', png(3000, 2000));
  const page = await scan('keep');
  await answer(page, 'Ours', OURS);
  await page.reload();
  await done(page);
  assert.equal(await row(page, 'Ours').getByRole('combobox').inputValue(), 'own');
  assert.match(await form(page), /1 image\b/);
});

test('a second scan replaces the first one and its answers', async () => {
  put('first/Same name/a.png', png(3000, 2000));
  put('second/Same name/b.pdf', 'x');
  const page = await scan('first');
  await answer(page, 'Same name', OURS);
  await scan('second', page);
  assert.match(await says(page, 'Same name'), /1 document\b/);
  assert.match(await form(page), /nothing to submit yet/i);
});

test('scanning the same folder again keeps your answers', async () => {
  put('again/Ours/a.png', png(3000, 2000));
  const page = await scan('again');
  await answer(page, 'Ours', OURS);
  put('again/Ours/b.png', png(3000, 2000));
  await scan('again', page);
  assert.match(await form(page), /2 images/);
});

// ---------- safety ----------

test('file and folder names are shown as text, never run', async () => {
  const name = '<img src=x onerror="window.ran=1">';
  put(`names/${name}/a.png`, png(3000, 2000));
  put(`names/${name}/package.json`, '{}');
  put(`names/${name}/<b>api<b>/.env`, 'API_KEY=value\n');
  const page = await scan('names');
  assert.equal(await page.getByRole('heading', { name, exact: true }).count(), 1);
  assert.match(await says(page, name), /<b>api<b>\/\.env/);
  assert.equal(await page.evaluate(() => window.ran), undefined);
});

test('the page sends nothing and is blocked from sending', async () => {
  put('quiet/Ours/a.png', png(3000, 2000));
  const page = await open(), asked = [];
  page.on('request', r => asked.push(r.url()));
  await scan('quiet', page);
  await answer(page, 'Ours', OURS);
  assert.deepEqual(asked.filter(u => !/^(blob|data):/.test(u)), []);
  const tried = await page.evaluate(async url => ({
    fetch: await fetch(url, { mode: 'no-cors' }).then(() => 'sent', () => 'blocked'),
    beacon: await new Promise(ok => { const i = new Image; i.onload = i.onerror = () => ok('settled'); document.addEventListener('securitypolicyviolation', () => ok('blocked')); i.src = url; }),
  }), origin);
  assert.deepEqual(tried, { fetch: 'blocked', beacon: 'blocked' });
});

test('the newer folder picker gives the same answer as the older one', async () => {
  put('picker/Site/package.json', '{}');
  put('picker/Site/src/a.ts', 'one\ntwo\n');
  commits('picker/Site', daily(35, '2022-01-01'));
  put('picker/Shoot/a.png', png(3000, 2000));
  const old = await scan('picker', await open(origin)), page = await open(origin);
  const files = [];
  const walk = dir => readdirSync(dir).forEach(f => statSync(join(dir, f)).isDirectory() ? walk(join(dir, f))
    : files.push([relative(work, join(dir, f)), readFileSync(join(dir, f)).toString('base64')]));
  walk(join(work, 'picker'));
  await page.evaluate(async files => {
    const root = await navigator.storage.getDirectory();
    for (const [path, body] of files) {
      const parts = path.split('/'), name = parts.pop();
      let dir = root;
      for (const p of parts) dir = await dir.getDirectoryHandle(p, { create: true });
      const out = await (await dir.getFileHandle(name, { create: true })).createWritable();
      await out.write(Uint8Array.from(atob(body), c => c.charCodeAt(0))); await out.close();
    }
    window.showDirectoryPicker = () => root.getDirectoryHandle('picker');
  }, files);
  await page.getByRole('button', { name: 'Choose a folder' }).click();
  await done(page);
  for (const name of ['Site', 'Shoot']) assert.equal(await says(page, name), await says(old, name));
  assert.match(await says(page, 'Site'), /35 commits/);
});

test('the page opens on a marked example that a scan replaces', async () => {
  const page = await open();
  assert.match(await page.locator('#status').innerText(), /example/i);
  assert.ok(await page.locator('#rows > li').count() > 3);
  put('real/Only one/a.png', png(3000, 2000));
  await scan('real', page);
  assert.equal(await page.locator('#rows > li').count(), 1);
  assert.doesNotMatch(await page.locator('#status').innerText(), /example/i);
});

test('Stop ends the scan and keeps what was found so far', async () => {
  for (let i = 0; i < 200; i++) put(`stop/Shoot/${i}.png`, png(3000, 2000));
  const page = await open();
  await page.evaluate(() => {
    const read = Blob.prototype.arrayBuffer;
    Blob.prototype.arrayBuffer = async function () { await new Promise(ok => setTimeout(ok, 100)); return read.call(this); };
  });
  await page.locator('#folder').setInputFiles(join(work, 'stop'));
  await page.locator('#status', { hasText: /[1-9]\d* files? so far/ }).waitFor();
  await page.getByRole('button', { name: 'Stop' }).press('Enter');
  await done(page);
  assert.match(await page.locator('#status').innerText(), /stopped early/i);
  const images = Number(/(\d+) images?/.exec(await says(page, 'Shoot'))[1]);
  assert.ok(images > 0 && images < 200, `${images} images`);
  assert.equal(await page.evaluate(() => document.activeElement.id), 'choose', 'a keyboard user should not lose their place');
});

test('a folder that cannot be opened says so and lets you choose again', async () => {
  const page = await open(origin);
  await page.evaluate(() => { window.showDirectoryPicker = async () => ({ name: 'Locked', values() { throw new DOMException('no', 'NotAllowedError'); } }); });
  await page.getByRole('button', { name: 'Choose a folder' }).click();
  await page.locator('#status', { hasText: /could not open “Locked”/i }).waitFor({ timeout: 5000 });
  assert.match(await page.locator('#status').innerText(), /example/i, 'the example is still on the page, so it must still be marked');
  assert.ok(await page.getByRole('button', { name: 'Choose a folder' }).isEnabled());
  assert.deepEqual(page.errors, []);
});

test('Copy puts the answers on the clipboard, or selects them when the browser refuses', async () => {
  put('copy/Ours/a.png', png(3000, 2000));
  const page = await open(origin), copy = page.locator('#copy');
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write'], { origin });
  await scan('copy', page);
  assert.ok(await copy.isDisabled(), 'there is nothing to copy before the first answer');
  await answer(page, 'Ours', OURS);
  await copy.click();
  await page.locator('#copy', { hasText: 'Copied' }).waitFor();
  const words = s => s.replace(/\s+/g, ' ').trim();
  assert.equal(words(await page.evaluate(() => navigator.clipboard.readText())), words(await form(page)));
  await page.evaluate(() => { navigator.clipboard.writeText = () => Promise.reject(new Error('refused')); });
  await copy.click();
  await page.locator('#copy', { hasText: 'Ctrl+C' }).waitFor();
  assert.equal(words(await page.evaluate(() => String(getSelection()))), words(await form(page)));
});

test('an empty folder says so', async () => {
  mkdirSync(join(work, 'nothing/Empty'), { recursive: true });
  put('nothing/Empty/.DS_Store', 'x');
  const page = await scan('nothing');
  assert.match(await page.locator('#status').innerText(), /found nothing/i);
  assert.deepEqual(page.errors, []);
});

});
