// 期末報告〈12.2〉測試案例 TC-01～TC-10 的自動測試
// 用法：node tests/run-tests.js
// 會把 db/database-before-cr01.db（改版前的種子資料）複製到暫存資料夾、執行 CR-01 資料轉換，
// 再用這份副本啟動一個測試用的 server，不會動到 database.db。

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { DatabaseSync } = require('node:sqlite');

const ROOT = path.join(__dirname, '..');
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'sad-quality-test-'));
const DB = path.join(TMP, 'test.db');
const PORT = 8099;
const BASE = `http://127.0.0.1:${PORT}`;
const PASSWORD = 'qc1234'; // 種子資料的測試密碼（scripts/create-db.js）

// 種子資料的單號與帳號
const ID = { 'QI-2609-001': 1, 'QI-2610-002': 6, 'QI-2610-003': 7, 'QI-2610-004': 8, 'QI-2610-007': 11, 'QI-2611-001': 14, 'QI-2611-002': 15, 'QI-2611-003': 16 };
const DEPT = { 製造一課: 1, 模具課: 3, 採購課: 5 };
const USERS = { 課長: 'E6001', 副課長: 'E6002', 品管吳: 'E6101' };

let passed = 0;
let failed = 0;
const results = [];
let current = null;

function check(cond, text) {
  current.steps.push((cond ? '  ✓ ' : '  ✗ ') + text);
  if (!cond) current.ok = false;
}

async function tc(no, title, fn) {
  current = { no, title, ok: true, steps: [] };
  try {
    await fn();
  } catch (e) {
    current.ok = false;
    current.steps.push('  ✗ 例外：' + e.message);
  }
  results.push(current);
  if (current.ok) passed += 1; else failed += 1;
  console.log(`${current.ok ? 'PASS' : 'FAIL'} ${no} ${title}`);
  for (const s of current.steps) console.log(s);
}

// 每個帳號一個 session
const cookies = {};
async function login(who) {
  const res = await fetch(BASE + '/api/login', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ emp_no: USERS[who], password: PASSWORD }),
  });
  if (!res.ok) throw new Error('登入失敗：' + who);
  cookies[who] = res.headers.get('set-cookie').split(';')[0];
}

async function call(who, method, url, body) {
  const res = await fetch(BASE + url, {
    method, headers: { 'Content-Type': 'application/json', Cookie: cookies[who] },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const data = await res.json().catch(() => ({}));
  return { status: res.status, ok: res.ok, ...data };
}

const detail = (who, no) => call(who, 'GET', `/api/issues/${ID[no]}`);
const sql = (q, ...a) => new DatabaseSync(DB).prepare(q).all(...a);

async function main() {
  fs.copyFileSync(path.join(ROOT, 'db', 'database-before-cr01.db'), DB);
  // 〈14〉資料轉換
  const { migrate } = require('../scripts/migrate-cr01');
  const { openDatabase } = require('../lib/db');
  const conn = openDatabase(DB);
  const m = migrate(conn);
  conn.close();

  const server = spawn(process.execPath, ['server.js'], {
    cwd: ROOT, env: { ...process.env, QUALITY_DB: DB, PORT: String(PORT), HOST: '127.0.0.1' }, stdio: 'pipe',
  });
  await new Promise((resolve, reject) => {
    server.stdout.on('data', (d) => { if (String(d).includes('已啟動')) resolve(); });
    server.on('exit', () => reject(new Error('server 沒有啟動')));
  });

  try {
    for (const who of Object.keys(USERS)) await login(who);

    await tc('TC-10', 'CR-01-06 資料轉換：舊制標示、舊版末次指派', async () => {
      check(m.same && m.counts.submissions === 0 && m.counts.events === 0, '轉換前後四種狀態筆數一致，送審版本與流轉事件起始為 0');
      const a = await detail('品管吳', 'QI-2610-002');
      check(a.issue.display_status === '舊制已結案' && a.issue.legacy_terminal === 1, 'QI-2610-002 顯示「舊制已結案」');
      const e = await call('品管吳', 'PUT', `/api/issues/${ID['QI-2610-002']}`, {});
      check(!e.ok, 'QI-2610-002 唯讀，修改被擋：' + e.error);
      const b = await detail('品管吳', 'QI-2610-003');
      const open = b.assignments.filter((x) => !x.ended_at);
      check(open.length === 1 && open[0].source === '舊版末次指派' && open[0].dept_name === '採購課'
        && open[0].assigned_at.startsWith('2026-10-15'), 'QI-2610-003 有一筆進行中的「舊版末次指派」（採購課，10-15 起）');
      check(b.events.length === 0, 'QI-2610-003 前手不補造事件（未記錄）');
      const c = await detail('品管吳', 'QI-2610-004');
      check(c.issue.display_status === '舊制不成立', 'QI-2610-004 顯示「舊制不成立」');
      const r = await call('品管吳', 'POST', `/api/issues/${ID['QI-2610-004']}/report-invalid`, { invalid_reason: 'x' });
      check(!r.ok, 'QI-2610-004 不能再提報：' + r.error);
    });

    await tc('TC-01', 'CR-01-01 送出對策後轉「待確認」，不能直接結案', async () => {
      const no = 'QI-2610-007';
      const r = await call('品管吳', 'POST', `/api/issues/${ID[no]}/submit`, {
        temporary_action: '全數挑選，70 件流痕品隔離', long_term_action: '調整模溫與射速，修正流道', review_days: 3,
      });
      check(r.ok, '送出確認成功：' + r.message);
      const d = await detail('品管吳', no);
      check(d.issue.issue_no === no && d.issue.status === '待確認', '單號不變，狀態為「待確認」');
      const list = await call('品管吳', 'GET', '/api/issues/open');
      check(list.rows.some((x) => x.issue_no === no && x.status === '待確認'), '未結案清單顯示待確認');
      const c = await call('品管吳', 'PUT', `/api/issues/${ID[no]}/close`, { resolution: 'x' });
      check(!c.ok, '直接結案被擋：' + c.error);
    });

    await tc('TC-02', 'CR-01-01 品管與送審人本人都不能確認', async () => {
      const r1 = await call('品管吳', 'POST', `/api/issues/${ID['QI-2610-007']}/review`, { round_no: 1, decision: '確認', review_note: 'ok' });
      check(r1.status === 403, '品管人員確認被擋（403）：' + r1.error);
      // 主管自己送審，再自己確認
      const no = 'QI-2610-003';
      await call('副課長', 'POST', `/api/issues/${ID[no]}/submit`, { temporary_action: '黑點品全檢挑出', long_term_action: '要求供應商改善料粒清潔度', review_days: 3 });
      const r2 = await call('副課長', 'POST', `/api/issues/${ID[no]}/review`, { round_no: 1, decision: '確認', review_note: '自己確認' });
      check(!r2.ok, '同一帳號複核被擋：' + r2.error);
      check((await detail('副課長', no)).issue.status === '待確認', '狀態維持「待確認」');
    });

    await tc('TC-03', 'CR-01-01 品保課主管（非送審人）確認有效並結案', async () => {
      const no = 'QI-2610-007';
      const empty = await call('課長', 'POST', `/api/issues/${ID[no]}/review`, { round_no: 1, decision: '確認', review_note: '' });
      check(!empty.ok, '確認依據空白被擋：' + empty.error);
      const r = await call('課長', 'POST', `/api/issues/${ID[no]}/review`, { round_no: 1, decision: '確認', review_note: '連續 3 批首件與巡檢無流痕' });
      check(r.ok, r.message || r.error);
      const d = await detail('課長', no);
      check(d.issue.status === '已結案' && d.issue.closed_by_name === '鄭雅婷', '狀態「已結案」，記錄複核人');
      const s = d.submissions[0];
      check(s.decision === '確認' && s.review_note && s.reviewed_at, '送審輪次記錄複核人、時間與依據');
      check(d.assignments.every((a) => a.ended_at) && d.assignments.at(-1).end_reason === '已結案', '結束該責任期間');
      check(d.events.at(-1).action === '確認結案', '新增「確認結案」事件');
    });

    await tc('TC-04', 'CR-01-02 退回重新處理，保留第 1 輪對策與原因', async () => {
      const no = 'QI-2610-003';
      const empty = await call('課長', 'POST', `/api/issues/${ID[no]}/review`, { round_no: 1, decision: '退回', review_note: '' });
      check(!empty.ok, '退回原因空白被擋：' + empty.error);
      const r = await call('課長', 'POST', `/api/issues/${ID[no]}/review`, { round_no: 1, decision: '退回', review_note: '改善後仍有不良品' });
      check(r.ok, r.message || r.error);
      let d = await detail('品管吳', no);
      check(d.issue.issue_no === no && d.issue.status === '處理中', '原單號不變，狀態退回「處理中」');
      check(d.assignments.filter((a) => !a.ended_at).length === 1, '退回不增加責任手數');
      await call('品管吳', 'POST', `/api/issues/${ID[no]}/submit`, { temporary_action: '改用新批料粒並全檢', long_term_action: '進料檢驗加驗黑點', review_days: 5 });
      d = await detail('品管吳', no);
      const [r1, r2] = d.submissions;
      check(d.submissions.length === 2 && r1.decision === '退回' && r1.review_note === '改善後仍有不良品'
        && r1.temporary_action === '黑點品全檢挑出', '第 1 輪對策與退回原因完整保留');
      check(r2.round_no === 2 && r2.decision === '待複核', '重新送出建立第 2 輪，不覆蓋第 1 輪');
    });

    await tc('TC-05', 'CR-01-03 指派製造一課後改派採購課，一手一筆', async () => {
      const no = 'QI-2611-002';
      await call('品管吳', 'PUT', `/api/issues/${ID[no]}/assign`, { dept_id: DEPT.製造一課 });
      const r = await call('品管吳', 'PUT', `/api/issues/${ID[no]}/assign`, {
        dept_id: DEPT.採購課, transfer_reason: '疑似原料異常', work_summary: '已檢查機台與模具，未發現異常',
      });
      check(r.ok, r.message || r.error);
      const d = await detail('品管吳', no);
      const [h1, h2] = d.assignments;
      check(d.assignments.length === 2 && h1.dept_name === '製造一課' && h2.dept_name === '採購課', '責任期間有第 1 手製造一課、第 2 手採購課');
      check(h1.ended_at && h1.end_reason === '改派' && h1.transfer_reason === '疑似原料異常' && h1.work_summary, '第 1 手保留結束時間、改派原因與前手摘要，不被覆蓋');
      const ev = d.events.map((e) => e.action).join('、');
      check(ev === '指派、改派', '流轉事件依序留痕：' + ev);
      const last = d.events[1];
      check(last.from_dept_name === '製造一課' && last.to_dept_name === '採購課' && last.stay_days === 0 && last.actor_name === '吳承翰',
        '事件含前後單位、操作人、時間與停留天數');
    });

    await tc('TC-06', 'CR-01-04 只填暫時對策只能存草稿', async () => {
      const no = 'QI-2611-002';
      const r = await call('品管吳', 'PUT', `/api/issues/${ID[no]}/draft`, { temporary_action: '全數挑選', long_term_action: '' });
      check(r.ok, '儲存草稿成功：' + r.message);
      const d = await detail('品管吳', no);
      check(d.issue.status === '處理中' && d.issue.draft_temporary === '全數挑選', '狀態維持「處理中」，草稿已存');
      const s = await call('品管吳', 'POST', `/api/issues/${ID[no]}/submit`, { temporary_action: '全數挑選', long_term_action: '', review_days: 3 });
      check(!s.ok, '缺長期對策不能送審：' + s.error);
      const s2 = await call('品管吳', 'POST', `/api/issues/${ID[no]}/submit`, { temporary_action: '全數挑選', long_term_action: '換料', review_days: 15 });
      check(!s2.ok, '期限超過 14 天不能送審：' + s2.error);
    });

    await tc('TC-07', 'CR-01-05 超過預計確認日且滿 3 個工作天才標示確認逾期', async () => {
      const { isOverdue } = require('../lib/cr01');
      const sub = (submitted, due) => ({ kind: '對策', decision: '待複核', submitted_at: submitted + ' 09:00:00', review_due_date: due });
      // 報告〈9.3〉的例子：週一送出、預計週三確認
      check(!isOverdue(sub('2026-11-30', '2026-12-02'), '2026-12-03'), '週四：已過期限但工作日未滿 3 天，不標示');
      check(isOverdue(sub('2026-11-30', '2026-12-02'), '2026-12-04'), '週五：兩條件都成立，標示逾期');
      check(!isOverdue(sub('2026-12-11', '2026-12-12'), '2026-12-16'), '跨週末：12/11 週五送出，12/16 只過完 2 個工作日，不標示');
      check(!isOverdue(sub('2026-12-22', '2026-12-23'), '2026-12-28'), '遇廠休日 12/25：12/28 只過完 2 個工作日，不標示');
      // 實際送一張單，把送審時間往前調來模擬時間經過
      const no = 'QI-2611-002';
      await call('品管吳', 'POST', `/api/issues/${ID[no]}/submit`, { temporary_action: '全數挑選', long_term_action: '更換供應商批號', review_days: 1 });
      new DatabaseSync(DB).prepare(`UPDATE issue_submissions SET submitted_at = datetime(submitted_at, '-12 days'),
        review_due_date = date(review_due_date, '-12 days') WHERE issue_id = ? AND decision = '待複核'`).run(ID[no]);
      const list = await call('品管吳', 'GET', '/api/issues/open');
      const row = list.rows.find((x) => x.issue_no === no);
      check(row.overdue === true && list.summary.overdue >= 1, '未結案清單標示「確認逾期」，件數 ' + list.summary.overdue);
      const other = list.rows.find((x) => x.issue_no === 'QI-2610-003');
      check(other.status === '待確認' && other.overdue === false, '剛送出的 QI-2610-003 不誤判逾期');
    });

    await tc('TC-08', 'CR-01-06 提報不成立由主管覆核；舊單唯讀', async () => {
      const no = 'QI-2611-003';
      const r = await call('品管吳', 'POST', `/api/issues/${ID[no]}/report-invalid`, { invalid_reason: '符合品質規格' });
      check(r.ok && (await detail('品管吳', no)).issue.status === '不成立待確認', '送出後狀態為「不成立待確認」');
      await call('課長', 'POST', `/api/issues/${ID[no]}/review`, { round_no: 1, decision: '退回', review_note: '請附量測數據' });
      check((await detail('品管吳', no)).issue.status === '待處理', '退回補正恢復提報前狀態「待處理」');
      await call('品管吳', 'POST', `/api/issues/${ID[no]}/report-invalid`, { invalid_reason: '複量 5 件間隙皆在公差內' });
      const ok = await call('課長', 'POST', `/api/issues/${ID[no]}/review`, { round_no: 2, decision: '確認', review_note: '量測紀錄確認符合規格' });
      const d = await detail('品管吳', no);
      check(ok.ok && d.issue.display_status === '已判定不成立', '主管確認後顯示「已判定不成立」');
      check(d.events.map((e) => e.action).join('、') === '提報不成立、退回不成立、提報不成立、確認不成立', '每個動作都留下事件');
      const old = await detail('品管吳', 'QI-2609-001');
      const e = await call('品管吳', 'PUT', `/api/issues/${ID['QI-2609-001']}/assign`, { dept_id: 1 });
      check(old.issue.display_status === '舊制已結案' && !e.ok, '改版前已結案的 QI-2609-001 顯示「舊制已結案」且唯讀');
      const stat = sql("SELECT COUNT(*) AS n FROM issue_submissions s JOIN issues i ON i.id = s.issue_id WHERE i.legacy_terminal = 1 AND s.decision = '確認'")[0].n;
      check(stat === 0, '舊單不計入新制確認統計');
    });

    await tc('TC-09', 'CR-01-03（BR-04）改派要填原因；待確認期間不能改派', async () => {
      const no = 'QI-2611-001';
      const r1 = await call('品管吳', 'PUT', `/api/issues/${ID[no]}/assign`, { dept_id: DEPT.製造一課, transfer_reason: '', work_summary: '' });
      check(!r1.ok, '步驟 1：原因留空被擋：' + r1.error);
      const r2 = await call('品管吳', 'PUT', `/api/issues/${ID[no]}/assign`, {
        dept_id: DEPT.製造一課, transfer_reason: '模具檢查正常，改查射出參數', work_summary: '模具課已拋光分模面',
      });
      const d = await detail('品管吳', no);
      check(r2.ok && d.assignments[0].ended_at && d.assignments[0].end_reason === '改派', '步驟 2：成功，前一手責任期間結束');
      await call('品管吳', 'POST', `/api/issues/${ID[no]}/submit`, { temporary_action: '修邊後出貨', long_term_action: '修模並調整保壓', review_days: 3 });
      const r3 = await call('品管吳', 'PUT', `/api/issues/${ID[no]}/assign`, { dept_id: DEPT.模具課, transfer_reason: 'x', work_summary: 'x' });
      check(!r3.ok && (await detail('品管吳', no)).issue.status === '待確認', '步驟 3：待確認期間改派被擋：' + r3.error);
    });

    await tc('NFR-C01', '同一交易：寫入失敗時整筆取消', async () => {
      const before = sql('SELECT COUNT(*) AS n FROM issue_events')[0].n;
      const r = await call('品管吳', 'PUT', `/api/issues/${ID['QI-2611-001']}/assign`, { dept_id: 999 });
      const after = sql('SELECT COUNT(*) AS n FROM issue_events')[0].n;
      check(!r.ok && before === after, '失敗的操作不留下半筆事件');
    });
  } finally {
    server.kill();
  }

  console.log(`\n結果：通過 ${passed}、失敗 ${failed}`);
  fs.writeFileSync(path.join(ROOT, 'tests', 'last-result.txt'),
    results.map((r) => `${r.ok ? 'PASS' : 'FAIL'} ${r.no} ${r.title}\n${r.steps.join('\n')}`).join('\n') + `\n\n結果：通過 ${passed}、失敗 ${failed}\n`);
  process.exitCode = failed ? 1 : 0;
}

main().catch((e) => { console.error(e); process.exitCode = 1; });
