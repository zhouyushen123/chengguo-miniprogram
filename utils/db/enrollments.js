// utils/db/enrollments.js —— 报名（课时账本：孩子 × 班级 × 学期）
// 依赖：ctx（底座）、classes（班级形态决定是否消课）、students（报名对象校验）。
// 依赖方向：classes/students → enrollments（单向），班级删除只直接读集合，不会回头 require 本模块。
//
// 【读也过滤】课时数字直接推给家长端（"还剩 N 节课"），所以列表与单条查询都要按身份过滤：
// 家长只见自己孩子、老师只见自己带的班。内部校验（重复报名、消课找账）走不过滤的 raw 版本，
// 否则"看不到 → 以为不存在 → 又建一条"会造出重复账。
const { now, org, oc, actor, deny, pushSaved, applyEdit, markRemoved, markAlive } = require('./ctx');
const core = require('./core');
const schema = require('./schema');
const perms = require('./permissions');
const classes = require('./classes');
const students = require('./students');
const ledger = require('./ledger');

function enrollmentList() {
  const a = actor();
  return oc('enrollments').filter(e => perms.canSeeEnrollment(a, e));
}
function enrollmentGet(id) {
  const x = Number(id);
  const e = oc('enrollments').find(y => y.id === x);
  return (e && perms.canSeeEnrollment(actor(), e)) ? e : null;
}
// 内部用：不过滤身份（写路径的重复校验、消课找账），仍需自行保证调用方已过权限闸门
function enrollmentRaw(id) {
  const x = Number(id);
  return oc('enrollments').find(y => y.id === x) || null;
}
function enrollmentRawOf(clsId, sid) {
  const c = Number(clsId), s = Number(sid);
  return oc('enrollments').find(e => e.clsId === c && e.studentId === s && e.status === 'active') || null;
}
function enrollmentsOfStudent(sid) {
  const x = Number(sid);
  const a = actor();
  return oc('enrollments').filter(e => e.studentId === x && perms.canSeeEnrollment(a, e));
}
function enrollmentsOfClass(clsId) {
  const x = Number(clsId);
  const a = actor();
  if (!perms.canSeeClass(a, x)) return [];
  return oc('enrollments').filter(e => e.clsId === x && perms.canSeeEnrollment(a, e));
}
// 孩子在某个班的在读报名（唯一）；家长端「剩余 N 课时」的取数点
function enrollmentOf(clsId, sid) {
  const a = actor();
  if (!perms.canSeeClass(a, Number(clsId))) return null;
  const e = enrollmentRawOf(clsId, sid);
  return (e && perms.canSeeEnrollment(a, e)) ? e : null;
}
function enrollmentCreate(data) {
  const err = deny('term.manage');
  if (err) return { ok: false, msg: err };
  const d = data || {};
  const cls = classes.classRaw(d.clsId);
  if (!cls) return { ok: false, msg: '班级不存在' };
  if (!students.studentRaw(d.studentId)) return { ok: false, msg: '学生不存在' };
  if (enrollmentRawOf(cls.id, d.studentId)) return { ok: false, msg: '该学生已在本班在读，请直接调整课时' };
  const e = schema.normalizeEnrollment({
    studentId: d.studentId, clsId: cls.id,
    termId: d.termId || cls.termId,
    totalHours: d.totalHours, usedHours: d.usedHours,
    status: d.status, carriedFrom: d.carriedFrom,
    // 个人进度默认跟班级走（班级批量动作记在 defFreeMode 上），开账时可显式覆盖
    freeMode: d.freeMode !== undefined ? d.freeMode : cls.defFreeMode
  }, org(), now());
  const ev = schema.validate('enrollment', e);
  if (ev) return { ok: false, msg: ev };
  e.id = core.nextId();
  // 开账必须留流水（D2）：结转 carry_in / 转班 transfer / 普通开账 enroll，
  // 自动补账也走这里（见 consumeHours），漏一处流水账面对不上（V17）。
  // 开账 + 流水同事务，落盘失败整体回滚。
  return core.tx(() => {
    if (!pushSaved('enrollments', e)) return { ok: false, msg: core.SAVE_FAIL };
    const remain = (e.totalHours || 0) - (e.usedHours || 0);
    const lr = ledger.append({
      studentId: e.studentId, clsId: e.clsId, enrollmentId: e.id,
      delta: remain, balance: remain,
      type: d.ledgerType || 'enroll',
      refType: 'enrollment', refId: e.carriedFrom || 0,
      note: d.ledgerNote || ('开课时账：共 ' + (e.totalHours || 0) + ' 次，已用 ' + (e.usedHours || 0) + ' 次')
    });
    if (lr.ok === false) return { ok: false, msg: lr.msg };
    return { ok: true, item: e };
  });
}
function enrollmentUpdate(id, patch) {
  const err = deny('term.manage');
  if (err) return { ok: false, msg: err };
  const e = enrollmentRaw(id);
  if (!e) return { ok: false, msg: '报名不存在' };
  const next = schema.normalizeEnrollment(Object.assign({}, e, patch), org(), now());
  const ev = schema.validate('enrollment', next);
  if (ev) return { ok: false, msg: ev };
  next.id = e.id; next.updatedAt = now();
  if (!applyEdit('enrollments', e, next)) return { ok: false, msg: core.SAVE_FAIL };
  return { ok: true, item: e };
}
function enrollmentRemove(id) {
  const err = deny('term.manage');
  if (err) return { ok: false, msg: err };
  const e = enrollmentRaw(id);
  if (!e) return { ok: false, msg: '报名不存在' };
  if (!applyEdit('enrollments', e, markRemoved({}, now()))) return { ok: false, msg: core.SAVE_FAIL };
  return { ok: true };
}
// 调整课时（D1）：续费 +N、送课 +N、扣课 -N 都走这里，备注必填——
// 这是最容易「事后说不清」的一笔账，流水凭证就是为它存在的。
// 只调 totalHours（购买口径），已用不动；非 active 的账（已结转/转班/流失）不许再动。
function enrollmentAdjust(id, delta, note) {
  const err = deny('term.manage');
  if (err) return { ok: false, msg: err };
  const e = enrollmentRaw(id);
  if (!e) return { ok: false, msg: '课时账不存在' };
  if (e.removed) return { ok: false, msg: '课时账不存在' };
  if (e.status !== 'active') return { ok: false, msg: '该账已结转/转班/停用，不能再调整，请在新的账上操作' };
  const d = Math.round(Number(delta) || 0);
  if (!d) return { ok: false, msg: '调整课时不能为 0' };
  const reason = schema.str(note).trim();
  if (!reason) return { ok: false, msg: '请填写调整原因（家长对账时要看得懂）' };
  const total = (e.totalHours || 0) + d;
  if (total < 0) return { ok: false, msg: '调整后总课时不能为负' };
  return core.tx(() => {
    const prev = e.totalHours;
    if (!applyEdit('enrollments', e, { totalHours: total, updatedAt: now() })) {
      return { ok: false, msg: core.SAVE_FAIL };
    }
    const lr = ledger.append({
      studentId: e.studentId, clsId: e.clsId, enrollmentId: e.id,
      delta: d, balance: total - (e.usedHours || 0),
      type: 'adjust', note: reason
    });
    if (lr.ok === false) {
      e.totalHours = prev;   // 事务里内存已回滚，这里只是双保险
      return { ok: false, msg: lr.msg };
    }
    return { ok: true, item: e };
  });
}

// 消课：结转制班级每录一条成果记录 = 消 1 课时。
// 没有报名关系时自动补一条（未购课 total=0，管理员随后补录购买课时），保证课时账不失忆。
// 返回 { ok }，落盘失败时把刚加的课时撤回去——账上多扣一节课比少扣更难查。
// 消课 + 自动补账 + 流水全部同事务（V17：自动补账也必须留痕，否则流水与账面对不上）。
// opts.type/note 给还原记录（restore）复用：同一动作，不同凭证类型。
function consumeHours(rec, opts) {
  const cls = classes.classRaw(rec.cid);
  if (!cls || cls.mode !== 'carry') return { ok: true, skipped: true };
  const o = opts || {};
  return core.tx(() => {
    let en = enrollmentRawOf(cls.id, rec.sid);
    if (!en) {
      en = schema.normalizeEnrollment({
        studentId: rec.sid, clsId: cls.id, termId: cls.termId,
        totalHours: 0, usedHours: 0, status: 'active'
      }, org(), now());
      en.id = core.nextId();
      core.coll('enrollments').push(en);
      const lr0 = ledger.append({
        studentId: en.studentId, clsId: en.clsId, enrollmentId: en.id,
        delta: 0, balance: 0, type: 'enroll',
        note: '未开账先录课，自动补账（课时 0）——请负责人尽快开课时账'
      });
      if (lr0.ok === false) return { ok: false, msg: lr0.msg };
    }
    const prev = en.usedHours;
    en.usedHours = (en.usedHours || 0) + 1;
    en.updatedAt = now();
    const lr = ledger.append({
      studentId: en.studentId, clsId: en.clsId, enrollmentId: en.id,
      delta: -1, balance: (en.totalHours || 0) - en.usedHours,
      type: o.type || 'consume', refType: 'record', refId: rec.id || 0,
      note: o.note || '录课消 1 课时'
    });
    if (lr.ok === false) return { ok: false, msg: lr.msg };
    if (!core.persist('enrollments')) return { ok: false, msg: core.SAVE_FAIL };
    return { ok: true };
  });
}

// 退课时（V1）：删记录/换出班级时把已扣的那节退回报名，type 用 'remove'（删记录退课时）。
// 没账/不是 carry 班/课时已是 0 时静默跳过（skipped: true）——没有账就不存在退账。
function unconsumeHours(rec, opts) {
  const cls = classes.classRaw(rec.cid);
  if (!cls || cls.mode !== 'carry') return { ok: true, skipped: true };
  const o = opts || {};
  const en = enrollmentRawOf(cls.id, rec.sid);
  if (!en) return { ok: true, skipped: true };
  const prev = en.usedHours;
  if (prev <= 0) return { ok: true, skipped: true };
  return core.tx(() => {
    en.usedHours = prev - 1;
    en.updatedAt = now();
    const lr = ledger.append({
      studentId: en.studentId, clsId: en.clsId, enrollmentId: en.id,
      delta: 1, balance: (en.totalHours || 0) - en.usedHours,
      type: o.type || 'remove', refType: 'record', refId: rec.id || 0,
      note: o.note || '删记录退回 1 课时'
    });
    if (lr.ok === false) {
      en.usedHours = prev;
      return { ok: false, msg: lr.msg };
    }
    if (!core.persist('enrollments')) {
      en.usedHours = prev;
      return { ok: false, msg: core.SAVE_FAIL };
    }
    return { ok: true };
  });
}

// 个人进度模式（学生级）：1 = 该生此班课次不跟班级走。录入页开关调这里；
// 权限用 enroll.mode（老师限自己带的班），term.manage 会把录课的老师全拦在外面。
function setStudentMode(id, free) {
  const e = enrollmentRaw(Number(id));
  if (!e || e.removed) return { ok: false, msg: '课时账不存在' };
  if (e.status !== 'active') return { ok: false, msg: '该账已结转/转班/停用，不能再改' };
  const err = deny('enroll.mode', { clsId: e.clsId });
  if (err) return { ok: false, msg: err };
  const flag = free ? 1 : 0;
  if ((e.freeMode || 0) === flag) return { ok: true, item: e, changed: false };
  const next = schema.normalizeEnrollment(Object.assign({}, e, { freeMode: flag }), org(), now());
  next.id = e.id; next.updatedAt = now();
  if (!applyEdit('enrollments', e, next)) return { ok: false, msg: core.SAVE_FAIL };
  return { ok: true, item: e, changed: true };
}

// 班级批量动作：「全班设为个人进度 / 全班恢复跟班」。只是批量改每张账的 freeMode 标记 +
// 记下班级默认（defFreeMode，之后开账自动继承）；运行时判断永远只看账上的标记，两层不打架。
function setClassProgressMode(clsId, free) {
  const err = deny('enroll.mode');
  if (err) return { ok: false, msg: err };
  const cls = classes.classRaw(Number(clsId));
  if (!cls) return { ok: false, msg: '班级不存在' };
  // 空目标的 scoped 预判放行了老师，这里必须按具体班再拦一次——老师只能批量改自己带的班
  if (!perms.canSeeClass(actor(), cls.id)) return { ok: false, msg: '班级不在你的管理范围内' };
  const flag = free ? 1 : 0;
  return core.tx(() => {
    const touched = [];
    oc('enrollments').forEach(e => {
      if (e.clsId === cls.id && e.status === 'active' && !e.removed) {
        touched.push({ e, prev: e.freeMode });
        e.freeMode = flag; e.updatedAt = now();
      }
    });
    const prevDef = cls.defFreeMode, prevUpd = cls.updatedAt;
    cls.defFreeMode = flag; cls.updatedAt = now();
    if (!core.persist('enrollments') || !core.persist('classes')) {
      touched.forEach(x => { x.e.freeMode = x.prev; x.e.updatedAt = now(); });
      cls.defFreeMode = prevDef; cls.updatedAt = prevUpd;
      return { ok: false, msg: core.SAVE_FAIL };
    }
    return { ok: true, changed: touched.length, defFreeMode: flag };
  });
}

module.exports = {
  enrollmentList, enrollmentGet, enrollmentRaw, enrollmentRawOf, enrollmentsOfStudent, enrollmentsOfClass, enrollmentOf,
  enrollmentCreate, enrollmentUpdate, enrollmentRemove, enrollmentAdjust, consumeHours, unconsumeHours,
  setStudentMode, setClassProgressMode
};
