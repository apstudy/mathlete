#!/usr/bin/env node
// test-build.mjs: plays a local, unpushed shell build in a real browser before it goes live.
//
// The browser opens the shell's real address (https://shellbros.pages.dev/ by default), but every
// request for that site and for the two shells' jsDelivr CDN paths is answered from the local
// builds in ../shellbros.github.io and this repo. So the new build runs where players will run it,
// with nothing pushed. Old commit-pinned CDN paths (a stale pin) are let through to the real
// jsDelivr and reported, since a player would get the old build's file from them.
//
// Sockets are real. ?portalTest=<server> points services and the matchmaker at that server
// (dev, staging or test: servers.js allows no others), and game sockets go through the real
// mathlete.pages.dev relay to that server's game servers. A run signs in anonymously, so it
// makes one anonymous account on that server's database.
//
// Usage, from the mathlete repo root, after build-all.sh (or both build.sh):
//   node app/scripts/test-build.mjs [--site shellbros.pages.dev | mathlete.pages.dev |
//        shellbros.github.io | apstudy.github.io/mathlete] [--server dev] [--headed]
//        [--no-play] [--out <dir>] [--allow-live]
// --headed leaves the window open for a person to play until they close it. The github.io
// sites reach the LIVE servers whatever --server says (see SITES), so they need --allow-live.
//
// Exit code 0 only when: the menus load, Play reaches a match (the ammo counter shows), no file
// from our sites or CDN paths is missing or fails, and no game file loads from an old pinned build.

import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const MATHLETE = path.resolve(HERE, '../..');
const SHELLBROS = path.resolve(MATHLETE, '../shellbros.github.io');

// shortcut: Playwright comes from the Chocabloc checkout on David's Mac; set SHELL_TEST_PLAYWRIGHT_ROOT on another machine.
const PLAYWRIGHT_ROOT = process.env.SHELL_TEST_PLAYWRIGHT_ROOT || '/Users/davidbrabbins/Documents/Bluewizard/Education/Chocabloc';

// liveSockets: GitHub Pages serves no WebSockets, so checker.js points the sockets at the
// mathlete.pages.dev relay, and that wins over ?portalTest. A github.io run therefore talks to the
// LIVE servers, whatever --server says: it needs --allow-live (for after the live update).
const SITES = {
	'shellbros.pages.dev': { origin: 'https://shellbros.pages.dev', base: '/', dir: SHELLBROS },
	'shellbros.github.io': { origin: 'https://shellbros.github.io', base: '/', dir: SHELLBROS, liveSockets: true },
	'mathlete.pages.dev': { origin: 'https://mathlete.pages.dev', base: '/', dir: MATHLETE },
	'apstudy.github.io/mathlete': { origin: 'https://apstudy.github.io', base: '/mathlete/', dir: MATHLETE, liveSockets: true },
};
const CDN_REPOS = {
	'shellbros/shellbros.github.io': SHELLBROS,
	'apstudy/mathlete': MATHLETE,
};
const SERVERS = ['dev', 'staging', 'test'];

// Known and accepted, so listed but not failed: makeShellHome.sh leaves data/ out of both shells
// (CLAUDE.md, "Known broken, deliberately"), so data/*.json 404s everywhere.
const KNOWN_MISSING = [/\/data\/[^/?]+\.json(\?|$)/];
const isKnown = u => KNOWN_MISSING.some(re => re.test(u));

const TYPES = {
	'.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8',
	'.css': 'text/css; charset=utf-8', '.json': 'application/json', '.wasm': 'application/wasm', '.svg': 'image/svg+xml',
	'.webp': 'image/webp', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif',
	'.ico': 'image/x-icon', '.glb': 'model/gltf-binary', '.mp3': 'audio/mpeg', '.ogg': 'audio/ogg', '.webm': 'video/webm',
	'.mp4': 'video/mp4', '.woff': 'font/woff', '.woff2': 'font/woff2', '.ttf': 'font/ttf', '.txt': 'text/plain; charset=utf-8',
};

function fail (msg) {
	console.error(`test-build: ${msg}`);
	process.exit(2);
}

function parseArgs (argv) {
	const opts = { site: 'shellbros.pages.dev', server: 'dev', headed: false, play: true, out: null, allowLive: false };
	for (let i = 0; i < argv.length; i++) {
		const a = argv[i];
		if (a === '--site') opts.site = argv[++i];
		else if (a === '--server') opts.server = argv[++i];
		else if (a === '--headed') opts.headed = true;
		else if (a === '--no-play') opts.play = false;
		else if (a === '--out') opts.out = argv[++i];
		else if (a === '--allow-live') opts.allowLive = true;
		else fail(`unknown argument: ${a}`);
	}
	if (!SITES[opts.site]) fail(`--site must be one of: ${Object.keys(SITES).join(', ')}`);
	if (!SERVERS.includes(opts.server)) fail(`--server must be one of: ${SERVERS.join(', ')}`);
	if (SITES[opts.site].liveSockets && !opts.allowLive) {
		fail(`${opts.site} sends its sockets to the LIVE servers through the mathlete.pages.dev relay (checker.js), ignoring --server. Add --allow-live to run it anyway; a build newer than live gets the wrong-version message there.`);
	}
	return opts;
}

function buildSha (dir) {
	const j = JSON.parse(fs.readFileSync(path.join(dir, 'app/build.json'), 'utf8'));
	const sha = String(j.build_version || j.sha || '').trim();
	if (!/^[0-9a-f]{7,40}$/i.test(sha)) fail(`no build_version in ${dir}/app/build.json`);
	return sha;
}

// Only committed files are served: the real hosts have nothing else. On 3 Dec 2026 the engine files were
// on disk but ignored by git, so this test passed and Play hung on every live site.
const committed = Object.fromEntries([SHELLBROS, MATHLETE].map(dir => [dir,
	new Set(execFileSync('git', ['-C', dir, 'ls-tree', '-r', '-z', '--name-only', 'HEAD'], { encoding: 'utf8', maxBuffer: 1 << 26 }).split('\0'))]));

// A committed file inside dir for a URL path, or null if the path is not one (or leaves dir).
function localFile (dir, urlPath) {
	let rel;
	try { rel = decodeURIComponent(urlPath); } catch { return null; }
	if (rel === '' || rel.endsWith('/')) rel += 'index.html';
	const file = path.resolve(dir, '.' + path.posix.normalize('/' + rel));
	if (file !== dir && !file.startsWith(dir + path.sep)) return null;
	if (!committed[dir].has(path.relative(dir, file).split(path.sep).join('/'))) return null;
	try { return fs.statSync(file).isFile() ? file : null; } catch { return null; }
}

// The headers that change what a browser does with a file, as the real hosts send them: both send
// nosniff (so JSON in a <script> tag is refused, not run); jsDelivr adds CORS and CORP.
function serve (route, file, cdn) {
	const headers = {
		'content-type': TYPES[path.extname(file).toLowerCase()] || 'application/octet-stream',
		'cache-control': 'no-store',
		'x-content-type-options': 'nosniff',
	};
	if (cdn) Object.assign(headers, { 'access-control-allow-origin': '*', 'cross-origin-resource-policy': 'cross-origin', 'timing-allow-origin': '*' });
	else headers['referrer-policy'] = 'strict-origin-when-cross-origin';
	return route.fulfill({ status: 200, headers, body: fs.readFileSync(file) });
}

async function launchBrowser (headed) {
	const { loadPlaywright } = await import(pathToFileURL(path.join(PLAYWRIGHT_ROOT, 'scripts/lib/playwright.mjs')).href);
	const { chromium } = await loadPlaywright(PLAYWRIGHT_ROOT);
	// Sound allowed, as for a player who has clicked. Software WebGL only when there is no window.
	const args = ['--autoplay-policy=no-user-gesture-required'];
	if (!headed) args.push('--use-gl=swiftshader', '--enable-unsafe-swiftshader');
	const opts = { headless: !headed, args };
	try {
		return await chromium.launch(opts);
	} catch (e) {
		console.error(`  (bundled browser unavailable, using installed Chrome: ${e.message.split('\n')[0]})`);
		return chromium.launch({ ...opts, channel: 'chrome' });
	}
}

async function main () {
	const opts = parseArgs(process.argv.slice(2));
	const site = SITES[opts.site];
	for (const d of [SHELLBROS, MATHLETE]) if (!fs.existsSync(path.join(d, 'index.html'))) fail(`no build in ${d}`);
	const newSha = { 'shellbros/shellbros.github.io': buildSha(SHELLBROS), 'apstudy/mathlete': buildSha(MATHLETE) };
	const out = opts.out || fs.mkdtempSync(path.join(os.tmpdir(), 'shell-build-test-'));
	fs.mkdirSync(out, { recursive: true });

	const r = {
		siteLocal: 0, cdnLocal: 0, cdnOld: [], missing: [], known: [], httpErrors: [], failed: [], cancelled: [],
		consoleErrors: [], pageErrors: [], sockets: [], connectLines: [], wrongVersion: false,
	};
	const note = (list, item) => { if (!list.includes(item)) list.push(item); };
	// A known gap goes to its own list, whichever check saw it.
	const noteUnlessKnown = (list, item, url) => note(isKnown(url) ? r.known : list, item);

	const browser = await launchBrowser(opts.headed);
	try {
		const context = await browser.newContext({ viewport: { width: 1280, height: 720 } });

		await context.route('**/*', async route => {
			const url = new URL(route.request().url());
			if (url.origin === site.origin && url.pathname.startsWith(site.base)) {
				const file = localFile(site.dir, url.pathname.slice(site.base.length));
				if (file) { r.siteLocal++; return serve(route, file, false); }
				noteUnlessKnown(r.missing, `site ${url.pathname}`, url.pathname);
				return route.continue();
			}
			const m = url.hostname === 'cdn.jsdelivr.net' && url.pathname.match(/^\/gh\/([^/]+\/[^/@]+)(?:@([^/]+))?\/(.*)$/);
			if (m && CDN_REPOS[m[1]]) {
				const [, repo, ref = '', rest] = m;
				if (ref === '' || ref === 'main' || ref === 'master' || ref === newSha[repo]) {
					const file = localFile(CDN_REPOS[repo], rest);
					if (file) { r.cdnLocal++; return serve(route, file, true); }
					noteUnlessKnown(r.missing, `cdn ${repo}@${ref || '(unpinned)'}/${rest}`, url.pathname);
					return route.continue();
				}
				// An old pin: the player gets that build's file from jsDelivr, so the test does too.
				note(r.cdnOld, `${repo}@${ref}/${rest}`);
				return route.continue();
			}
			return route.continue();
		});

		const page = await context.newPage();
		const ours = u => u.startsWith(site.origin) || u.includes('cdn.jsdelivr.net/gh/') || u.includes(`${opts.server}.shellshock.io`);
		page.on('response', res => { if (res.status() >= 400 && ours(res.url())) noteUnlessKnown(r.httpErrors, `${res.status()} ${res.url()}`, res.url()); });
		// ERR_ABORTED is the page cancelling its own request (a download timeout, or menu downloads
		// dropped when a match starts), not the host failing it: listed, not failed.
		page.on('requestfailed', req => {
			if (!ours(req.url())) return;
			const why = req.failure()?.errorText || '';
			note(why === 'net::ERR_ABORTED' ? r.cancelled : r.failed, `${why} ${req.url()}`);
		});
		page.on('pageerror', e => note(r.pageErrors, String(e.message || e).slice(0, 300)));
		page.on('console', msg => {
			const t = msg.text();
			if (msg.type() === 'error') note(r.consoleErrors, t.slice(0, 300));
			if (/Connecting to:|WebSocket opened|Connected to/.test(t)) note(r.connectLines, t.slice(0, 200));
			if (/Wrong client version/.test(t)) r.wrongVersion = true;
		});
		page.on('websocket', ws => {
			const s = { url: ws.url(), closed: false, error: null };
			r.sockets.push(s);
			ws.on('close', () => { s.closed = true; });
			ws.on('socketerror', e => { s.error = String(e); });
		});

		const start = Date.now();
		const secs = () => ((Date.now() - start) / 1000).toFixed(1) + ' s';
		const url = `${site.origin}${site.base}?portalTest=${opts.server}`;
		console.log(`Opening ${url}`);
		console.log(`  local builds: shellbros @${newSha['shellbros/shellbros.github.io']}, mathlete @${newSha['apstudy/mathlete']}`);
		await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 60000 });

		let menus = false, match = false;
		try {
			await page.waitForSelector('button.play-button', { state: 'visible', timeout: 120000 });
			menus = true;
			console.log(`  menus up after ${secs()}`);
		} catch {
			console.log(`  menus NOT up after ${secs()}`);
		}
		await page.screenshot({ path: path.join(out, '1-menus.png') });

		if (menus && opts.play) {
			try {
				await page.click('button.play-button', { timeout: 30000 });
				await page.waitForFunction(() => /\d+\s*\/\s*\d+/.test(document.getElementById('ammo')?.textContent || ''), null, { timeout: 90000 });
				match = true;
				console.log(`  in a match after ${secs()}`);
				await page.waitForTimeout(8000);
			} catch (e) {
				console.log(`  no match after ${secs()}: ${e.message.split('\n')[0]}`);
			}
			await page.screenshot({ path: path.join(out, '2-match.png') });
		}

		const gameFile = s => /\/(js|rust|maps|models|img|sound|language)\//.test('/' + s.split('/').slice(1).join('/'));
		const oldGameFiles = r.cdnOld.filter(gameFile);
		const ok = menus && (match || !opts.play) && !r.missing.length && !r.httpErrors.length && !r.failed.length && !oldGameFiles.length && !r.wrongVersion;

		const list = (label, items, n = 12) => {
			console.log(`${label}: ${items.length}`);
			for (const i of items.slice(0, n)) console.log(`   ${typeof i === 'string' ? i : JSON.stringify(i)}`);
			if (items.length > n) console.log(`   ... ${items.length - n} more`);
		};
		console.log('');
		console.log(`Served from the local build: ${r.siteLocal} site files, ${r.cdnLocal} CDN files`);
		list('Old pinned CDN files (from the real jsDelivr)', r.cdnOld);
		list('Missing from the local build', r.missing);
		list('Known gaps (data/, left out on purpose; not failed)', r.known);
		list('HTTP errors (our sites, CDN, server)', r.httpErrors);
		list('Failed requests (our sites, CDN, server)', r.failed);
		list('Cancelled by the page (not failed)', r.cancelled);
		list('Page sockets', r.sockets.map(s => `${s.url}${s.error ? ' ERROR ' + s.error : ''}${s.closed ? ' (closed)' : ''}`));
		list('Connect log lines', r.connectLines);
		list('Page errors', r.pageErrors);
		list('Console errors', r.consoleErrors);
		console.log(`Wrong-version message: ${r.wrongVersion ? 'YES' : 'no'}`);
		console.log(`Screenshots: ${out}`);
		console.log(ok ? '\nPASS' : '\nFAIL');
		process.exitCode = ok ? 0 : 1;

		// --headed: the window stays open for a person to play on; closing it ends the run.
		if (opts.headed) {
			console.log('\nThe browser stays open: play, then close the window to finish.');
			await new Promise(resolve => { page.once('close', resolve); browser.once('disconnected', resolve); });
		}
	} finally {
		await browser.close();
	}
}

main().catch(e => { console.error(e); process.exit(2); });
