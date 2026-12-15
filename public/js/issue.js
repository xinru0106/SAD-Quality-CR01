// UI-05 issue detail and actions (FR-QRY-02, FR-ISS-03..05)
// CR-01 (report 11.2): countermeasure drafts and submit (FR-C02), reassign with reason (FR-C01),
// report 不成立 (FR-C04), and the history block (FR-C06).

const issueId = new URLSearchParams(location.search).get('id');
const form = document.getElementById('action-form');
const draftBtn = document.getElementById('draft');
const submitBtn = document.getElementById('submit');
let data = null;
let me = null;
let mode = null; // which form is open: edit, assign, measure, invalid

// Buttons shown for each status (report 11.5). Review states and finished issues have none.
const ACTIONS = {
  待處理: [['edit', '修改'], ['assign', '指派'], ['invalid', '提報不成立']],
  處理中: [['edit', '修改'], ['assign', '改派'], ['measure', '登錄對策'], ['invalid', '提報不成立']],
};

function field(label, value, wide = false) {
  return `<dt>${label}</dt><dd${wide ? ' class="wide"' : ''}>${value}</dd>`;
}

function dash(v) {
  return v === null || v === undefined || v === '' ? '<span class="muted">—</span>' : esc(v);
}

function render() {
  const i = data.issue;
  document.getElementById('title').textContent = `異常單明細 ${i.issue_no}`;
  document.getElementById('report').innerHTML = [
    field('異常單號', esc(i.issue_no)),
    field('發現時間', esc(shortTime(i.found_at))),
    field('回報人', esc(i.reporter)),
    field('產線', esc(i.line)),
    field('工站或機台', esc(i.station)),
    field('產品', esc(`${i.part_no} ${i.product_name}`) + (i.customer ? `<span class="muted">（${esc(i.customer)}）</span>` : '')),
    field('批號', esc(i.lot_no)),
    field('異常類別', esc(i.defect_name)),
    field('影響數量', i.qty),
    field('', ''),
    field('異常描述', esc(i.description), true),
    field('登記人', esc(i.created_by_name)),
    field('登記時間', esc(shortTime(i.created_at))),
    field('最後修改時間', esc(shortTime(i.updated_at)) || '<span class="muted">未修改</span>'),
  ].join('');

  const finished = ['已結案', '不成立'].includes(i.status);
  const rows = [
    field('狀態', badge(i.display_status) + (i.overdue ? ' ' + badge('確認逾期') : '')),
    field('經過天數', `${i.days} 天`),
    field('責任單位', i.dept_name ? esc(`${i.dept_name}（${i.dept_contact} ${i.dept_ext}）`) : '—'),
    field('責任手數', i.legacy_terminal ? '<span class="muted">舊單未記錄</span>' : `${data.assignments.length} 手`),
    field('最近指派人', esc(i.assigned_by_name)),
    field('最近指派時間', esc(shortTime(i.assigned_at))),
  ];
  if (i.legacy_terminal) {
    rows.push(field(i.status === '不成立' ? '原判定理由' : '舊版處理對策', esc(i.resolution), true));
  }
  if (finished) {
    rows.push(field(i.legacy_terminal ? '結案人' : '複核人', esc(i.closed_by_name)));
    rows.push(field(i.legacy_terminal ? '結案時間' : '複核時間', esc(shortTime(i.closed_at))));
  }
  document.getElementById('handling').innerHTML = rows.join('');
  if (i.legacy_terminal) {
    document.getElementById('handling').insertAdjacentHTML('beforebegin',
      `<div class="note">這張單在改版前就已${i.status === '已結案' ? '結案' : '判定不成立'}，未經新制主管確認，畫面唯讀，不計入新制的對策確認統計。</div>`);
  }

  renderRound();
  renderHistory();

  const buttons = (ACTIONS[i.status] || []).map(([key, label]) => `<button type="button" data-mode="${key}">${label}</button>`);
  if (data.pending && me.role === 0) {
    const page = data.pending.kind === '對策' ? 'review.html' : 'invalid-review.html';
    buttons.push(`<a href="${page}?id=${i.id}"><button type="button">${data.pending.kind === '對策' ? '對策成效確認' : '不成立覆核'}</button></a>`);
  }
  document.getElementById('actions').innerHTML = buttons.join('');
}

// The round waiting for the manager
function renderRound() {
  const p = data.pending;
  const panel = document.getElementById('round-panel');
  panel.hidden = !p;
  if (!p) return;
  document.getElementById('round-title').textContent = `第 ${p.round_no} 輪送審（${p.kind}）—等待品保課主管複核`;
  const sub = data.submissions.find((s) => s.id === p.id);
  const body = p.kind === '對策'
    ? [field('暫時對策', esc(p.temporary_action), true), field('長期對策', esc(p.long_term_action), true),
      field('預計確認日', esc(p.review_due_date) + (data.issue.overdue ? ' ' + badge('確認逾期') : '')), field('', '')]
    : [field('不成立理由', esc(p.invalid_reason), true), field('提報前狀態', esc(p.prior_status)), field('', '')];
  body.push(field('送審人', esc(sub.submitted_by_name)), field('送審時間', esc(shortTime(p.submitted_at))));
  document.getElementById('round').innerHTML = `<dl class="detail">${body.join('')}</dl>
    <p class="muted">待複核期間鎖定修改與改派。</p>`;
}

function renderHistory() {
  const { assignments, events, submissions } = data;
  const hands = assignments.length ? `
    <table class="history"><thead><tr><th>手</th><th>責任單位</th><th>指派人</th><th>起</th><th>迄</th><th>天數</th>
      <th>結束類型</th><th>改派原因</th><th>前手處理摘要</th><th>來源</th></tr></thead><tbody>
    ${assignments.map((a) => `<tr><td>第 ${a.hand_no} 手</td><td>${esc(a.dept_name)}</td><td>${dash(a.assigned_by_name)}</td>
      <td>${a.assigned_at ? esc(shortTime(a.assigned_at)) : '<span class="muted">時間未記錄</span>'}</td>
      <td>${a.ended_at ? esc(shortTime(a.ended_at)) : '<span class="muted">進行中</span>'}</td>
      <td>${a.days === null ? '<span class="muted">—</span>' : a.days + ' 天'}</td><td>${dash(a.end_reason)}</td>
      <td>${dash(a.transfer_reason)}</td><td>${dash(a.work_summary)}</td><td>${esc(a.source)}</td></tr>`).join('')}
    </tbody></table>
    ${assignments[0].source === '舊版末次指派' ? '<p class="muted">改版前的系統只存最後一次指派，更早的前手「未記錄」。</p>' : ''}`
    : `<p class="muted">${data.issue.legacy_terminal ? '改版前的舊單只保留最近一次指派摘要（見處理狀況），不補建責任期間。' : '尚未指派責任單位。'}</p>`;

  const evs = events.length ? `
    <table class="history"><thead><tr><th>序號</th><th>動作</th><th>前單位</th><th>後單位</th><th>操作人</th><th>時間</th>
      <th>停留天數</th><th>原因或說明</th></tr></thead><tbody>
    ${events.map((e) => `<tr><td>${e.event_no}</td><td>${esc(e.action)}</td><td>${dash(e.from_dept_name)}</td>
      <td>${dash(e.to_dept_name)}</td><td>${esc(e.actor_name)}</td><td>${esc(shortTime(e.occurred_at))}</td>
      <td>${e.stay_days === null ? '<span class="muted">—</span>' : e.stay_days + ' 天'}</td><td>${esc(e.reason)}</td></tr>`).join('')}
    </tbody></table>` : '<p class="muted">改版後還沒有流轉事件。</p>';

  const rounds = submissions.length ? `
    <table class="history"><thead><tr><th>輪次</th><th>種類</th><th>內容</th><th>送審人／時間</th><th>預計確認日</th>
      <th>結果</th><th>依據或退回原因</th><th>複核人／時間</th></tr></thead><tbody>
    ${submissions.map((s) => `<tr class="${s.decision === '退回' ? 'round-returned' : ''}"><td>第 ${s.round_no} 輪</td><td>${esc(s.kind)}</td>
      <td>${s.kind === '對策' ? `暫時：${esc(s.temporary_action)}<br>長期：${esc(s.long_term_action)}` : esc(s.invalid_reason)}</td>
      <td>${esc(s.submitted_by_name)}<br>${esc(shortTime(s.submitted_at))}</td><td>${dash(s.review_due_date)}</td>
      <td>${esc(s.decision)}</td><td>${dash(s.review_note)}</td>
      <td>${s.reviewed_by_name ? esc(s.reviewed_by_name) + '<br>' + esc(shortTime(s.reviewed_at)) : '<span class="muted">—</span>'}</td></tr>`).join('')}
    </tbody></table>` : '<p class="muted">還沒有送審紀錄。</p>';

  document.getElementById('history').innerHTML =
    `<h3>責任期間</h3>${hands}<h3>流轉事件</h3>${evs}<h3>歷次送審（對策版本）</h3>${rounds}`;
}

function openForm(newMode) {
  const i = data.issue;
  mode = newMode;
  draftBtn.hidden = mode !== 'measure';
  submitBtn.textContent = { measure: '送出確認', invalid: '送出不成立確認' }[mode] || '送出';
  const fields = document.getElementById('form-fields');
  if (mode === 'edit') {
    document.getElementById('form-title').textContent = '修改登記資料';
    fields.innerHTML = issueFieldsHtml(i, data.products, data.defect_types, data.now);
  } else if (mode === 'assign') {
    const reassign = i.status === '處理中';
    document.getElementById('form-title').textContent = reassign ? '改派責任單位' : '指派責任單位';
    fields.innerHTML = `<div class="row"><label>${reassign ? '新責任單位' : '責任單位'}<select name="dept_id">${optionTags(
      data.departments.map((d) => ({ value: d.id, label: `${d.name}（${d.contact} ${d.ext}）` })),
      reassign ? i.dept_id : '', '請選擇')}</select></label></div>` + (reassign ? `
      <div class="row"><label>改派原因（必填，200 字內）<textarea name="transfer_reason" maxlength="200"></textarea></label></div>
      <div class="row"><label>前手處理摘要（必填，500 字內：前一個單位查了什麼、做了什麼）<textarea name="work_summary" maxlength="500"></textarea></label></div>` : '');
  } else if (mode === 'measure') {
    document.getElementById('form-title').textContent = '登錄對策（責任單位線下回覆，由品管代登）';
    const days = Array.from({ length: 14 }, (_, n) => ({ value: n + 1, label: `${n + 1} 天` }));
    // 被退回後重新登錄：沒有草稿時，帶入上一輪被退回的對策，只改有問題的部分（第 1 輪紀錄不受影響）
    const last = data.submissions.filter((x) => x.kind === '對策').at(-1);
    const returned = !i.draft_temporary && !i.draft_long_term && last && last.kind === '對策' && last.decision === '退回' ? last : null;
    const temp = returned ? returned.temporary_action : i.draft_temporary;
    const longTerm = returned ? returned.long_term_action : i.draft_long_term;
    fields.innerHTML = `
      <div class="note">只填暫時對策可以先「儲存草稿」，狀態維持處理中；兩項對策都填好並設定預計確認期限，才能「送出確認」。</div>
      ${returned ? `<div class="note warn">第 ${returned.round_no} 輪對策已被退回，原因：${esc(returned.review_note)}。下方已帶入第 ${returned.round_no} 輪內容，請修改後再送出；送出後為第 ${returned.round_no + 1} 輪，第 ${returned.round_no} 輪紀錄保留不變。</div>` : ''}
      <div class="row"><label>暫時對策（先讓產線動起來的處置，500 字內）<textarea name="temporary_action" maxlength="500">${esc(temp)}</textarea></label></div>
      <div class="row"><label>長期對策（讓問題不再發生的根本改善，500 字內）<textarea name="long_term_action" maxlength="500">${esc(longTerm)}</textarea></label></div>
      <div class="row"><label>預計觀察天數<select name="review_days">${optionTags(days, 3)}</select></label>
        <span class="muted">預計確認日＝送出日加觀察天數，預設 3 天</span></div>`;
  } else {
    document.getElementById('form-title').textContent = '提報不成立（送品保課主管覆核）';
    fields.innerHTML = `<div class="row"><label>不成立理由（必填，200 字內）<textarea name="invalid_reason" maxlength="200"></textarea></label></div>`;
  }
  form.hidden = false;
  clearMessage();
}

function closeForm() {
  mode = null;
  form.hidden = true;
}

async function load() {
  data = await api('GET', '/api/issues/' + encodeURIComponent(issueId));
  render();
}

async function run(call) {
  try {
    const result = await call();
    closeForm();
    await load();
    showMessage(result.message, 'ok');
  } catch (err) {
    showMessage(err.message, 'error');
  }
}

document.getElementById('actions').addEventListener('click', (e) => {
  const btn = e.target.closest('button[data-mode]');
  if (btn) openForm(btn.dataset.mode);
});

document.getElementById('cancel').addEventListener('click', () => { closeForm(); clearMessage(); });

const url = () => '/api/issues/' + encodeURIComponent(issueId);

draftBtn.addEventListener('click', () => run(() => api('PUT', url() + '/draft', {
  temporary_action: form.temporary_action.value, long_term_action: form.long_term_action.value,
})));

form.addEventListener('submit', (e) => {
  e.preventDefault();
  run(() => {
    if (mode === 'edit') return api('PUT', url(), readIssueFields(form));
    if (mode === 'assign') {
      const body = { dept_id: form.dept_id.value };
      if (form.transfer_reason) {
        body.transfer_reason = form.transfer_reason.value;
        body.work_summary = form.work_summary.value;
      }
      return api('PUT', url() + '/assign', body);
    }
    if (mode === 'measure') {
      return api('POST', url() + '/submit', {
        temporary_action: form.temporary_action.value, long_term_action: form.long_term_action.value,
        review_days: form.review_days.value,
      });
    }
    return api('POST', url() + '/report-invalid', { invalid_reason: form.invalid_reason.value });
  });
});

initPage().then((u) => { me = u; return load(); }).catch((err) => showMessage(err.message, 'error'));
