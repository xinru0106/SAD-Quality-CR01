// UI-02 open issues (FR-OPEN-01..03; CR-01: FR-C05)

const statusFilter = document.getElementById('f-status');
const deptFilter = document.getElementById('f-dept');
const typeFilter = document.getElementById('f-type');
let filtersLoaded = false;
let me = null;

async function load() {
  const params = new URLSearchParams({ status: statusFilter.value, dept_id: deptFilter.value, defect_type_id: typeFilter.value });
  const { rows, summary, departments, defect_types } = await api('GET', '/api/issues/open?' + params);

  if (!filtersLoaded) {
    deptFilter.innerHTML = optionTags(departments.map((d) => ({ value: d.id, label: withOff(d.name, d.is_active) })), '', '全部');
    typeFilter.innerHTML = optionTags(defect_types.map((t) => ({ value: t.id, label: withOff(t.name, t.is_active) })), '', '全部');
    filtersLoaded = true;
  }
  document.getElementById('summary').innerHTML =
    `待處理 <strong>${summary.pending}</strong> 件、處理中 <strong>${summary.working}</strong> 件<span class="sep">｜</span>` +
    `待確認 <strong>${summary.reviewing}</strong> 件、不成立待確認 <strong>${summary.invalid_reviewing}</strong> 件` +
    (summary.overdue ? `<span class="sep">｜</span><span class="alert">確認逾期 <strong>${summary.overdue}</strong> 件</span>` : '');

  const tbody = document.getElementById('rows');
  if (rows.length === 0) {
    tbody.innerHTML = '<tr><td colspan="12" class="empty">沒有符合條件的異常單</td></tr>';
    return;
  }
  tbody.innerHTML = rows.map((i) => `
    <tr class="clickable" data-id="${i.id}" data-status="${esc(i.status)}">
      <td>${esc(i.issue_no)}</td>
      <td>${esc(shortTime(i.found_at))}</td>
      <td>${esc(i.line)}</td>
      <td>${esc(`${i.part_no} ${i.product_name}`)}</td>
      <td>${esc(i.defect_name)}</td>
      <td>${esc(i.description)}</td>
      <td>${i.qty}</td>
      <td>${badge(i.display_status)}</td>
      <td>${esc(i.dept_name) || '—'}</td>
      <td>${i.days} 天</td>
      <td class="${i.overdue ? 'due-late' : ''}">${esc(i.review_due_date) || '—'}</td>
      <td>${i.overdue ? badge('確認逾期') : ''}</td>
    </tr>`).join('');
}

document.getElementById('rows').addEventListener('click', (e) => {
  const tr = e.target.closest('tr[data-id]');
  if (!tr) return;
  // 11.5: open by role and status. Managers go straight to the review screens.
  let page = 'issue.html';
  if (me && me.role === 0 && tr.dataset.status === '待確認') page = 'review.html';
  if (me && me.role === 0 && tr.dataset.status === '不成立待確認') page = 'invalid-review.html';
  location.href = page + '?id=' + tr.dataset.id;
});

document.getElementById('new-issue').addEventListener('click', () => { location.href = 'issue-new.html'; });

for (const f of [statusFilter, deptFilter, typeFilter]) {
  f.addEventListener('change', () => load().catch((err) => showMessage(err.message, 'error')));
}

initPage().then((u) => { me = u; return load(); }).catch((err) => showMessage(err.message, 'error'));
