// utils/db/ledger.js —— 课时流水（审计凭证，方案 D2）
// 依赖：ctx（底座）+ core + schema + permissions。不依赖其他领域模块。
//
// 【只增不改不删】流水是账本的审计凭证，这里没有任何编辑/删除/软删 API——
// 谁（含管理员）都不能改历史。错账走反向冲正事件（adjust ±N 并备注原因），
// 历史永远可追。家长问「这账怎么算的」时，本集合就是答案。
//
// 【谁来往里写】领域模块在各自的事务里调用 append()：
//   enrollments（开账/自动补账/调整/消课）、records（删记录退课时/还原补回）、
//   settle（结转带入/转班）。权限已在各业务入口（term.manage 等）拦过，
//   这里只做完整性校验，fail-closed：写不进流水就报错，不允许账动而流水不动。
// 【balance】动作后的剩余快照（total - used，可能为负=超耗，展示层再处理）。
//   页面展示「±N · 剩余 M」直接用，绝不实时重算——重算口径一旦变了，历史凭证就变了。
const { now, org, oc, actor, pushSaved } = require('./ctx');
const core = require('./core');
const schema = require('./schema');
const perms = require('./permissions');

// 内部写入口。ev = { studentId, clsId, enrollmentId, delta, balance, type, refType, refId, note }
// note 必填（人话凭证）：写不了带备注的流水，宁可不写账（调用方整笔回滚）。
function append(ev) {
  const v = ev || {};
  const e = schema.normalizeLedger({
    studentId: v.studentId, clsId: v.clsId, enrollmentId: v.enrollmentId,
    delta: v.delta, balance: v.balance, type: v.type,
    refType: v.refType || '', refId: v.refId || 0, note: v.note
  }, org(), now());
  const err = schema.validate('ledger', e);
  if (err) return { ok: false, msg: '流水写入被拒：' + err };
  e.id = core.nextId();
  if (!pushSaved('ledger', e)) return { ok: false, msg: core.SAVE_FAIL };
  return { ok: true, item: e };
}

function ledgerList() {
  const a = actor();
  return oc('ledger')
    .filter(ev => perms.canSeeLedger(a, ev))
    .slice().sort((x, y) => y.id - x.id);
}
// 某个学生的全部流水（家长端「孩子的账怎么算的」取数点），新的在前
function ledgerOfStudent(sid) {
  const x = Number(sid);
  return ledgerList().filter(ev => ev.studentId === x);
}
// 某张账的流水（账详情/对账用）
function ledgerOfEnrollment(enId) {
  const x = Number(enId);
  return ledgerList().filter(ev => ev.enrollmentId === x);
}

module.exports = { append, ledgerList, ledgerOfStudent, ledgerOfEnrollment };
