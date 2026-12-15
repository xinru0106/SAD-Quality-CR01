// UI-10 對策成效確認 and UI-11 不成立覆核 (report 11.3, FR-C03, FR-C04). Manager only.
// The server checks the role, the round and that the reviewer is not the submitter.

const issueId = new URLSearchParams(location.search).get('id');
const kind = document.querySelector('main').dataset.kind; // 對策 or 不成立
const form = document.getElementById('review-form');
let data = null;
let me = null;

const BUTTONS = kind === '對策'
  ? [['確認', '確認有效並結案', '確認依據'], ['退回', '退回重新處理', '退回原因']]
  : [['確認', '確認不成立', '覆核依據'], ['退回', '退回補正', '退回理由']];

function field(label, value, wide = false) {
  return `<dt>${label}</dt><dd${wide ? ' class="wide"' : ''}>${value}</dd>`;
}

function render() {
  const i = data.issue;
  const p = data.pending;
  document.getElementById('back').href = 'issue.html?id=' + i.id;
  document.getElementById('title').textContent = `${kind === '對策' ? '對策成效確認' : '不成立覆核'} ${i.issue_no}`;
  if (!p || p.kind !== kind) {
    document.getElementById('round-title').textContent = '目前沒有待複核的' + (kind === '對策' ? '對策' : '不成立提報');
    document.getElementById('round').innerHTML = field('狀態', badge(i.display_status));
    form.hidden = true;
  } else {
    const sub = data.submissions.find((s) => s.id === p.id);
    document.getElementById('round-title').textContent = `第 ${p.round_no} 輪｜${i.status}｜${i.dept_name || '未指派'}`;
    const rows = [
      field('產品', esc(`${i.part_no} ${i.product_name}`)), field('異常類別', esc(i.defect_name)),
      field('異常描述', esc(i.description), true),
      field('送審人', esc(sub.submitted_by_name)), field('送審時間', esc(shortTime(p.submitted_at))),
    ];
    if (kind === '對策') {
      rows.push(field('預計確認日', esc(p.review_due_date) + (i.overdue ? ' ' + badge('確認逾期') : '')), field('', ''),
        field('暫時對策', `<div class="readonly-box">${esc(p.temporary_action)}</div>`, true),
        field('長期對策', `<div class="readonly-box">${esc(p.long_term_action)}</div>`, true));
    } else {
      rows.push(field('提報前狀態', esc(p.prior_status)), field('', ''),
        field('不成立理由', `<div class="readonly-box">${esc(p.invalid_reason)}</div>`, true));
    }
    document.getElementById('round').innerHTML = rows.join('');
    const mine = p.submitted_by === me.id;
    form.hidden = false;
    document.getElementById('review-buttons').innerHTML = mine
      ? '<div class="note">這一輪是你自己送審的，必須由另一位主管複核。</div>'
      : BUTTONS.map(([d, label], n) => `<button type="button" data-decision="${d}"${n ? ' class="secondary"' : ''}>${label}</button>`).join('');
    document.getElementById('note-label').firstChild.textContent =
      `${BUTTONS.map((b) => b[2]).join('／')}（必填，500 字內）`;
  }
  renderHistory();
}

function renderHistory() {
  const dash = (v) => (v === null || v === undefined || v === '' ? '—' : esc(v));
  const hands = data.assignments.map((a) => `第 ${a.hand_no} 手 ${esc(a.dept_name)}（${a.assigned_at ? esc(shortTime(a.assigned_at)) : '時間未記錄'} ～ ${a.ended_at ? esc(shortTime(a.ended_at)) : '進行中'}）${a.transfer_reason ? '，改派原因：' + esc(a.transfer_reason) : ''}`);
  const rounds = data.submissions.map((s) => `<tr><td>第 ${s.round_no} 輪</td><td>${esc(s.kind)}</td>
    <td>${s.kind === '對策' ? `暫時：${esc(s.temporary_action)}<br>長期：${esc(s.long_term_action)}` : esc(s.invalid_reason)}</td>
    <td>${esc(s.decision)}</td><td>${dash(s.review_note)}</td></tr>`);
  const events = data.events.map((e) => `<tr><td>${e.event_no}</td><td>${esc(e.action)}</td><td>${dash(e.from_dept_name)} → ${dash(e.to_dept_name)}</td>
    <td>${esc(e.actor_name)}</td><td>${esc(shortTime(e.occurred_at))}</td><td>${e.stay_days === null ? '—' : e.stay_days + ' 天'}</td><td>${esc(e.reason)}</td></tr>`);
  document.getElementById('history').innerHTML = `
    <p>${hands.length ? hands.join('<br>') : '尚未指派'}</p>
    <h3>歷次送審</h3>
    <table class="history"><thead><tr><th>輪次</th><th>種類</th><th>內容</th><th>結果</th><th>依據或原因</th></tr></thead>
      <tbody>${rounds.join('') || '<tr><td colspan="5" class="empty">沒有紀錄</td></tr>'}</tbody></table>
    <h3>流轉事件</h3>
    <table class="history"><thead><tr><th>序號</th><th>動作</th><th>單位</th><th>操作人</th><th>時間</th><th>停留天數</th><th>原因或說明</th></tr></thead>
      <tbody>${events.join('') || '<tr><td colspan="7" class="empty">沒有紀錄</td></tr>'}</tbody></table>`;
}

async function load() {
  data = await api('GET', '/api/issues/' + encodeURIComponent(issueId));
  render();
}

document.getElementById('review-buttons').addEventListener('click', async (e) => {
  const btn = e.target.closest('button[data-decision]');
  if (!btn) return;
  try {
    const result = await api('POST', `/api/issues/${encodeURIComponent(issueId)}/review`, {
      round_no: data.pending.round_no, decision: btn.dataset.decision, review_note: form.review_note.value,
    });
    setFlash(result.message);
    location.href = 'issue.html?id=' + data.issue.id;
  } catch (err) {
    showMessage(err.message, 'error');
  }
});

initPage({ managerOnly: true }).then((u) => { me = u; return load(); }).catch((err) => showMessage(err.message, 'error'));
