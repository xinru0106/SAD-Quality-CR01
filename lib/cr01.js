// CR-01「對策確認與退回」共用規則（期末報告〈9.3〉BR-01～BR-06、〈10〉）
// 責任期間、流轉事件、送審輪次與確認逾期的計算都集中在這裡。

const { daysBetween } = require('./rules');
const { fail, text } = require('./validate');

// 可以修改、指派／改派、登錄對策、提報不成立的狀態；兩類待確認期間鎖定（BR-04）
const WORKING_STATUSES = ['待處理', '處理中'];
const REVIEW_STATUSES = ['待確認', '不成立待確認'];

// 〈10.1〉資料庫存的值 → 畫面顯示名稱
function displayStatus(issue) {
  if (issue.legacy_terminal) return issue.status === '已結案' ? '舊制已結案' : '舊制不成立';
  if (issue.status === '不成立') return '已判定不成立';
  return issue.status;
}

// 必填文字，長度 1–max
function required(value, label, max) {
  const v = text(value);
  if (!v) fail(`請輸入${label}`);
  if (v.length > max) fail(`${label}不可超過 ${max} 字`);
  return v;
}

// 選填文字，長度 0–max，空白存 NULL
function optional(value, label, max) {
  const v = text(value);
  if (v.length > max) fail(`${label}不可超過 ${max} 字`);
  return v || null;
}

function openAssignment(db, issueId) {
  return db.prepare('SELECT * FROM issue_assignments WHERE issue_id = ? AND ended_at IS NULL').get(issueId) || null;
}

function pendingSubmission(db, issueId) {
  return db.prepare("SELECT * FROM issue_submissions WHERE issue_id = ? AND decision = '待複核'").get(issueId) || null;
}

function nextRound(db, issueId) {
  return db.prepare('SELECT COALESCE(MAX(round_no), 0) + 1 AS n FROM issue_submissions WHERE issue_id = ?').get(issueId).n;
}

// BR-05：每個流轉動作各一筆。stay_days＝本事件日減前一事件日，首筆為 NULL
function addEvent(db, e) {
  const prev = db.prepare('SELECT event_no, occurred_at FROM issue_events WHERE issue_id = ? ORDER BY event_no DESC LIMIT 1')
    .get(e.issueId);
  const eventNo = prev ? prev.event_no + 1 : 1;
  const stay = prev ? Math.max(0, daysBetween(prev.occurred_at.slice(0, 10), e.time.slice(0, 10))) : null;
  db.prepare(`
    INSERT INTO issue_events (issue_id, event_no, action, assignment_id, submission_id, from_dept_id, to_dept_id,
                              actor_id, occurred_at, stay_days, reason)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(e.issueId, eventNo, e.action, e.assignmentId || null, e.submissionId || null, e.fromDept || null,
    e.toDept || null, e.actorId, e.time, stay, e.reason);
  return eventNo;
}

// ---------- 工廠行事曆與確認逾期（BR-03） ----------

// 廠休日（週六、週日以外不上班的日子）。由資訊維護人員每年更新（〈13.4〉〈15.2〉）
const FACTORY_HOLIDAYS = new Set([
  '2026-10-09', '2026-10-10', '2026-10-26', '2026-12-25',
  '2027-01-01', '2027-02-05', '2027-02-08', '2027-02-09', '2027-02-10', '2027-02-11', '2027-02-12',
]);

function addDays(date, n) {
  const [y, m, d] = date.split('-').map(Number);
  const t = new Date(Date.UTC(y, m - 1, d + n));
  return t.toISOString().slice(0, 10);
}

function isWorkday(date) {
  const [y, m, d] = date.split('-').map(Number);
  const dow = new Date(Date.UTC(y, m - 1, d)).getUTCDay();
  return dow !== 0 && dow !== 6 && !FACTORY_HOLIDAYS.has(date);
}

// 送出次日起，到 today 前一天為止「已過完」的工作日數
function workdaysCompleted(submittedDate, todayDate) {
  let n = 0;
  for (let day = addDays(submittedDate, 1); day < todayDate; day = addDays(day, 1)) {
    if (isWorkday(day)) n += 1;
  }
  return n;
}

// 兩條件同時成立才標示「確認逾期」：已超過預計確認日，且自送出次日起累計滿 3 個工作日仍待確認
function isOverdue(sub, todayDate) {
  if (!sub || sub.kind !== '對策' || sub.decision !== '待複核' || !sub.review_due_date) return false;
  return todayDate > sub.review_due_date && workdaysCompleted(sub.submitted_at.slice(0, 10), todayDate) >= 3;
}

module.exports = {
  WORKING_STATUSES, REVIEW_STATUSES, displayStatus, required, optional,
  openAssignment, pendingSubmission, nextRound, addEvent,
  addDays, isWorkday, workdaysCompleted, isOverdue,
};
