#!/usr/bin/env node
'use strict';

// 무신사 체험단 신청 도우미.
// 본인 PC의 Chrome에서, 본인 계정 하나로, 사람이 누르는 속도로 동작한다.
// 사용법: node src/musinsa.js <setup|list|apply> [--unattended] [--dry-run]

const fs = require('fs');
const path = require('path');
const readline = require('readline/promises');
const { chromium } = require('playwright');

const ROOT = process.env.MUSINSA_HOME || path.join(__dirname, '..');
const CONFIG_PATH = path.join(ROOT, 'config.json');
const DATA_DIR = path.join(ROOT, 'data');
const DEBUG_DIR = path.join(ROOT, 'debug');
const PROFILE_DIR = path.join(ROOT, '.profile');
const STATE_PATH = path.join(DATA_DIR, 'state.json');
const APPLIED_PATH = path.join(DATA_DIR, 'applied.json');

const DEFAULTS = {
  startUrl: 'https://www.musinsa.com/',
  browserChannel: 'chrome', // ""이면 Playwright 내장 Chromium
  headless: false,
  include: [], // 하나라도 포함해야 신청 (비우면 전부 대상)
  exclude: [], // 하나라도 포함하면 제외
  maxApplyPerRun: 10,
  preferredOptions: [], // 사이즈·옵션 우선순위, 예: ["L", "FREE"]
  pickFirstOption: false, // 선호 옵션이 없을 때 첫 번째 옵션을 고를지
  autoAgree: true, // 필수 동의 체크박스 자동 체크
  delayMs: [1500, 4000],
  scrollWaitMs: 1200,
  maxScrolls: 30,
};

// 신청이 끝났다고 볼 문구
const SUCCESS_SRC = '신청이?\\s*완료|신청\\s*되었|접수\\s*되었|응모가?\\s*완료';
// 절대 누르지 않는 버튼
const FORBID_SRC = '구매|결제|장바구니|취소|삭제|탈퇴|선물';
const FINAL_STATUS = new Set(['applied', 'already', 'manual', 'skipped', 'closed']);
const STATUS_LABEL = {
  applied: '신청 완료',
  already: '이미 신청됨',
  manual: '수동으로 신청',
  skipped: '건너뜀',
  closed: '마감',
  failed: '실패(다음 실행 때 재시도)',
  'dry-run': '시험 실행',
};

class NeedLogin extends Error {}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const readJson = (p, fallback) => {
  try {
    return JSON.parse(fs.readFileSync(p, 'utf8'));
  } catch (e) {
    if (e.code === 'ENOENT') return fallback;
    throw new Error(`${p} 파일을 읽을 수 없습니다: ${e.message}`);
  }
};
const writeJson = (p, v) => {
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, JSON.stringify(v, null, 2));
};
const loadConfig = () => ({ ...DEFAULTS, ...readJson(CONFIG_PATH, {}) });
const pause = (cfg) => {
  const [lo, hi] = cfg.delayMs;
  return sleep(lo + Math.random() * (hi - lo));
};
async function ask(question) {
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  try {
    return await rl.question(question);
  } finally {
    rl.close();
  }
}
const isLoginUrl = (url) => /login|signin|member\.one/i.test(url);

async function launch(cfg) {
  const opts = { headless: !!cfg.headless, viewport: cfg.headless ? { width: 1280, height: 900 } : null };
  if (cfg.browserChannel) opts.channel = cfg.browserChannel;
  try {
    return await chromium.launchPersistentContext(PROFILE_DIR, opts);
  } catch (e) {
    if (cfg.browserChannel && /chrome|channel|executable/i.test(e.message)) {
      console.error(
        'Chrome을 실행하지 못했습니다. Chrome이 없다면 config.json의 browserChannel을 ""로 바꾸고\n' +
          '`npx playwright install chromium`을 실행하세요. 이미 이 프로그램 창이 떠 있다면 닫고 다시 실행하세요.'
      );
    }
    throw e;
  }
}

// ---------- 목록 페이지 ----------

// 브라우저 안에서 실행: "N명 신청" 문구를 기준으로 체험단 카드를 찾는다.
// (제목에도 "5명 모집"이 들어가므로 모집 문구는 기준으로 쓰지 않는다.)
function findCardsInPage() {
  const re = /[\d,]+\s*명\s*신청/g;
  const skip = new Set(['SCRIPT', 'STYLE', 'NOSCRIPT', 'TEMPLATE']);
  const count = (el) => ((el.textContent || '').match(re) || []).length;
  const out = [];
  const seen = new Set();
  for (const el of document.body.querySelectorAll('*')) {
    if (skip.has(el.tagName) || count(el) !== 1) continue;
    if ([...el.children].some((c) => count(c) === 1)) continue; // 가장 안쪽 요소만
    let card = el;
    while (
      card.parentElement &&
      card.parentElement !== document.body &&
      count(card.parentElement) === 1 &&
      (card.parentElement.innerText || '').length < 400
    ) {
      card = card.parentElement;
    }
    if (seen.has(card)) continue;
    seen.add(card);
    const link = card.closest('a[href]') || card.querySelector('a[href]');
    const lines = (card.innerText || '')
      .split('\n')
      .map((s) => s.trim())
      .filter(Boolean);
    out.push({ href: link ? link.href : '', lines });
  }
  return out;
}

function parseCard(raw) {
  const num = (re) => {
    const line = raw.lines.find((l) => re.test(l));
    return line ? Number(line.match(re)[1].replace(/,/g, '')) : null;
  };
  const meta = /^(D-\d+|D-DAY|오늘\s*마감|마감\s*임박|[\d,]+\s*명\s*(신청|모집))$/i;
  const rest = raw.lines.filter((l) => !meta.test(l));
  const brand = rest[0] || '';
  const titleLines = rest.slice(1);
  const title = titleLines.join(' ') || brand;
  return {
    key: raw.href || `${brand}|${title}`,
    href: raw.href,
    brand,
    title,
    clickText: titleLines[0] || brand,
    applicants: num(/^([\d,]+)\s*명\s*신청$/),
    quota: num(/^([\d,]+)\s*명\s*모집$/),
    dday: raw.lines.find((l) => /^D-/i.test(l)) || '',
  };
}

async function scrollDown(page) {
  await page.mouse.wheel(0, 3000);
  await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
}

async function loadCards(page, cfg) {
  await page
    .getByText(/명\s*신청/)
    .first()
    .waitFor({ timeout: 15000 })
    .catch(() => {});
  const size = page.viewportSize();
  if (size) await page.mouse.move(size.width / 2, size.height / 2);
  const cards = new Map();
  let stable = 0;
  for (let i = 0; i <= cfg.maxScrolls && stable < 2; i++) {
    const before = cards.size;
    for (const raw of await page.evaluate(findCardsInPage)) {
      const card = parseCard(raw);
      if (!cards.has(card.key)) cards.set(card.key, card);
    }
    stable = cards.size === before ? stable + 1 : 0;
    await scrollDown(page);
    await sleep(cfg.scrollWaitMs);
  }
  return [...cards.values()];
}

function verdict(card, cfg, applied) {
  const done = applied[card.key];
  if (done && FINAL_STATUS.has(done.status)) return { target: false, why: STATUS_LABEL[done.status] };
  const text = `${card.brand} ${card.title}`.toLowerCase();
  const hit = (words) => words.find((w) => text.includes(String(w).toLowerCase()));
  const ex = hit(cfg.exclude);
  if (ex) return { target: false, why: `제외 키워드 "${ex}"` };
  if (cfg.include.length && !hit(cfg.include)) return { target: false, why: '포함 키워드 없음' };
  return { target: true, why: '신청 대상' };
}

async function openList(page, cfg) {
  const { listUrl } = readJson(STATE_PATH, {});
  if (!listUrl) throw new Error('체험단 주소가 저장돼 있지 않습니다. 먼저 `npm run setup`을 실행하세요.');
  await page.goto(listUrl, { waitUntil: 'domcontentloaded' });
  if (isLoginUrl(page.url())) throw new NeedLogin();
  const cards = await loadCards(page, cfg);
  if (!cards.length) {
    fs.mkdirSync(DEBUG_DIR, { recursive: true });
    await page.screenshot({ path: path.join(DEBUG_DIR, 'list.png') }).catch(() => {});
    throw new Error(
      '체험단 카드를 하나도 찾지 못했습니다. 로그인이 풀렸거나 페이지 구조가 예상과 다릅니다.\n' +
        `화면 캡처: ${path.join(DEBUG_DIR, 'list.png')}`
    );
  }
  return { listUrl, cards };
}

// ---------- 상세(신청) 페이지 ----------

// 브라우저 안에서 실행: 현재 화면에서 할 일(옵션 선택, 동의 체크, 누를 버튼)을 찾아
// data-ma-id를 붙이고 돌려준다. 실제 클릭은 Playwright가 한다.
function scanApplyPage({ started, autoAgree, preferred, pickFirst, successSrc, forbidSrc }) {
  const success = new RegExp(successSrc);
  const forbid = new RegExp(forbidSrc);
  const visible = (el) => {
    if (!el) return false;
    const r = el.getBoundingClientRect();
    const s = getComputedStyle(el);
    return r.width > 0 && r.height > 0 && s.visibility !== 'hidden' && s.display !== 'none';
  };
  const textOf = (el) =>
    ((el && (el.innerText || el.value || el.getAttribute('aria-label'))) || '').replace(/\s+/g, ' ').trim();
  let seq = 0;
  const mark = (el) => {
    const id = `m${Date.now()}_${seq++}`;
    el.setAttribute('data-ma-id', id);
    return id;
  };
  const prefRank = (t) => {
    const low = t.toLowerCase();
    const tokens = low.split(/[\s/()[\],:]+/);
    const i = preferred.findIndex((p) => low === p.toLowerCase() || tokens.includes(p.toLowerCase()));
    return i < 0 ? Infinity : i;
  };
  const choose = (items) => {
    // items: [{text, ...}] → 선호 옵션, 없으면 유일한 옵션, 없으면 (설정 시) 첫 옵션
    const ranked = items.map((it) => ({ it, r: prefRank(it.text) })).sort((a, b) => a.r - b.r);
    if (ranked.length && ranked[0].r !== Infinity) return ranked[0].it;
    if (items.length === 1 || (pickFirst && items.length)) return items[0];
    return null;
  };

  // 신청 버튼을 누른 뒤에는 떠 있는 팝업 안에서만 찾는다.
  const dialogs = [
    ...document.querySelectorAll(
      '[role="dialog"], dialog[open], [aria-modal="true"], [class*="modal" i], [class*="popup" i], [class*="sheet" i]'
    ),
  ].filter(visible);
  const scope = started && dialogs.length ? dialogs[dialogs.length - 1] : document;

  const actions = [];
  const notes = [];
  let needManual = false;

  if (started) {
    for (const sel of scope.querySelectorAll('select')) {
      if (!visible(sel) || sel.disabled) continue;
      const cur = sel.options[sel.selectedIndex];
      if (cur && cur.value !== '' && !cur.disabled) continue; // 이미 선택됨
      const opts = [...sel.options].filter((o) => !o.disabled && o.value !== '').map((o) => ({ text: o.text, value: o.value }));
      const pick = choose(opts);
      if (pick) actions.push({ kind: 'select', id: mark(sel), value: pick.value, label: pick.text });
      else {
        needManual = true;
        notes.push(`옵션을 고를 수 없음: ${opts.map((o) => o.text).join(', ')}`);
      }
    }

    const labelOf = (input) => input.closest('label') || (input.id && document.querySelector(`label[for="${CSS.escape(input.id)}"]`)) || null;
    const clickTarget = (input) => {
      const label = labelOf(input);
      return visible(label) ? label : visible(input) ? input : null;
    };

    const groups = new Map();
    for (const radio of scope.querySelectorAll('input[type="radio"]')) {
      const target = clickTarget(radio);
      if (!target || radio.disabled) continue;
      const name = radio.name || '(이름 없음)';
      if (!groups.has(name)) groups.set(name, []);
      groups.get(name).push({ radio, target, text: textOf(labelOf(radio)) || radio.value });
    }
    for (const items of groups.values()) {
      if (items.some((it) => it.radio.checked)) continue;
      const pick = choose(items);
      if (pick) actions.push({ kind: 'click', id: mark(pick.target), label: pick.text });
      else {
        needManual = true;
        notes.push(`옵션을 고를 수 없음: ${items.map((it) => it.text).join(', ')}`);
      }
    }

    if (autoAgree) {
      const required = (t) => /동의|확인했|숙지/.test(t) && !/선택\)|\(선택|\[선택|마케팅|광고|수신|전체|모두/.test(t);
      for (const box of scope.querySelectorAll('input[type="checkbox"]')) {
        if (box.checked || box.disabled) continue;
        const target = clickTarget(box);
        const text = textOf(labelOf(box)) || textOf(box.parentElement);
        if (target && required(text)) actions.push({ kind: 'click', id: mark(target), label: text });
      }
      for (const box of scope.querySelectorAll('[role="checkbox"][aria-checked="false"]')) {
        const text = textOf(box) || textOf(box.closest('label'));
        if (visible(box) && required(text)) actions.push({ kind: 'click', id: mark(box), label: text });
      }
    }
  }

  const buttons = [...scope.querySelectorAll('button, a, [role="button"], input[type="submit"], input[type="button"]')]
    .filter(visible)
    .map((el) => ({
      el,
      text: textOf(el),
      disabled: el.disabled === true || el.getAttribute('aria-disabled') === 'true',
      width: el.getBoundingClientRect().width,
    }))
    .filter((b) => b.text && b.text.length <= 20);

  let state = 'open';
  if (buttons.some((b) => /^(체험단\s*)?(신청\s*완료|이미\s*신청.{0,6}|신청\s*취소(하기)?|참여\s*완료)$/.test(b.text))) state = 'already';
  else if (buttons.some((b) => /마감|종료/.test(b.text) && /신청|모집|체험단/.test(b.text))) state = 'closed';

  const isApply = (b) => /신청/.test(b.text) && !/완료|내역|안내|방법|유의|현황|명/.test(b.text) && !forbid.test(b.text);
  const isNext = (b) => /^(확인|동의|다음|제출|제출하기|동의하고 계속)$/.test(b.text) && !forbid.test(b.text);
  const byWidth = (a, b) => b.width - a.width;
  const applyButtons = buttons.filter(isApply).sort(byWidth);
  let button = applyButtons.find((b) => !b.disabled) || null;
  if (!button && started) button = buttons.filter((b) => isNext(b) && !b.disabled).sort(byWidth)[0] || null;
  if (!button && started && applyButtons.length && !actions.length) {
    needManual = true;
    notes.push('신청 버튼이 비활성 상태(필수 입력이 남아 있음)');
  }

  return {
    state,
    actions,
    notes,
    needManual,
    success: success.test(scope.innerText || document.body.innerText || ''),
    button: button ? { id: mark(button.el), text: button.text } : null,
  };
}

async function openCard(page, card, listUrl, cfg) {
  if (card.href) {
    await page.goto(card.href, { waitUntil: 'domcontentloaded' });
    return;
  }
  // 링크가 없는 카드: 목록에서 제목을 찾아 클릭한다.
  await page.goto(listUrl, { waitUntil: 'domcontentloaded' });
  const target = page.getByText(card.clickText, { exact: false }).first();
  for (let i = 0; i < cfg.maxScrolls && !(await target.count()); i++) {
    await scrollDown(page);
    await sleep(cfg.scrollWaitMs);
  }
  await target.click({ timeout: 10000 });
  await page.waitForURL((url) => url.toString() !== listUrl, { timeout: 10000 }).catch(() => {});
}

async function applyOne(page, card, listUrl, cfg, flags, recorder) {
  const success = new RegExp(SUCCESS_SRC);
  const messages = [];
  const onDialog = (d) => {
    messages.push(d.message());
    d.accept().catch(() => {});
  };
  page.on('dialog', onDialog);
  try {
    await openCard(page, card, listUrl, cfg);
    await pause(cfg);
    if (isLoginUrl(page.url())) throw new NeedLogin();

    const scanArgs = {
      autoAgree: cfg.autoAgree,
      preferred: cfg.preferredOptions,
      pickFirst: cfg.pickFirstOption,
      successSrc: SUCCESS_SRC,
      forbidSrc: FORBID_SRC,
    };
    const notes = [];
    let clicks = 0;
    let baseline = false;

    for (let step = 0; step < 8; step++) {
      const r = await page.evaluate(scanApplyPage, { ...scanArgs, started: clicks > 0 });
      if (messages.some((m) => /로그인/.test(m))) throw new NeedLogin();
      if (clicks === 0) {
        if (r.state === 'already') return { status: 'already' };
        if (r.state === 'closed' && !r.button) return { status: 'closed' };
        baseline = r.success;
      } else if (messages.some((m) => success.test(m)) || (r.success && !baseline) || r.state === 'already') {
        return { status: 'applied' };
      } else if (messages.length) {
        notes.push(`사이트 알림: ${messages[messages.length - 1]}`);
        break;
      }
      notes.push(...r.notes);
      if (r.needManual) break;
      if (r.actions.length) {
        if (flags.dryRun) return { status: 'dry-run', note: '옵션·동의 입력 단계 도달' };
        for (const a of r.actions) {
          const el = page.locator(`[data-ma-id="${a.id}"]`);
          if (a.kind === 'select') await el.selectOption(a.value);
          else await el.click({ timeout: 5000 });
          await sleep(300);
        }
        continue;
      }
      if (!r.button) {
        notes.push(clicks ? '다음에 누를 버튼을 찾지 못함' : '신청 버튼을 찾지 못함');
        break;
      }
      if (flags.dryRun) return { status: 'dry-run', note: `"${r.button.text}" 버튼을 누를 차례` };
      await page.locator(`[data-ma-id="${r.button.id}"]`).click({ timeout: 5000 });
      clicks++;
      await pause(cfg);
    }

    const note = [...new Set(notes)].join(' / ') || '신청 완료를 확인하지 못함';
    if (flags.dryRun) return { status: 'dry-run', note };
    if (flags.unattended) {
      fs.mkdirSync(DEBUG_DIR, { recursive: true });
      const shot = path.join(DEBUG_DIR, `fail-${Date.now()}.png`);
      await page.screenshot({ path: shot }).catch(() => {});
      return { status: 'failed', note: `${note} (캡처: ${shot})` };
    }
    console.log(`   ↳ 자동으로 끝내지 못했습니다: ${note}`);
    recorder.start(card.title);
    const answer = await ask('   브라우저에서 직접 신청을 마친 뒤 Enter, 건너뛰려면 s 입력 후 Enter: ');
    recorder.stop();
    return { status: answer.trim().toLowerCase() === 's' ? 'skipped' : 'manual', note };
  } finally {
    page.off('dialog', onDialog);
  }
}

// 수동으로 신청하는 동안 누른 버튼의 종류와 글자(최대 30자)만 debug/flow.jsonl에 남긴다.
// 입력한 값은 기록하지 않는다. 이 기록이 있으면 스크립트를 실제 화면에 맞게 고칠 수 있다.
async function installRecorder(ctx) {
  let current = null;
  await ctx.exposeBinding('__maRec', (source, detail) => {
    if (!current) return;
    let pathname = '';
    try {
      pathname = new URL(source.page.url()).pathname;
    } catch {}
    fs.mkdirSync(DEBUG_DIR, { recursive: true });
    fs.appendFileSync(path.join(DEBUG_DIR, 'flow.jsonl'), JSON.stringify({ card: current, pathname, ...detail }) + '\n');
  });
  await ctx.addInitScript(() => {
    document.addEventListener(
      'click',
      (e) => {
        const el =
          e.target instanceof Element &&
          e.target.closest(
            'button, a, label, select, [role="button"], [role="option"], [role="radio"], [role="checkbox"], input[type="checkbox"], input[type="radio"]'
          );
        if (!el || !window.__maRec) return;
        window.__maRec({
          tag: el.tagName,
          role: el.getAttribute('role') || '',
          type: el.getAttribute('type') || '',
          text: (el.innerText || '').replace(/\s+/g, ' ').trim().slice(0, 30),
          cls: String(el.className || '').slice(0, 80),
        });
      },
      true
    );
  });
  return {
    start: (title) => {
      current = title;
    },
    stop: () => {
      current = null;
    },
  };
}

// ---------- 명령 ----------

async function cmdSetup(cfg) {
  const ctx = await launch(cfg);
  try {
    const page = ctx.pages()[0] || (await ctx.newPage());
    await page.goto(cfg.startUrl, { waitUntil: 'domcontentloaded' }).catch(() => {});
    console.log('열린 브라우저에서 다음을 해 주세요.');
    console.log('  1) 무신사에 로그인');
    console.log('  2) 체험단 목록 화면으로 이동');
    console.log('  3) 원하는 필터(남성, 카테고리 등) 선택');
    await ask('다 됐으면 이 창에서 Enter를 누르세요: ');
    let best = null;
    let bestCount = -1;
    for (const p of ctx.pages()) {
      const n = await p.evaluate(findCardsInPage).then((a) => a.length, () => 0);
      if (n > bestCount) [best, bestCount] = [p, n];
    }
    if (!best || bestCount < 1) {
      console.log('체험단 카드를 찾지 못했습니다. 체험단 목록이 보이는 화면에서 다시 실행해 주세요.');
      process.exitCode = 1;
      return;
    }
    writeJson(STATE_PATH, { listUrl: best.url() });
    console.log(`저장했습니다: ${best.url()}`);
    console.log(`지금 화면에서 체험단 ${bestCount}개를 인식했습니다. 이제 \`npm run list\`로 확인해 보세요.`);
  } finally {
    await ctx.close();
  }
}

function printCards(cards, cfg, applied) {
  for (const card of cards) {
    const v = verdict(card, cfg, applied);
    const stats = [card.dday, card.applicants != null ? `${card.applicants}명 신청` : '', card.quota != null ? `${card.quota}명 모집` : '']
      .filter(Boolean)
      .join(', ');
    console.log(`${v.target ? '●' : '○'} [${card.brand}] ${card.title} (${stats}) → ${v.why}`);
  }
}

async function cmdList(cfg) {
  const ctx = await launch(cfg);
  try {
    const page = ctx.pages()[0] || (await ctx.newPage());
    const { cards } = await openList(page, cfg);
    const applied = readJson(APPLIED_PATH, {});
    printCards(cards, cfg, applied);
    const targets = cards.filter((c) => verdict(c, cfg, applied).target).length;
    console.log(`\n전체 ${cards.length}개 중 신청 대상 ${targets}개 (한 번에 최대 ${cfg.maxApplyPerRun}개 신청)`);
  } finally {
    await ctx.close();
  }
}

async function cmdApply(cfg, flags) {
  const ctx = await launch(cfg);
  try {
    const recorder = await installRecorder(ctx);
    const page = ctx.pages()[0] || (await ctx.newPage());
    const { listUrl, cards } = await openList(page, cfg);
    const applied = readJson(APPLIED_PATH, {});
    const targets = cards.filter((c) => verdict(c, cfg, applied).target).slice(0, cfg.maxApplyPerRun);
    console.log(`전체 ${cards.length}개 중 이번에 ${targets.length}개를 처리합니다.${flags.dryRun ? ' (시험 실행: 실제로 누르지 않음)' : ''}`);
    const tally = {};
    for (const [i, card] of targets.entries()) {
      console.log(`\n(${i + 1}/${targets.length}) [${card.brand}] ${card.title}`);
      let result;
      try {
        result = await applyOne(page, card, listUrl, cfg, flags, recorder);
      } catch (e) {
        if (e instanceof NeedLogin) throw e;
        result = { status: 'failed', note: e.message.split('\n')[0] };
      }
      console.log(`   → ${STATUS_LABEL[result.status]}${result.note ? ` — ${result.note}` : ''}`);
      tally[result.status] = (tally[result.status] || 0) + 1;
      if (result.status !== 'dry-run') {
        applied[card.key] = { brand: card.brand, title: card.title, status: result.status, note: result.note, at: new Date().toISOString() };
        writeJson(APPLIED_PATH, applied);
      }
      await pause(cfg);
    }
    console.log('\n결과: ' + (Object.entries(tally).map(([k, n]) => `${STATUS_LABEL[k]} ${n}`).join(', ') || '처리할 체험단 없음'));
    if (tally.failed) process.exitCode = 2;
  } finally {
    await ctx.close();
  }
}

async function main() {
  const [command, ...rest] = process.argv.slice(2);
  const flags = { unattended: rest.includes('--unattended'), dryRun: rest.includes('--dry-run') };
  const cfg = loadConfig();
  try {
    if (command === 'setup') await cmdSetup(cfg);
    else if (command === 'list') await cmdList(cfg);
    else if (command === 'apply') await cmdApply(cfg, flags);
    else {
      console.log('사용법: node src/musinsa.js <setup|list|apply> [--unattended] [--dry-run]');
      process.exitCode = 1;
    }
  } catch (e) {
    if (e instanceof NeedLogin) console.error('로그인이 필요합니다. `npm run setup`으로 다시 로그인해 주세요.');
    else console.error(e.message);
    process.exitCode = 1;
  }
}

main();
