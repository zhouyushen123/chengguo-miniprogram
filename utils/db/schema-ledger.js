// utils/db/schema-ledger.js —— 缴费记录（fees）与课时流水（ledger）的规范化与校验
//
// 【为什么单独一个文件】schema.js 有 500 行硬上限（tests/verify_arch.js D 节），
// 课次（schema-lesson.js）已拆过一次；账本两表（D2/D3）是第 25、26 张集合，
// 照同一先例拆出来：纯常量/纯函数单独成文件，方向 base ← 本文件 ← schema。
const { str, num, normDate, audit } = require('./schema-base');

// 课时流水事件类型（D2，见 docs/ledger-plan-2026-11-29.md）：
// enroll 开账 / consume 消课 / adjust 调整 / carry_in 结转带入 / transfer 转班 / remove 删记录退课时 / restore 还原补回
const LEDGER_TYPES = ['enroll', 'consume', 'adjust', 'carry_in', 'transfer', 'remove', 'restore'];

// 缴费记录：金额一律存整数分（页面元↔分换算），避免浮点误差；钱的记录只允许纠错与软删
function normalizeFee(raw, orgId, stamp) {
  const r = raw || {};
  return Object.assign({
    id: num(r.id, 0),
    studentId: num(r.studentId, 0),
    clsId: num(r.clsId, 0),
    enrollmentId: num(r.enrollmentId, 0),
    amount: Math.round(num(r.amount, 0)),
    date: normDate(r.date),
    note: str(r.note).slice(0, 100)
  }, audit(r, orgId, stamp));
}
function validateFee(e) {
  if (!e.studentId) return '缴费必须关联学生';
  if (!e.clsId) return '缴费必须关联班级';
  if (!(e.amount > 0)) return '缴费金额必须大于 0';
  if (!/^\d{4}-\d{2}-\d{2}$/.test(e.date)) return '缴费日期格式应为 YYYY-MM-DD';
  return null;
}

// 课时流水：审计凭证，只增不改不删。balance 是动作后的剩余快照，
// 页面展示「±N · 剩余 M」直接用，不重算；纠错走反向冲正事件（见 ledger.js）。
function normalizeLedger(raw, orgId, stamp) {
  const r = raw || {};
  return Object.assign({
    id: num(r.id, 0),
    studentId: num(r.studentId, 0),
    clsId: num(r.clsId, 0),
    enrollmentId: num(r.enrollmentId, 0),
    delta: Math.round(num(r.delta, 0)),
    balance: Math.round(num(r.balance, 0)),
    type: LEDGER_TYPES.indexOf(r.type) > -1 ? r.type : 'adjust',
    refType: str(r.refType).trim(),
    refId: num(r.refId, 0),
    note: str(r.note).slice(0, 120)
  }, audit(r, orgId, stamp));
}
function validateLedger(e) {
  if (!e.studentId) return '流水必须关联学生';
  if (!e.clsId) return '流水必须关联班级';
  if (!e.enrollmentId) return '流水必须关联报名（账）';
  if (!e.note) return '流水必须带备注（人话凭证）';
  return null;
}

module.exports = { LEDGER_TYPES, normalizeFee, validateFee, normalizeLedger, validateLedger };
