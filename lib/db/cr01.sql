-- CR-01「對策確認與退回」的資料變更（期末報告〈10〉）
-- 由 scripts/migrate-cr01.js 執行；只新增欄位與資料表，不動既有欄位。

-- 〈10.1〉既有資料表 issues
-- status 值域擴充為：待處理、處理中、待確認、不成立待確認、已結案、不成立
--   「已判定不成立」「舊制已結案」「舊制不成立」只是畫面顯示名稱，以 legacy_terminal 區分新舊制
ALTER TABLE issues ADD COLUMN legacy_terminal INTEGER NOT NULL DEFAULT 0;  -- 1 = 改版前就已終止的舊單，唯讀
ALTER TABLE issues ADD COLUMN draft_temporary TEXT;                         -- 暫時對策草稿，0–500 字
ALTER TABLE issues ADD COLUMN draft_long_term TEXT;                         -- 長期對策草稿，0–500 字

-- 〈10.2〉責任期間：一手一筆
CREATE TABLE issue_assignments (
    id              INTEGER PRIMARY KEY AUTOINCREMENT,
    issue_id        INTEGER NOT NULL REFERENCES issues(id),
    dept_id         INTEGER NOT NULL REFERENCES departments(id),
    assigned_by     INTEGER REFERENCES users(id),   -- 舊值缺漏可空
    assigned_at     TEXT,                           -- 舊值缺漏可空
    ended_at        TEXT,                           -- 進行中為 NULL
    end_reason      TEXT,                           -- 改派 / 已結案 / 不成立
    transfer_reason TEXT,                           -- 以改派結束時必填，1–200 字
    work_summary    TEXT,                           -- 以改派結束時必填，1–500 字
    source          TEXT    NOT NULL                -- 新版指派 / 舊版末次指派
);
-- 每單最多一筆進行中的指派（〈10.5〉）
CREATE UNIQUE INDEX ux_assignment_open ON issue_assignments(issue_id) WHERE ended_at IS NULL;

-- 〈10.3〉對策版本與送審：每次送出一輪
CREATE TABLE issue_submissions (
    id               INTEGER PRIMARY KEY AUTOINCREMENT,
    issue_id         INTEGER NOT NULL REFERENCES issues(id),
    assignment_id    INTEGER REFERENCES issue_assignments(id),  -- 處理中送審必填
    round_no         INTEGER NOT NULL,
    kind             TEXT    NOT NULL,                          -- 對策 / 不成立
    prior_status     TEXT    NOT NULL,                          -- 待處理 / 處理中
    temporary_action TEXT,                                      -- 對策送審必填，1–500 字
    long_term_action TEXT,                                      -- 對策送審必填，1–500 字
    invalid_reason   TEXT,                                      -- 提報不成立必填，1–200 字
    review_due_date  TEXT,                                      -- 對策送審必填，YYYY-MM-DD
    submitted_by     INTEGER NOT NULL REFERENCES users(id),
    submitted_at     TEXT    NOT NULL,
    decision         TEXT    NOT NULL DEFAULT '待複核',          -- 待複核 / 確認 / 退回
    review_note      TEXT,                                      -- 複核完成必填，1–500 字
    reviewed_by      INTEGER REFERENCES users(id),              -- 複核完成必填，異於送審人
    reviewed_at      TEXT,
    UNIQUE (issue_id, round_no)
);
-- 每單最多一筆待複核（〈10.5〉）
CREATE UNIQUE INDEX ux_submission_pending ON issue_submissions(issue_id) WHERE decision = '待複核';

-- 〈10.4〉流轉事件：每個動作一筆
CREATE TABLE issue_events (
    id            INTEGER PRIMARY KEY AUTOINCREMENT,
    issue_id      INTEGER NOT NULL REFERENCES issues(id),
    event_no      INTEGER NOT NULL,
    action        TEXT    NOT NULL,   -- 指派、改派、送出確認、退回、確認結案、提報不成立、退回不成立、確認不成立
    assignment_id INTEGER REFERENCES issue_assignments(id),
    submission_id INTEGER REFERENCES issue_submissions(id),
    from_dept_id  INTEGER REFERENCES departments(id),
    to_dept_id    INTEGER REFERENCES departments(id),
    actor_id      INTEGER NOT NULL REFERENCES users(id),
    occurred_at   TEXT    NOT NULL,
    stay_days     INTEGER,            -- 本事件日減前一事件日；首筆為 NULL
    reason        TEXT    NOT NULL,   -- 1–500 字
    UNIQUE (issue_id, event_no)
);
