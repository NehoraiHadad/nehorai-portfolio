// Run with: pnpm exec tsx --test scripts/contact-form.test.ts
//
// Real-browser test of the contact form (app/components/Dossier.tsx).
//
// It runs the SAME three scenarios, in Hebrew and in English, against two builds of the site:
//   - "fixed":   the code in this checkout, served from the `.next` that `pnpm run build` produced;
//   - "99cb7e8": the site as it was before the fix, built from `git archive` into a temporary
//                directory (the working tree is never touched).
// and prints a before/after table (variant x language x scenario: PASSED/FAILED + message).
//
// Scenarios:
//   1. The connection drops while submitting: the form comes back with the typed values and the
//      generic `unknown` message, and a second submit (connection back) succeeds.
//   2. A successful send shows the success screen, and after reset the fields are empty.
//   3. An error returned by the server (`send_failed`) shows its own message, fields stay filled.
//
// Safety: mail is never sent anywhere real. The site process gets a dummy Resend key and
// RESEND_BASE_URL pointing at a mock HTTP server started by this file; the test asserts that the
// mock received exactly the expected requests. This file reads no .env* file.
// Everything the test starts (servers, build, browser, mock, temp dir) is stopped in after(), by process handle and only while still running.
import assert from 'node:assert/strict';
import { type ChildProcess, execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import puppeteer, { type Browser, type Page } from 'puppeteer-core';
import { enDictionary } from '../lib/i18n/dictionaries/en';
import { heDictionary } from '../lib/i18n/dictionaries/he';

const BASELINE = '99cb7e8';
const ROOT = path.resolve(__dirname, '..');
const NEXT_BIN = path.join(ROOT, 'node_modules', 'next', 'dist', 'bin', 'next');
const CHROME_PATH =
  process.env.LOCAL_CHROME_PATH || 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const IS_WIN = process.platform === 'win32';

// Timeouts: every wait is bounded, so a hang fails clearly instead of eating the 10-minute check.
const SERVER_READY_MS = 60_000;
const BASELINE_BUILD_MS = 5 * 60_000;
const SCENARIO_MS = 45_000;
const FORM_BACK_MS = 5_000;

const DUMMY_KEY = 're_dummy_not_a_real_key';

type Lang = 'en' | 'he';
type Dict = typeof enDictionary;
const LANGS: { code: Lang; dict: Dict; name: string; message: string }[] = [
  { code: 'en', dict: enDictionary, name: 'Test Visitor', message: 'Hello, this is an automated test message.' },
  { code: 'he', dict: heDictionary, name: 'מבקר בדיקה', message: 'שלום, זו הודעת בדיקה אוטומטית.' },
];
const EMAIL = 'visitor@example.com';

/** The page could not be brought to the starting point: infrastructure, not the behaviour under test. */
class SetupError extends Error {}
/** The bug: after the call failed the screen stays on "transmitting" and the form never comes back. */
class StuckOnTransmittingError extends Error {}

// ---------------------------------------------------------------- process bookkeeping

// Processes are tracked by their ChildProcess handle, never by a bare pid: a pid of a process that
// has exited can be reused by an unrelated one. A handle leaves `tracked` the moment it exits.
const tracked = new Map<ChildProcess, string>(); // live handle -> what it is
const killed: { child: ChildProcess; label: string }[] = []; // handles we force-killed while live

const hasExited = (child: ChildProcess) => child.exitCode !== null || child.signalCode !== null;
const isLive = (child: ChildProcess) => tracked.has(child) && !hasExited(child);

/** Start tracking a live child. The 'exit' listener is registered before anything can await. */
function track(child: ChildProcess, label: string) {
  if (child.pid === undefined || hasExited(child)) return;
  child.once('exit', () => tracked.delete(child));
  tracked.set(child, label);
}

/** Kill the process tree of a handle that is verified live right now; a no-op otherwise (idempotent). */
function killTree(child: ChildProcess) {
  if (!isLive(child) || child.pid === undefined) return;
  const label = tracked.get(child) ?? '';
  tracked.delete(child);
  killed.push({ child, label });
  try {
    if (IS_WIN) execFileSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore' });
    else process.kill(-child.pid, 'SIGKILL');
  } catch {
    // exited between the check and the kill
  }
}

function killAllStarted() {
  for (const child of [...tracked.keys()]) killTree(child);
}

process.once('exit', killAllStarted);
for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.once(signal, () => {
    killAllStarted();
    process.exit(1);
  });
}

function childEnv(mockUrl: string): NodeJS.ProcessEnv {
  const env: Record<string, string | undefined> = { ...process.env };
  for (const key of Object.keys(env)) {
    if (/^(RESEND_|CONTACT_|NODE_ENV$)/.test(key)) delete env[key];
  }
  Object.assign(env, {
    RESEND_API_KEY: DUMMY_KEY,
    RESEND_BASE_URL: mockUrl,
    NEXT_TELEMETRY_DISABLED: '1',
  });
  return env as NodeJS.ProcessEnv;
}

function spawnNode(args: string[], cwd: string, env: NodeJS.ProcessEnv, label: string) {
  const child = spawn(process.execPath, args, {
    cwd,
    env,
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
    detached: !IS_WIN, // own process group, so the whole tree can be killed by pid on POSIX
  });
  if (child.pid === undefined) throw new Error(`could not start ${label}`);
  track(child, label);
  const tail: string[] = [];
  const keep = (chunk: Buffer) => {
    tail.push(chunk.toString());
    while (tail.length > 60) tail.shift();
  };
  child.stdout?.on('data', keep);
  child.stderr?.on('data', keep);
  return { child, tail: () => tail.join('').slice(-3000) };
}

async function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address() as net.AddressInfo;
      server.close(() => resolve(port));
    });
  });
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

// ---------------------------------------------------------------- mock mail service (Resend)

type MockMode = 'ok' | 'error';
type MailRequest = { method: string; url: string; auth: string | undefined; body: Record<string, unknown> };

function startMock() {
  const received: MailRequest[] = [];
  const state = { mode: 'ok' as MockMode };
  const server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => {
      let body: Record<string, unknown> = {};
      try {
        body = JSON.parse(Buffer.concat(chunks).toString() || '{}');
      } catch {
        // keep {}
      }
      received.push({ method: req.method ?? '', url: req.url ?? '', auth: req.headers.authorization, body });
      res.setHeader('content-type', 'application/json');
      if (req.method === 'POST' && req.url === '/emails' && state.mode === 'ok') {
        res.statusCode = 200;
        res.end(JSON.stringify({ id: 'mock-email-id' }));
      } else {
        res.statusCode = 422;
        res.end(JSON.stringify({ statusCode: 422, name: 'validation_error', message: 'mock: rejected' }));
      }
    });
  });
  return new Promise<{
    url: string;
    received: MailRequest[];
    setMode: (mode: MockMode) => void;
    reset: () => void;
    close: () => Promise<void>;
  }>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address() as net.AddressInfo;
      resolve({
        url: `http://127.0.0.1:${port}`,
        received,
        setMode: (mode) => {
          state.mode = mode;
        },
        reset: () => {
          received.length = 0;
          state.mode = 'ok';
        },
        close: () =>
          new Promise<void>((done) => {
            server.closeAllConnections();
            server.close(() => done());
          }),
      });
    });
  });
}
type Mock = Awaited<ReturnType<typeof startMock>>;

// ---------------------------------------------------------------- serving the two variants

type Variant = { key: 'fixed' | 'baseline'; label: string; base: string };

async function waitForServer(base: string, proc: { child: ChildProcess; tail: () => string }) {
  const deadline = Date.now() + SERVER_READY_MS;
  while (Date.now() < deadline) {
    if (proc.child.exitCode !== null) {
      throw new SetupError(`site server exited with code ${proc.child.exitCode}:\n${proc.tail()}`);
    }
    try {
      const res = await fetch(`${base}/en`, { signal: AbortSignal.timeout(5_000) });
      if (res.status === 200) return;
    } catch {
      // not up yet
    }
    await sleep(500);
  }
  throw new SetupError(`site server not ready after ${SERVER_READY_MS} ms:\n${proc.tail()}`);
}

async function startSite(cwd: string, mock: Mock, label: string): Promise<string> {
  const port = await freePort();
  const proc = spawnNode(
    [NEXT_BIN, 'start', '-H', '127.0.0.1', '-p', String(port)],
    cwd,
    childEnv(mock.url),
    `next start (${label})`,
  );
  const base = `http://127.0.0.1:${port}`;
  await waitForServer(base, proc);
  return base;
}

/** Extract the baseline commit into `dir` (tracked files only), with the baseline Dossier.tsx. */
function extractBaseline(dir: string) {
  execFileSync('git', ['rev-parse', '--verify', `${BASELINE}^{commit}`], { cwd: ROOT, stdio: 'ignore' });
  fs.mkdirSync(dir, { recursive: true });
  // Piped through stdin and extracted relative to `dir`: GNU tar would read an absolute `C:\...` as a host.
  const archive = execFileSync('git', ['archive', '--format=tar', BASELINE], {
    cwd: ROOT,
    maxBuffer: 256 * 1024 * 1024,
  });
  execFileSync('tar', ['-xf', '-'], { cwd: dir, input: archive });
  // No lockfiles here: Next then takes the repository root (where node_modules lives) as its root.
  for (const file of ['pnpm-lock.yaml', 'package-lock.json', 'pnpm-workspace.yaml']) {
    fs.rmSync(path.join(dir, file), { force: true });
  }
  // `landing/` is a separate project; the site only imports its design-system CSS (app/globals.css).
  for (const entry of fs.readdirSync(path.join(dir, 'landing'))) {
    if (entry !== 'design-system') fs.rmSync(path.join(dir, 'landing', entry), { recursive: true, force: true });
  }
  const dossier = execFileSync('git', ['show', `${BASELINE}:app/components/Dossier.tsx`], {
    cwd: ROOT,
    maxBuffer: 10 * 1024 * 1024,
  });
  fs.writeFileSync(path.join(dir, 'app', 'components', 'Dossier.tsx'), dossier);
}

function buildBaseline(dir: string, mock: Mock): Promise<void> {
  const proc = spawnNode([NEXT_BIN, 'build'], dir, childEnv(mock.url), `next build (${BASELINE})`);
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      killTree(proc.child);
      reject(new SetupError(`${BASELINE} build did not finish in ${BASELINE_BUILD_MS} ms:\n${proc.tail()}`));
    }, BASELINE_BUILD_MS);
    proc.child.once('exit', (code) => {
      clearTimeout(timer);
      if (code === 0) resolve();
      else reject(new SetupError(`${BASELINE} build failed (exit ${code}):\n${proc.tail()}`));
    });
  });
}

// ---------------------------------------------------------------- scenario helpers

type Session = {
  page: Page;
  lang: (typeof LANGS)[number];
  mock: Mock;
  net: { armDrop: () => void; dropped: () => number };
  pageErrors: string[];
};

const FORM = 'form[data-ds="dossier"]';
const STATUS = `${FORM} p[role="status"]`;

async function bodyText(page: Page): Promise<string> {
  return page.evaluate(() => document.body.innerText);
}

async function waitForText(page: Page, text: string, timeout: number) {
  await page.waitForFunction((t) => document.body.innerText.includes(t), { timeout, polling: 100 }, text);
}

async function openForm(browser: Browser, base: string, lang: (typeof LANGS)[number], mock: Mock) {
  mock.reset();
  const context = await browser.createBrowserContext();
  const page = await context.newPage();
  page.setDefaultTimeout(15_000);
  await page.setViewport({ width: 1280, height: 900 });
  const pageErrors: string[] = [];
  page.on('pageerror', (err) => pageErrors.push(String(err instanceof Error ? err.message : err)));

  let armed = false;
  let dropped = 0;
  await page.setRequestInterception(true);
  page.on('request', (request) => {
    // Server Actions are POSTs carrying a `next-action` header.
    if (armed && request.method() === 'POST' && request.headers()['next-action']) {
      armed = false;
      dropped += 1;
      request.abort('connectionreset').catch(() => {});
    } else {
      request.continue().catch(() => {});
    }
  });

  const session: Session = {
    page,
    lang,
    mock,
    net: {
      armDrop: () => {
        armed = true;
      },
      dropped: () => dropped,
    },
    pageErrors,
  };
  try {
    await page.goto(`${base}/${lang.code}`, { waitUntil: 'load' });
    // Like a visitor: scroll to the section (again on each poll: layout above it can still shift
    // while the page hydrates) until its in-view trigger has revealed the form.
    await page.waitForFunction(
      () => {
        document.querySelector('#dossier')?.scrollIntoView();
        return !!document.querySelector('form[data-ds="dossier"] #email');
      },
      { timeout: 15_000, polling: 250 },
    );
    await page.waitForSelector(`${FORM} #email`, { visible: true });
  } catch (error) {
    const state = await page
      .evaluate(() => {
        const section = document.querySelector('#dossier');
        return {
          scrollY: Math.round(window.scrollY),
          sectionTop: section ? Math.round(section.getBoundingClientRect().top) : null,
          sectionText: section ? (section as HTMLElement).innerText.slice(0, 120) : null,
        };
      })
      .catch(() => null);
    throw new SetupError(
      `could not open the contact form at ${base}/${lang.code}: ${String(error)}; page state ${JSON.stringify(state)}; page errors ${JSON.stringify(pageErrors)}`,
    );
  }
  return { session, close: () => context.close().catch(() => {}) };
}

async function fillForm({ page, lang }: Session) {
  await page.type('#name', lang.name);
  await page.type('#email', EMAIL);
  await page.type('#message', lang.message);
}

async function readValues({ page }: Session) {
  return page.evaluate(() => ({
    name: (document.querySelector('#name') as HTMLInputElement).value,
    email: (document.querySelector('#email') as HTMLInputElement).value,
    message: (document.querySelector('#message') as HTMLTextAreaElement).value,
  }));
}

async function submit({ page }: Session) {
  await page.click(`${FORM} button[type="submit"]`);
}

async function shownError({ page }: Session) {
  return page.$eval(STATUS, (el) => el.textContent);
}

function assertMail({ mock, lang }: Session, count: number) {
  assert.equal(mock.received.length, count, `mock mail service received ${mock.received.length} request(s), expected ${count}`);
  for (const mail of mock.received) {
    assert.equal(mail.method, 'POST');
    assert.equal(mail.url, '/emails');
    assert.equal(mail.auth, `Bearer ${DUMMY_KEY}`);
    assert.equal(mail.body.subject, `New message from ${lang.name}`);
    assert.equal(mail.body.reply_to ?? mail.body.replyTo, EMAIL);
    assert.ok(String(mail.body.text).includes(lang.message), 'mail text contains the typed message');
  }
}

async function assertFieldsKept(session: Session) {
  assert.deepEqual(await readValues(session), {
    name: session.lang.name,
    email: EMAIL,
    message: session.lang.message,
  });
}

// ---------------------------------------------------------------- the three scenarios

type Scenario = {
  id: 1 | 2 | 3;
  title: string;
  run: (browser: Browser, variant: Variant, lang: (typeof LANGS)[number], mock: Mock) => Promise<void>;
};

const SCENARIOS: Scenario[] = [
  {
    id: 1,
    title: 'connection drops during submit',
    async run(browser, variant, lang, mock) {
      const { session, close } = await openForm(browser, variant.base, lang, mock);
      try {
        const { page, dict } = { page: session.page, dict: lang.dict.dossier };
        await fillForm(session);
        session.net.armDrop();
        await submit(session);
        try {
          await page.waitForFunction(() => !document.querySelector('form[data-ds="dossier"]'), { timeout: 5_000 });
        } catch {
          throw new SetupError('the form did not switch to the submitting screen after clicking submit');
        }
        const deadline = Date.now() + 10_000;
        while (session.net.dropped() === 0 && Date.now() < deadline) await sleep(50);
        if (session.net.dropped() === 0) throw new SetupError('the Server Action request was never sent');

        // The form must come back.
        try {
          await page.waitForSelector(FORM, { timeout: FORM_BACK_MS });
        } catch {
          const text = await bodyText(page);
          const errors = session.pageErrors.length ? ` (page errors: ${session.pageErrors.join(' | ')})` : '';
          if (text.includes(dict.progressLabels.transmitting)) {
            throw new StuckOnTransmittingError(
              `stuck on transmitting, the form did not come back within ${FORM_BACK_MS} ms${errors}`,
            );
          }
          throw new Error(`the form did not come back and the screen is not on transmitting: ${text.slice(0, 200)}${errors}`);
        }

        await page.waitForSelector(`${FORM} #message`, { visible: true });
        await assertFieldsKept(session);
        assert.equal(await shownError(session), `${dict.form.errorPrefix}${dict.form.errors.unknown}`);
        assertMail(session, 0); // nothing reached the mail service while the connection was down

        // Connection is back: submit again.
        await submit(session);
        await waitForText(page, dict.success.delivered, 15_000);
        assertMail(session, 1);
      } finally {
        await close();
      }
    },
  },
  {
    id: 2,
    title: 'successful send, then reset',
    async run(browser, variant, lang, mock) {
      const { session, close } = await openForm(browser, variant.base, lang, mock);
      try {
        const { page } = session;
        const dict = lang.dict.dossier;
        await fillForm(session);
        await submit(session);
        await waitForText(page, dict.success.delivered, 15_000);
        assert.ok((await bodyText(page)).includes(dict.success.title));
        assertMail(session, 1);

        await page.click('::-p-text(NEW_TRANSMISSION)');
        await page.waitForSelector(`${FORM} #email`, { visible: true });
        assert.deepEqual(await readValues(session), { name: '', email: '', message: '' });
        assert.equal((await shownError(session))?.trim(), '', 'no error shown after reset');
      } finally {
        await close();
      }
    },
  },
  {
    id: 3,
    title: 'error returned by the server (send_failed)',
    async run(browser, variant, lang, mock) {
      const { session, close } = await openForm(browser, variant.base, lang, mock);
      try {
        const { page } = session;
        const dict = lang.dict.dossier;
        mock.setMode('error');
        await fillForm(session);
        await submit(session);
        await page.waitForFunction(
          (selector, text) => document.querySelector(selector)?.textContent?.includes(text) ?? false,
          { timeout: 15_000, polling: 100 },
          STATUS,
          dict.form.errors.send_failed,
        );
        const shown = await shownError(session);
        assert.equal(shown, `${dict.form.errorPrefix}${dict.form.errors.send_failed}`);
        assert.ok(!shown?.includes(dict.form.errors.unknown), 'not the generic message');
        await assertFieldsKept(session);
        assert.equal(mock.received.length, 1, 'the mock mail service answered exactly one rejected request');
        assert.equal(mock.received[0].url, '/emails');
      } finally {
        await close();
      }
    },
  },
];

// ---------------------------------------------------------------- results table

type Row = { variant: string; lang: Lang; scenario: string; passed: boolean; message: string };
const rows: Row[] = [];

function printTable() {
  const pad = (s: string, n: number) => s.padEnd(n);
  const lines = ['', '=== contact form: before/after table ==='];
  lines.push(`${pad('variant', 9)} ${pad('lang', 4)} ${pad('scenario', 44)} result`);
  for (const r of rows) {
    const title = `${r.scenario}`;
    lines.push(
      `${pad(r.variant, 9)} ${pad(r.lang, 4)} ${pad(title, 44)} ${r.passed ? 'PASSED' : 'FAILED'}${
        r.passed ? '' : `  -> ${r.message.replace(/\s+/g, ' ')}`
      }`,
    );
  }
  lines.push('');
  console.log(lines.join('\n'));
}

async function observe(variant: Variant, scenario: Scenario, lang: (typeof LANGS)[number], run: () => Promise<void>) {
  const row: Row = {
    variant: variant.label,
    lang: lang.code,
    scenario: `${scenario.id}. ${scenario.title}`,
    passed: true,
    message: '',
  };
  rows.push(row);
  try {
    await run();
  } catch (error) {
    row.passed = false;
    row.message = error instanceof Error ? `${error.constructor.name}: ${error.message}` : String(error);
    throw error;
  }
}

// ---------------------------------------------------------------- the test file

describe('contact form (real browser, mock mail service)', () => {
  let mock: Mock;
  let browser: Browser;
  let tempRoot = '';
  let fixed: Variant;
  let baselineDir = '';
  let baselineBuild: Promise<void> | undefined;
  let baselineBuildError: unknown;

  before(
    async () => {
      assert.ok(fs.existsSync(CHROME_PATH), `Chrome not found at ${CHROME_PATH} (set LOCAL_CHROME_PATH)`);
      assert.ok(
        fs.existsSync(path.join(ROOT, '.next', 'BUILD_ID')),
        'no production build found: run `pnpm run build` first',
      );
      mock = await startMock();

      // Temp copy of the baseline lives inside the git-ignored `.next/` so Next resolves
      // node_modules by walking up to the repository; `git status` stays clean.
      tempRoot = fs.mkdtempSync(path.join(ROOT, '.next', 'contact-form-test-'));
      baselineDir = path.join(tempRoot, 'site');
      extractBaseline(baselineDir);
      baselineBuild = buildBaseline(baselineDir, mock);
      baselineBuild.catch((error) => {
        baselineBuildError = error;
      });

      browser = await puppeteer.launch({ executablePath: CHROME_PATH, headless: true });
      const chrome = browser.process();
      if (chrome) {
        track(chrome, 'chrome');
        browser.once('disconnected', () => tracked.delete(chrome));
      }

      fixed = { key: 'fixed', label: 'fixed', base: await startSite(ROOT, mock, 'fixed') };
    },
    { timeout: 3 * 60_000 },
  );

  after(
    async () => {
      const problems: string[] = [];
      try {
        await Promise.race([browser?.close(), sleep(10_000)]);
      } catch {
        // killed below
      }
      killAllStarted();
      await mock?.close().catch(() => {});
      if (tempRoot) {
        try {
          fs.rmSync(tempRoot, { recursive: true, force: true, maxRetries: 10, retryDelay: 500 });
        } catch (error) {
          problems.push(`could not remove temp dir ${tempRoot}: ${String(error)}`);
        }
        if (fs.existsSync(tempRoot)) problems.push(`temp dir still exists: ${tempRoot}`);
      }
      // taskkill returns before the 'exit' event is delivered: wait (bounded) for each killed handle.
      await Promise.all(
        killed.map(({ child }) =>
          hasExited(child) ? undefined : Promise.race([new Promise((done) => child.once('exit', done)), sleep(10_000)]),
        ),
      );
      for (const { child, label } of killed) {
        if (!hasExited(child)) problems.push(`process still running after cleanup: ${label}`);
      }
      if (tracked.size > 0) problems.push(`still tracked after cleanup: ${[...tracked.values()].join(', ')}`);
      printTable();
      console.log(
        `cleanup: ${killed.length} live process(es) force-stopped, temp dir removed, ${problems.length} problem(s)`,
      );
      assert.deepEqual(problems, []);
    },
    { timeout: 60_000 },
  );

  describe('fixed code (this checkout)', () => {
    for (const lang of LANGS) {
      for (const scenario of SCENARIOS) {
        it(`[${lang.code}] ${scenario.id}. ${scenario.title}`, { timeout: SCENARIO_MS }, async () => {
          await observe(fixed, scenario, lang, () => scenario.run(browser, fixed, lang, mock));
        });
      }
    }
  });

  describe(`before the fix (${BASELINE}, temporary copy)`, () => {
    let baseline: Variant;

    before(
      async () => {
        await baselineBuild;
        assert.equal(baselineBuildError, undefined);
        baseline = { key: 'baseline', label: BASELINE, base: await startSite(baselineDir, mock, BASELINE) };
      },
      { timeout: BASELINE_BUILD_MS + SERVER_READY_MS + 30_000 },
    );

    for (const lang of LANGS) {
      for (const scenario of SCENARIOS) {
        if (scenario.id === 1) {
          // The bug must reproduce, and as THAT failure, not as a startup or selector error.
          it(`[${lang.code}] 1. ${scenario.title}: bug reproduces (stuck on transmitting)`, { timeout: SCENARIO_MS }, async () => {
            let failure: unknown;
            try {
              await observe(baseline, scenario, lang, () => scenario.run(browser, baseline, lang, mock));
            } catch (error) {
              failure = error;
            }
            assert.ok(failure, `scenario 1 passed on ${BASELINE}: the bug was NOT reproduced`);
            assert.ok(
              failure instanceof StuckOnTransmittingError,
              `scenario 1 failed on ${BASELINE}, but not as "stuck on transmitting": ${String(failure)}`,
            );
          });
        } else {
          // Scenarios 2 and 3 on the old code: recorded as observed, never forced either way.
          it(`[${lang.code}] ${scenario.id}. ${scenario.title}: observed`, { timeout: SCENARIO_MS }, async () => {
            try {
              await observe(baseline, scenario, lang, () => scenario.run(browser, baseline, lang, mock));
            } catch (error) {
              if (error instanceof SetupError) throw error;
            }
          });
        }
      }
    }
  });
});
