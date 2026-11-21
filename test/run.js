'use strict';

// 모의 체험단 페이지(test/mock)를 상대로 스크립트 전체 흐름을 검증한다.
// 실제 무신사 화면에 대한 검증은 아니다.

const assert = require('assert');
const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');

const MOCK = path.join(__dirname, 'mock');
const SCRIPT = path.join(__dirname, '..', 'src', 'musinsa.js');

function startServer(log) {
  const server = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://localhost');
    if (url.pathname === '/submit' || url.pathname === '/buy') {
      log.push({ type: url.pathname.slice(1), ...Object.fromEntries(url.searchParams) });
      return res.end('ok');
    }
    const file = path.join(MOCK, path.basename(url.pathname));
    if (!fs.existsSync(file)) return res.writeHead(404).end();
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end(fs.readFileSync(file));
  });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(server)));
}

function run(home, args, input = '') {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [SCRIPT, ...args], { env: { ...process.env, MUSINSA_HOME: home } });
    child.stdin.end(input);
    let out = '';
    child.stdout.on('data', (d) => (out += d));
    child.stderr.on('data', (d) => (out += d));
    child.on('close', (code) => resolve({ code, out }));
  });
}

(async () => {
  const log = [];
  const server = await startServer(log);
  const base = `http://127.0.0.1:${server.address().port}`;
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'musinsa-test-'));
  fs.mkdirSync(path.join(home, 'data'));
  fs.writeFileSync(
    path.join(home, 'config.json'),
    JSON.stringify({
      startUrl: `${base}/list.html`,
      browserChannel: process.env.TEST_CHANNEL || '',
      headless: true,
      exclude: ['목걸이'],
      preferredOptions: ['L', 'FREE'],
      delayMs: [50, 100],
      scrollWaitMs: 300,
    })
  );

  try {
    const noSetup = await run(home, ['list']);
    assert.match(noSetup.out, /npm run setup/, 'setup 전에는 안내 문구가 나와야 함');
    const setup = await run(home, ['setup'], '\n');
    assert.strictEqual(setup.code, 0, setup.out);
    assert.strictEqual(JSON.parse(fs.readFileSync(path.join(home, 'data', 'state.json'), 'utf8')).listUrl, `${base}/list.html`);

    const listed = await run(home, ['list']);
    console.log(listed.out);
    assert.strictEqual(listed.code, 0, 'list 명령 실패');
    assert.match(listed.out, /전체 8개 중 신청 대상 6개/);
    assert.match(listed.out, /\[낫유즈얼\] 낫유즈얼 베이직 워싱 와이드 데님 팬츠 체험단 5명 모집 \(D-4, 5642명 신청, 5명 모집\)/);

    const dry = await run(home, ['apply', '--dry-run']);
    assert.strictEqual(log.length, 0, '시험 실행에서는 아무것도 제출하면 안 됨');
    assert.match(dry.out, /"체험단 신청하기" 버튼을 누를 차례/);

    const applied = await run(home, ['apply', '--unattended']);
    console.log(applied.out);
    const status = {};
    for (const [key, v] of Object.entries(JSON.parse(fs.readFileSync(path.join(home, 'data', 'applied.json'), 'utf8')))) {
      status[v.title.match(/팬츠|크림|집업|링|볼캡|트러커/)[0]] = v.status;
      assert.ok(key);
    }
    assert.deepStrictEqual(status, { 팬츠: 'applied', 크림: 'already', 집업: 'applied', 링: 'failed', 볼캡: 'applied', 트러커: 'applied' });
    assert.strictEqual(applied.code, 2, '실패 건이 있으면 종료 코드 2');

    const submits = log.filter((e) => e.type === 'submit').sort((a, b) => a.id - b.id);
    assert.deepStrictEqual(submits, [
      { type: 'submit', id: '1', size: 'l', marketing: 'false' }, // 선호 사이즈 L, 선택 동의는 체크 안 함
      { type: 'submit', id: '5' },
      { type: 'submit', id: '7', size: 'l' },
      { type: 'submit', id: '8' },
    ]);
    assert.ok(!log.some((e) => e.type === 'buy'), '구매·취소 버튼을 누르면 안 됨');

    const again = await run(home, ['apply', '--unattended']);
    assert.match(again.out, /이번에 1개를 처리합니다/, '실패한 건만 재시도');
    assert.strictEqual(log.filter((e) => e.type === 'submit').length, 4, '중복 신청 금지');

    // 사람이 지켜보는 모드: 자동으로 못 끝낸 건은 물어보고, s를 입력하면 건너뛴다.
    const attended = await run(home, ['apply'], 's\n');
    assert.match(attended.out, /자동으로 끝내지 못했습니다/);
    const final = JSON.parse(fs.readFileSync(path.join(home, 'data', 'applied.json'), 'utf8'));
    assert.ok(Object.values(final).some((v) => /링/.test(v.title) && v.status === 'skipped'));

    console.log('모든 검증 통과');
  } finally {
    server.close();
    fs.rmSync(home, { recursive: true, force: true });
  }
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
