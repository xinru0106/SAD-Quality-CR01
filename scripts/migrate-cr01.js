// CR-01 資料轉換（期末報告〈14〉資料轉換規則、〈14.1〉轉換核對）
// 用法：node scripts/migrate-cr01.js            轉換 database.db
//       QUALITY_DB=副本.db node scripts/migrate-cr01.js   轉換指定的副本
// 已轉換過的資料庫會拒絕再轉一次。轉換前請先備份（〈15〉回復原則）。

const fs = require('node:fs');
const path = require('node:path');
const { DB_PATH, openDatabase } = require('../lib/db');

function migrate(db) {
  const cols = db.prepare("SELECT name FROM pragma_table_info('issues')").all().map((c) => c.name);
  if (cols.includes('legacy_terminal')) throw new Error('這個資料庫已經轉換過 CR-01，不會重複轉換。');

  // 轉換前的筆數，給〈14.1〉核對用
  const before = db.prepare('SELECT status, COUNT(*) AS n FROM issues GROUP BY status').all();

  db.exec('BEGIN IMMEDIATE');
  try {
    db.exec(fs.readFileSync(path.join(__dirname, '..', 'db', 'cr01.sql'), 'utf8'));

    // 舊制已結案、舊制不成立：保留原文、操作者、時間與最近指派摘要，標記唯讀
    db.exec("UPDATE issues SET legacy_terminal = 1 WHERE status IN ('已結案', '不成立')");

    // 處理中：以既有 dept_id、assigned_by、assigned_at 建立一筆未結束的「舊版末次指派」
    // 前手無法重建，維持「未記錄」，不補造流轉事件
    const working = db.prepare("SELECT id, issue_no, dept_id, assigned_by, assigned_at FROM issues WHERE status = '處理中'").all();
    const insert = db.prepare(`
      INSERT INTO issue_assignments (issue_id, dept_id, assigned_by, assigned_at, source)
      VALUES (?, ?, ?, ?, '舊版末次指派')`);
    const manual = [];
    for (const i of working) {
      if (!i.dept_id) { manual.push(i.issue_no); continue; } // 無有效責任單位：列入人工核對
      insert.run(i.id, i.dept_id, i.assigned_by, i.assigned_at);
    }
    db.exec('COMMIT');

    // 〈14.1〉核對
    const after = db.prepare('SELECT status, COUNT(*) AS n FROM issues GROUP BY status').all();
    const same = JSON.stringify(before) === JSON.stringify(after);
    const counts = db.prepare(`SELECT
        (SELECT COUNT(*) FROM issues WHERE status IN ('待確認', '不成立待確認')) AS pending_review,
        (SELECT COUNT(*) FROM issue_submissions) AS submissions,
        (SELECT COUNT(*) FROM issue_events) AS events,
        (SELECT COUNT(*) FROM issue_assignments WHERE ended_at IS NULL) AS open_assignments,
        (SELECT COUNT(*) FROM issues WHERE legacy_terminal = 1) AS legacy`).get();
    return { before, after, same, counts, working: working.length, manual };
  } catch (e) {
    db.exec('ROLLBACK');
    throw e;
  }
}

if (require.main === module) {
  if (!fs.existsSync(DB_PATH)) {
    console.error('找不到資料庫檔：' + DB_PATH);
    process.exit(1);
  }
  try {
    const r = migrate(openDatabase(DB_PATH));
    console.log('CR-01 資料轉換完成：' + DB_PATH);
    console.log('原四種狀態筆數（轉換前 → 轉換後）：' + JSON.stringify(r.before) + ' → ' + JSON.stringify(r.after) + (r.same ? '　一致' : '　★不一致'));
    console.log(`待確認＋不成立待確認：${r.counts.pending_review}、送審版本：${r.counts.submissions}、流轉事件：${r.counts.events}（起始皆應為 0）`);
    console.log(`處理中單 ${r.working} 張，建立進行中指派 ${r.counts.open_assignments} 筆；舊制終止單 ${r.counts.legacy} 張`);
    if (r.manual.length) console.log('需人工核對（處理中但無責任單位）：' + r.manual.join('、'));
  } catch (e) {
    console.error(e.message);
    process.exit(1);
  }
}

module.exports = { migrate };
