// utils/db/fees.js —— 缴费记录（方案 D3，P0 先落数据层，页面 P1）
// 依赖：ctx（底座）、classes/students（归属校验）、enrollments（关联账）。
// 依赖方向：classes/students/enrollments → fees（单向）。
//
// 【只做交费依据，不做收银】不记支付方式、不开发票、不走退款流程——
// 这里的职责是「家长交了钱」这件事有据可查，金额存整数分避免浮点误差。
// 【钱的记录可以纠错、可以软删，但不能无声消失】删除进回收站，audit 留痕谁改的。
// 【老师不碰钱】canSeeFee：负责人/管理员全量、家长看自己孩子、老师不可见金额。
const { now, org, oc, ocAll, actor, deny, pushSaved, applyEdit, markRemoved, markAlive } = require('./ctx');
const core = require('./core');
const schema = require('./schema');
const perms = require('./permissions');
const classes = require('./classes');
const students = require('./students');
const enrollments = require('./enrollments');

function feeList() {
  const a = actor();
  return oc('fees')
    .filter(f => perms.canSeeFee(a, f))
    .slice().sort((x, y) => y.id - x.id);
}
function feesOfStudent(sid) {
  const x = Number(sid);
  return feeList().filter(f => f.studentId === x);
}
function feeRaw(id) {
  const x = Number(id);
  return oc('fees').find(f => f.id === x) || null;
}
function feeGet(id) {
  const f = feeRaw(id);
  return (f && perms.canSeeFee(actor(), f)) ? f : null;
}

function feeCreate(data) {
  const err = deny('fee.manage');
  if (err) return { ok: false, msg: err };
  const d = data || {};
  const stu = students.studentRaw(d.studentId);
  if (!stu) return { ok: false, msg: '学生不存在' };
  const cls = classes.classRaw(d.clsId);
  if (!cls) return { ok: false, msg: '班级不存在' };
  const en = d.enrollmentId ? enrollments.enrollmentRaw(d.enrollmentId) : null;
  if (d.enrollmentId && !en) return { ok: false, msg: '关联的课时账不存在' };
  if (en && (en.studentId !== stu.id || en.clsId !== cls.id)) {
    return { ok: false, msg: '缴费与所关联的账不属于同一个学生/班级' };
  }
  const f = schema.normalizeFee({
    studentId: stu.id, clsId: cls.id,
    enrollmentId: en ? en.id : 0,
    amount: d.amount, date: d.date || schema.ymd(), note: d.note
  }, org(), now());
  const ev = schema.validate('fee', f);
  if (ev) return { ok: false, msg: ev };
  f.id = core.nextId();
  if (!pushSaved('fees', f)) return { ok: false, msg: core.SAVE_FAIL };
  return { ok: true, item: f };
}

// 纠错只允许改金额/日期/备注——学生、班级、关联账不许挪，
// 否则缴费记录会被搬到另一张账上，对账链就断了
function feeUpdate(id, patch) {
  const err = deny('fee.manage');
  if (err) return { ok: false, msg: err };
  const f = feeRaw(id);
  if (!f) return { ok: false, msg: '缴费记录不存在' };
  const p = patch || {};
  const next = schema.normalizeFee(Object.assign({}, f, {
    amount: p.amount !== undefined ? p.amount : f.amount,
    date: p.date !== undefined ? p.date : f.date,
    note: p.note !== undefined ? p.note : f.note
  }), org(), now());
  const ev = schema.validate('fee', next);
  if (ev) return { ok: false, msg: ev };
  next.id = f.id; next.updatedAt = now();
  if (!applyEdit('fees', f, next)) return { ok: false, msg: core.SAVE_FAIL };
  return { ok: true, item: f };
}

function feeRemove(id) {
  const err = deny('fee.manage');
  if (err) return { ok: false, msg: err };
  const f = feeRaw(id);
  if (!f) return { ok: false, msg: '缴费记录不存在' };
  if (!applyEdit('fees', f, markRemoved({}, now()))) return { ok: false, msg: core.SAVE_FAIL };
  return { ok: true };
}

function feeRestore(id) {
  const err = deny('fee.manage');
  if (err) return { ok: false, msg: err };
  const f = ocAll('fees').find(x => x.id === Number(id) && x.removed);
  if (!f) return { ok: false, msg: '回收站里没有这条缴费记录' };
  if (!applyEdit('fees', f, markAlive({}, now()))) return { ok: false, msg: core.SAVE_FAIL };
  return { ok: true };
}

module.exports = { feeList, feesOfStudent, feeGet, feeCreate, feeUpdate, feeRemove, feeRestore };
