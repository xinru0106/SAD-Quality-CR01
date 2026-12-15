// FR-OPEN, FR-ISS, FR-QRY: open list, register, edit, assign, search.
// CR-01 (report 9.1 FR-C01..C06): drafts, submit for confirmation, manager review, history.
// Any QC staff member may act on any issue, not only the one who registered it.

const { getDb, transaction, now, today } = require('../lib/db');
const { ISSUE_SELECT, withDays, getIssue, nextIssueNo, checkIssueFields, daysBetween } = require('../lib/rules');
const { STATUSES, OPEN_STATUSES, ROLE_MANAGER, text, fail, toId, isDate } = require('../lib/validate');
const cr = require('../lib/cr01');
const { displayStatus, isOverdue } = cr;

function allDepartments(db) {
  return db.prepare('SELECT id, name, contact, ext, is_active FROM departments ORDER BY id').all();
}

function allDefectTypes(db) {
  return db.prepare('SELECT id, name, is_active FROM defect_types ORDER BY id').all();
}

// ---------- UI-02 open list (FR-OPEN-01..03; CR-01: FR-C05) ----------

// Pending submission of each open issue, with the overdue flag (BR-03)
function attachReview(db, rows) {
  const t = today();
  const sub = db.prepare("SELECT * FROM issue_submissions WHERE issue_id = ? AND decision = '待複核'");
  return rows.map((i) => {
    const s = sub.get(i.id) || null;
    return {
      ...i,
      display_status: displayStatus(i),
      review_kind: s ? s.kind : null,
      review_due_date: s ? s.review_due_date : null,
      overdue: isOverdue(s, t),
    };
  });
}

function openList({ query }) {
  const db = getDb();
  const where = [`i.status IN (${OPEN_STATUSES.map(() => '?').join(', ')})`];
  const args = [...OPEN_STATUSES];
  const status = text(query.get('status'));
  if (OPEN_STATUSES.includes(status)) { where.push('i.status = ?'); args.push(status); }
  const deptId = toId(query.get('dept_id'));
  if (deptId) { where.push('i.dept_id = ?'); args.push(deptId); }
  const typeId = toId(query.get('defect_type_id'));
  if (typeId) { where.push('i.defect_type_id = ?'); args.push(typeId); }

  let rows = attachReview(db, db.prepare(`${ISSUE_SELECT} WHERE ${where.join(' AND ')} ORDER BY i.found_at, i.id`)
    .all(...args).map(withDays));
  if (status === '確認逾期') rows = rows.filter((r) => r.overdue);
  // The summary ignores the filters
  const summary = db.prepare(`
    SELECT SUM(status = '待處理') AS pending, SUM(status = '處理中') AS working,
           SUM(status = '待確認') AS reviewing, SUM(status = '不成立待確認') AS invalid_reviewing FROM issues
  `).get();
  const overdue = attachReview(db, db.prepare(`${ISSUE_SELECT} WHERE i.status = '待確認'`).all()).filter((r) => r.overdue).length;
  return {
    rows,
    summary: {
      pending: summary.pending || 0, working: summary.working || 0,
      reviewing: summary.reviewing || 0, invalid_reviewing: summary.invalid_reviewing || 0, overdue,
    },
    departments: allDepartments(db),
    defect_types: allDefectTypes(db),
  };
}

// ---------- UI-03 register (FR-ISS-01, 02) ----------

// Choices for the register form: active products and defect types only
function newForm() {
  const db = getDb();
  return {
    now: now().slice(0, 16),
    products: db.prepare('SELECT id, part_no, name FROM products WHERE is_active = 1 ORDER BY part_no').all(),
    defect_types: db.prepare('SELECT id, name FROM defect_types WHERE is_active = 1 ORDER BY id').all(),
  };
}

function createIssue({ body, user }) {
  const created = transaction((db) => {
    const t = now();
    const f = checkIssueFields(db, body, null, t);
    const issueNo = nextIssueNo(db);
    const result = db.prepare(`
      INSERT INTO issues (issue_no, found_at, reporter, line, station, product_id, lot_no, defect_type_id,
                          description, qty, status, created_by, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, '待處理', ?, ?)
    `).run(issueNo, f.found_at, f.reporter, f.line, f.station, f.product_id, f.lot_no, f.defect_type_id,
      f.description, f.qty, user.id, t);
    return { id: Number(result.lastInsertRowid), issueNo };
  });
  return { id: created.id, message: `已登記異常單 ${created.issueNo}` };
}

// ---------- UI-04 search (FR-QRY-01) ----------

function searchIssues({ query }) {
  const db = getDb();
  const where = [];
  const args = [];
  const from = text(query.get('from'));
  const to = text(query.get('to'));
  if (isDate(from) && isDate(to) && from > to) fail('起始日期不可晚於結束日期');
  if (isDate(from)) { where.push('substr(i.found_at, 1, 10) >= ?'); args.push(from); }
  if (isDate(to)) { where.push('substr(i.found_at, 1, 10) <= ?'); args.push(to); }
  const productId = toId(query.get('product_id'));
  if (productId) { where.push('i.product_id = ?'); args.push(productId); }
  const typeId = toId(query.get('defect_type_id'));
  if (typeId) { where.push('i.defect_type_id = ?'); args.push(typeId); }
  const deptId = toId(query.get('dept_id'));
  if (deptId) { where.push('i.dept_id = ?'); args.push(deptId); }
  const status = text(query.get('status'));
  if (STATUSES.includes(status)) { where.push('i.status = ?'); args.push(status); }
  const keyword = text(query.get('keyword'));
  if (keyword) { where.push('instr(i.description, ?) > 0'); args.push(keyword); }

  const sql = `${ISSUE_SELECT} ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY i.found_at DESC, i.id DESC`;
  return {
    rows: db.prepare(sql).all(...args).map(withDays).map((i) => ({ ...i, display_status: displayStatus(i) })),
    products: db.prepare('SELECT id, part_no, name, is_active FROM products ORDER BY part_no').all(),
    defect_types: allDefectTypes(db),
    departments: allDepartments(db),
  };
}

// ---------- UI-05 detail (FR-QRY-02; CR-01: FR-C01, FR-C06 history) ----------

function history(db, issueId) {
  const assignments = db.prepare(`
    SELECT a.*, d.name AS dept_name, u.name AS assigned_by_name
      FROM issue_assignments a JOIN departments d ON d.id = a.dept_id LEFT JOIN users u ON u.id = a.assigned_by
     WHERE a.issue_id = ? ORDER BY a.id`).all(issueId).map((a, n) => ({
    ...a,
    hand_no: n + 1,
    // 每手天數按責任期間起訖日期計算；指派時間缺漏時留空
    days: a.assigned_at ? daysBetween(a.assigned_at.slice(0, 10), (a.ended_at || now()).slice(0, 10)) : null,
  }));
  const submissions = db.prepare(`
    SELECT s.*, su.name AS submitted_by_name, ru.name AS reviewed_by_name
      FROM issue_submissions s JOIN users su ON su.id = s.submitted_by LEFT JOIN users ru ON ru.id = s.reviewed_by
     WHERE s.issue_id = ? ORDER BY s.round_no`).all(issueId);
  const events = db.prepare(`
    SELECT e.*, fd.name AS from_dept_name, td.name AS to_dept_name, u.name AS actor_name
      FROM issue_events e LEFT JOIN departments fd ON fd.id = e.from_dept_id
      LEFT JOIN departments td ON td.id = e.to_dept_id JOIN users u ON u.id = e.actor_id
     WHERE e.issue_id = ? ORDER BY e.event_no`).all(issueId);
  return { assignments, submissions, events };
}

function issueDetail({ params }) {
  const db = getDb();
  const raw = withDays(getIssue(db, toId(params.id)));
  const pending = cr.pendingSubmission(db, raw.id);
  const issue = { ...raw, display_status: displayStatus(raw), overdue: isOverdue(pending, today()) };
  const base = { issue, pending, ...history(db, raw.id) };
  if (!cr.WORKING_STATUSES.includes(issue.status)) return base;
  // Choices for the edit and assign forms. The current product and type stay even if disabled.
  return {
    ...base,
    now: now().slice(0, 16),
    today: today(),
    products: db.prepare('SELECT id, part_no, name FROM products WHERE is_active = 1 OR id = ? ORDER BY part_no')
      .all(issue.product_id),
    defect_types: db.prepare('SELECT id, name FROM defect_types WHERE is_active = 1 OR id = ? ORDER BY id')
      .all(issue.defect_type_id),
    departments: db.prepare('SELECT id, name, contact, ext FROM departments WHERE is_active = 1 ORDER BY id').all(),
  };
}

// ---------- UI-05 actions ----------

// BR-04: the two review states lock editing and reassigning; finished issues are read-only
function mustBeWorking(issue, action) {
  if (issue.legacy_terminal) fail(`這張是${displayStatus(issue)}的舊單，只能查閱`);
  if (cr.REVIEW_STATUSES.includes(issue.status)) fail(`${issue.status}期間不能${action}，請等主管複核`);
  if (!cr.WORKING_STATUSES.includes(issue.status)) fail(`這張異常單已結案或判定不成立，不能${action}`);
}

// Spec 7.1 steps 1-2, then 3-17
function updateIssue({ params, body }) {
  return transaction((db) => {
    const issue = getIssue(db, toId(params.id));
    mustBeWorking(issue, '修改');
    const t = now();
    const f = checkIssueFields(db, body, issue, t);
    db.prepare(`
      UPDATE issues SET found_at = ?, reporter = ?, line = ?, station = ?, product_id = ?, lot_no = ?,
                        defect_type_id = ?, description = ?, qty = ?, updated_at = ?
       WHERE id = ?
    `).run(f.found_at, f.reporter, f.line, f.station, f.product_id, f.lot_no, f.defect_type_id,
      f.description, f.qty, t, issue.id);
    return { message: '已儲存異常單' };
  });
}

// FR-C01 / BR-05: one row per hand. Reassigning ends the previous hand (reason and
// summary required) and starts a new one; issues.dept_id keeps the latest as a summary.
function assignIssue({ params, body, user }) {
  return transaction((db) => {
    const issue = getIssue(db, toId(params.id));
    mustBeWorking(issue, '指派或改派');
    const deptId = toId(body.dept_id);
    const dept = deptId && db.prepare('SELECT id, name, is_active FROM departments WHERE id = ?').get(deptId);
    if (!dept) fail('請選擇責任單位');
    if (!dept.is_active) fail(`責任單位「${dept.name}」已停用，請重新選擇`);
    const current = cr.openAssignment(db, issue.id);
    const reassign = issue.status === '處理中' && !!current;
    if (reassign && current.dept_id === dept.id) fail('責任單位沒有變更');
    let transferReason = null;
    if (reassign) {
      transferReason = cr.required(body.transfer_reason, '改派原因', 200);
      const summary = cr.required(body.work_summary, '前手處理摘要', 500);
      db.prepare(`
        UPDATE issue_assignments SET ended_at = ?, end_reason = '改派', transfer_reason = ?, work_summary = ? WHERE id = ?
      `).run(now(), transferReason, summary, current.id);
    }
    const t = now();
    const result = db.prepare(`
      INSERT INTO issue_assignments (issue_id, dept_id, assigned_by, assigned_at, source) VALUES (?, ?, ?, ?, '新版指派')
    `).run(issue.id, dept.id, user.id, t);
    db.prepare(`
      UPDATE issues SET status = '處理中', dept_id = ?, assigned_by = ?, assigned_at = ? WHERE id = ?
    `).run(dept.id, user.id, t, issue.id);
    cr.addEvent(db, {
      issueId: issue.id, action: reassign ? '改派' : '指派', assignmentId: Number(result.lastInsertRowid),
      fromDept: reassign ? current.dept_id : null, toDept: dept.id, actorId: user.id, time: t,
      reason: reassign ? transferReason : `指派給 ${dept.name}`,
    });
    return { message: `已${reassign ? '改派' : '指派'}給 ${dept.name}` };
  });
}

// FR-C02 / BR-02: drafts are saved on the issue and keep it 處理中
function saveDraft({ params, body }) {
  return transaction((db) => {
    const issue = getIssue(db, toId(params.id));
    mustBeWorking(issue, '登錄對策');
    if (issue.status !== '處理中') fail('只有處理中的異常單可以登錄對策');
    const temp = cr.optional(body.temporary_action, '暫時對策', 500);
    const long = cr.optional(body.long_term_action, '長期對策', 500);
    if (!temp && !long) fail('請至少輸入一項對策再儲存草稿');
    db.prepare('UPDATE issues SET draft_temporary = ?, draft_long_term = ? WHERE id = ?').run(temp, long, issue.id);
    return { message: '已儲存對策草稿，狀態維持處理中' };
  });
}

// FR-C02 / CR-01-01, 04, 05: both countermeasures and the due date, then 待確認
function submitForReview({ params, body, user }) {
  return transaction((db) => {
    const issue = getIssue(db, toId(params.id));
    mustBeWorking(issue, '送出確認');
    if (issue.status !== '處理中') fail('只有處理中的異常單可以送出確認');
    const temp = cr.required(body.temporary_action, '暫時對策', 500);
    const long = cr.required(body.long_term_action, '長期對策', 500);
    const daysText = text(body.review_days) || '3';
    const days = Number(daysText);
    if (!/^\d+$/.test(daysText) || days < 1 || days > 14) fail('預計觀察天數須為 1 到 14 天');
    const assignment = cr.openAssignment(db, issue.id);
    if (!assignment) fail('這張單沒有可追溯的責任期間，請品管核對後重新指派再送審');
    const t = now();
    const round = cr.nextRound(db, issue.id);
    const due = cr.addDays(t.slice(0, 10), days);
    const result = db.prepare(`
      INSERT INTO issue_submissions (issue_id, assignment_id, round_no, kind, prior_status, temporary_action,
                                     long_term_action, review_due_date, submitted_by, submitted_at)
      VALUES (?, ?, ?, '對策', '處理中', ?, ?, ?, ?, ?)
    `).run(issue.id, assignment.id, round, temp, long, due, user.id, t);
    db.prepare("UPDATE issues SET status = '待確認', draft_temporary = NULL, draft_long_term = NULL WHERE id = ?").run(issue.id);
    cr.addEvent(db, {
      issueId: issue.id, action: '送出確認', assignmentId: assignment.id, submissionId: Number(result.lastInsertRowid),
      fromDept: assignment.dept_id, toDept: assignment.dept_id, actorId: user.id, time: t,
      reason: `第 ${round} 輪對策送審，預計確認日 ${due}`,
    });
    return { message: `已送出第 ${round} 輪對策，狀態轉為待確認（預計確認日 ${due}）` };
  });
}

// FR-C04 / CR-01-06: report 不成立, the manager decides
function reportInvalid({ params, body, user }) {
  return transaction((db) => {
    const issue = getIssue(db, toId(params.id));
    mustBeWorking(issue, '提報不成立');
    const reason = cr.required(body.invalid_reason, '不成立理由', 200);
    const assignment = cr.openAssignment(db, issue.id);
    const t = now();
    const round = cr.nextRound(db, issue.id);
    const result = db.prepare(`
      INSERT INTO issue_submissions (issue_id, assignment_id, round_no, kind, prior_status, invalid_reason, submitted_by, submitted_at)
      VALUES (?, ?, ?, '不成立', ?, ?, ?, ?)
    `).run(issue.id, assignment ? assignment.id : null, round, issue.status, reason, user.id, t);
    db.prepare("UPDATE issues SET status = '不成立待確認' WHERE id = ?").run(issue.id);
    cr.addEvent(db, {
      issueId: issue.id, action: '提報不成立', assignmentId: assignment && assignment.id,
      submissionId: Number(result.lastInsertRowid), fromDept: issue.dept_id, toDept: issue.dept_id,
      actorId: user.id, time: t, reason,
    });
    return { message: `已提報 ${issue.issue_no} 不成立，等待品保課主管覆核` };
  });
}

// FR-C03 (UI-10) and FR-C04 (UI-11): manager only, never the submitter, one review per round
function reviewIssue({ params, body, user }) {
  return transaction((db) => {
    if (user.role !== ROLE_MANAGER) fail('只有品保課主管可以複核');
    const issue = getIssue(db, toId(params.id));
    const sub = cr.pendingSubmission(db, issue.id);
    if (!sub || !cr.REVIEW_STATUSES.includes(issue.status)) fail('這張異常單沒有待複核的送審');
    if (toId(body.round_no) !== sub.round_no) fail('這一輪已被其他主管處理，請重新整理畫面');
    if (sub.submitted_by === user.id) fail('不能複核自己送審的案件，請由另一位主管複核');
    const decision = text(body.decision);
    if (!['確認', '退回'].includes(decision)) fail('請選擇確認或退回');
    const note = cr.required(body.review_note, decision === '確認' ? '確認依據' : '退回原因', 500);
    const t = now();
    db.prepare('UPDATE issue_submissions SET decision = ?, review_note = ?, reviewed_by = ?, reviewed_at = ? WHERE id = ?')
      .run(decision, note, user.id, t, sub.id);
    const assignment = cr.openAssignment(db, issue.id);
    let action;
    let message;
    if (sub.kind === '對策' && decision === '確認') {
      db.prepare("UPDATE issues SET status = '已結案', closed_by = ?, closed_at = ? WHERE id = ?").run(user.id, t, issue.id);
      if (assignment) db.prepare("UPDATE issue_assignments SET ended_at = ?, end_reason = '已結案' WHERE id = ?").run(t, assignment.id);
      action = '確認結案';
      message = `已確認對策有效，${issue.issue_no} 結案`;
    } else if (sub.kind === '對策') {
      // 對策退回固定回處理中，保留本輪對策與原因，責任單位不變（BR-04、BR-05）
      db.prepare("UPDATE issues SET status = '處理中' WHERE id = ?").run(issue.id);
      action = '退回';
      message = `已退回 ${issue.issue_no}，原單回到處理中`;
    } else if (decision === '確認') {
      db.prepare("UPDATE issues SET status = '不成立', closed_by = ?, closed_at = ? WHERE id = ?").run(user.id, t, issue.id);
      if (assignment) db.prepare("UPDATE issue_assignments SET ended_at = ?, end_reason = '不成立' WHERE id = ?").run(t, assignment.id);
      action = '確認不成立';
      message = `已確認 ${issue.issue_no} 不成立`;
    } else {
      db.prepare('UPDATE issues SET status = ? WHERE id = ?').run(sub.prior_status, issue.id);
      action = '退回不成立';
      message = `已退回補正，${issue.issue_no} 恢復為${sub.prior_status}`;
    }
    cr.addEvent(db, {
      issueId: issue.id, action, assignmentId: assignment && assignment.id, submissionId: sub.id,
      fromDept: issue.dept_id, toDept: issue.dept_id, actorId: user.id, time: t, reason: note,
    });
    return { message };
  });
}

module.exports = [
  { method: 'GET', path: '/api/issues/open', access: 'login', handler: openList },
  { method: 'GET', path: '/api/issues/new-form', access: 'login', handler: newForm },
  { method: 'GET', path: '/api/issues', access: 'login', handler: searchIssues },
  { method: 'POST', path: '/api/issues', access: 'login', handler: createIssue },
  { method: 'GET', path: '/api/issues/:id', access: 'login', handler: issueDetail },
  { method: 'PUT', path: '/api/issues/:id', access: 'login', handler: updateIssue },
  { method: 'PUT', path: '/api/issues/:id/assign', access: 'login', handler: assignIssue },
  { method: 'PUT', path: '/api/issues/:id/draft', access: 'login', handler: saveDraft },
  { method: 'POST', path: '/api/issues/:id/submit', access: 'login', handler: submitForReview },
  { method: 'POST', path: '/api/issues/:id/report-invalid', access: 'login', handler: reportInvalid },
  { method: 'POST', path: '/api/issues/:id/review', access: 'manager', handler: reviewIssue },
  // 直接結案、直接判定不成立已刪除（〈6.3〉），舊網址回覆說明
  { method: 'PUT', path: '/api/issues/:id/close', access: 'login', handler: () => fail('改版後不能直接結案，請送出確認由品保課主管確認') },
  { method: 'PUT', path: '/api/issues/:id/reject', access: 'login', handler: () => fail('改版後不能直接判定不成立，請提報不成立由品保課主管覆核') },
];
