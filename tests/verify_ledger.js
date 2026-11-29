// tests/verify_ledger.js —— 课时账本专项验证（方案 docs/ledger-plan-2026-11-29.md，P0 批次）
// 覆盖：开账（含初始已用）/ 消课 / 删记录退课时 / 还原补扣 / 换班搬课时 / 调整课时 /
//       转班带课时 / 结转 carry_in / 归档闸门 / 超耗 / 缴费权限 / 账面-流水全局一致性
const assert = require('assert');

/* ---------- 模拟 wx 存储 ---------- */
const mem = {};
global.wx = {
  getStorageSync: k => (k in mem ? JSON.parse(JSON.stringify(mem[k])) : ''),
  setStorageSync: (k, v) => { mem[k] = JSON.parse(JSON.stringify(v)); },
  removeStorageSync: k => { delete mem[k]; }
};

function freshDb() {
  Object.keys(require.cache).forEach(k => {
    if (k.indexOf('utils\\db') > -1 || k.indexOf('utils/db') > -1) delete require.cache[k];
  });
  return require('../utils/db');
}

let pass = 0;
const ok = (name, fn) => { fn(); pass++; console.log('  ✓ ' + name); };

console.log('\n【课时账本 ledger】');
let db = freshDb();
db.init();

// 场景：负责人 t1 + 结转制班级 + 两个学生
let cls, cls2, s1, s2, en1;
ok('准备：结转制班级 + 学生 + 开账（总 20 / 已用 7）', () => {
  const t = db.terms.list().find(x => x.builtIn);
  const r = db.classes.create({ name: '硬笔账本班', termId: t.id, mode: 'carry' });
  assert.ok(r.ok, r.msg);
  cls = r.item;
  s1 = db.students.create({ name: '账本甲', clsIds: [cls.id] }).item;
  s2 = db.students.create({ name: '账本乙', clsIds: [] }).item;
  const er = db.enrollments.create({ studentId: s1.id, clsId: cls.id, totalHours: 20, usedHours: 7 });
  assert.ok(er.ok, er.msg);
  en1 = er.item;
});

ok('开账留流水：enroll 事件，balance = 13（初始已用生效，V18 在途账迁移）', () => {
  const evs = db.ledger.ofEnrollment(en1.id);
  assert.strictEqual(evs.length, 1);
  assert.strictEqual(evs[0].type, 'enroll');
  assert.strictEqual(evs[0].delta, 13);
  assert.strictEqual(evs[0].balance, 13);
  assert.ok(evs[0].note, '流水必须带人话备注');
});

let rid1;
ok('录课消课：used 7→8，consume 事件 balance=12（账面=流水）', () => {
  const r = db.records.save({ sid: s1.id, cls: cls.id, course: '硬笔', score: 90, tag: '优秀', note: '好' }, false);
  assert.ok(r.ok, r.msg);
  rid1 = r.rid;
  assert.strictEqual(db.enrollments.get(en1.id).usedHours, 8);
  const evs = db.ledger.ofEnrollment(en1.id);
  assert.strictEqual(evs[0].type, 'consume');
  assert.strictEqual(evs[0].delta, -1);
  assert.strictEqual(evs[0].balance, 12);
  assert.strictEqual(evs[0].refType, 'record');
  assert.strictEqual(evs[0].refId, rid1);
});

ok('删记录退课时（V1）：used 8→7，remove 事件留痕', () => {
  const r = db.records.remove(rid1);
  assert.ok(r.ok, r.msg);
  assert.strictEqual(db.enrollments.get(en1.id).usedHours, 7);
  const evs = db.ledger.ofEnrollment(en1.id);
  assert.strictEqual(evs[0].type, 'remove');
  assert.strictEqual(evs[0].delta, 1);
  assert.strictEqual(evs[0].balance, 13);
});

ok('回收站还原补扣（V1 对称）：used 7→8，restore 事件留痕', () => {
  const r = db.records.restore(rid1);
  assert.ok(r.ok, r.msg);
  assert.strictEqual(db.enrollments.get(en1.id).usedHours, 8);
  const evs = db.ledger.ofEnrollment(en1.id);
  assert.strictEqual(evs[0].type, 'restore');
  assert.strictEqual(evs[0].delta, -1);
  assert.strictEqual(evs[0].balance, 12);
});

ok('编辑换班搬课时（V2）：旧班退回、新班补扣，双向流水', () => {
  const r2 = db.classes.create({ name: '硬笔账本二班', termId: db.terms.list().find(x => x.builtIn).id, mode: 'carry' });
  assert.ok(r2.ok, r2.msg);
  cls2 = r2.item;
  const ur = db.students.update(s1.id, { clsIds: [cls.id, cls2.id] });
  assert.ok(ur.ok, ur.msg);
  const er = db.records.save({ rid: rid1, sid: s1.id, cls: cls2.id, course: '硬笔', score: 88, tag: '良好', note: '改' }, false);
  assert.ok(er.ok, er.msg);
  // 旧班（ enroll 1 张账，无消课后 used 回 7）：新班自动补账 total=0 → used=1
  assert.strictEqual(db.enrollments.get(en1.id).usedHours, 7);
  const enNew = db.enrollments.of(cls2.id, s1.id);
  assert.ok(enNew, '新班应自动补账');
  assert.strictEqual(enNew.usedHours, 1);
  const evOld = db.ledger.ofEnrollment(en1.id)[0];
  const evNew = db.ledger.ofEnrollment(enNew.id)[0];
  assert.strictEqual(evOld.type, 'remove');
  assert.strictEqual(evNew.type, 'consume');
});

ok('调整课时（D1）：续费 +10、原因必填、账面与流水同步', () => {
  const bad = db.enrollments.adjust(en1.id, 0, 'x');
  assert.ok(!bad.ok, '0 次调整应被拒');
  const noNote = db.enrollments.adjust(en1.id, 10, '');
  assert.ok(!noNote.ok, '无原因应被拒');
  const r = db.enrollments.adjust(en1.id, 10, '续费第 3 期');
  assert.ok(r.ok, r.msg);
  assert.strictEqual(db.enrollments.get(en1.id).totalHours, 30);
  const evs = db.ledger.ofEnrollment(en1.id);
  assert.strictEqual(evs[0].type, 'adjust');
  assert.strictEqual(evs[0].delta, 10);
  assert.strictEqual(evs[0].balance, 30 - 7);
});

ok('转班带课时（D5）：旧账 transferred、新账 carry_in、clsIds 同步增删', () => {
  const before = db.enrollments.get(en1.id);
  assert.strictEqual(before.usedHours, 7);
  const r3 = db.classes.create({ name: '硬笔账本三班', termId: db.terms.list().find(x => x.builtIn).id, mode: 'carry' });
  assert.ok(r3.ok, r3.msg);
  const r = db.terms.transferStudent(s1.id, cls.id, r3.item.id, { exitOld: true });
  assert.ok(r.ok, r.msg);
  assert.strictEqual(r.remain, 23);
  assert.strictEqual(db.enrollments.get(en1.id).status, 'transferred');
  const en2 = db.enrollments.of(r3.item.id, s1.id);
  assert.ok(en2 && en2.id !== en1.id, '应开新账');
  assert.strictEqual(en2.totalHours, 23);
  assert.strictEqual(en2.usedHours, 0);
  assert.strictEqual(en2.carriedFrom, en1.id);
  const evs = db.ledger.ofEnrollment(en2.id);
  assert.strictEqual(evs[0].type, 'transfer');
  assert.strictEqual(evs[0].balance, 23);
  const s = db.students.get(s1.id);
  assert.ok(s.clsIds.indexOf(cls.id) < 0, '应已移出旧班');
  assert.ok(s.clsIds.indexOf(r3.item.id) > -1);
});

ok('已转班的账不能再调整（防止在死账上续费）', () => {
  const r = db.enrollments.adjust(en1.id, 5, '不应该成功');
  assert.ok(!r.ok);
});

ok('结转 carry_in + 移出旧班（V6）：剩余 22 带入新学期', () => {
  const t0 = db.terms.create({ name: '账本秋季班' }).item;
  db.terms.update(t0.id, { status: 'active' });
  const c0 = db.classes.create({ name: '结转源班', termId: t0.id, mode: 'carry' }).item;
  const s3 = db.students.create({ name: '结转丙', clsIds: [c0.id] }).item;
  db.enrollments.create({ studentId: s3.id, clsId: c0.id, totalHours: 20, usedHours: 9 });
  const plan = {
    termId: t0.id,
    newTerm: { name: '账本春季班', startDate: '2027-02-20' },
    classes: [{ name: '结转源班', teacherId: db.members.list()[0].id, decision: 'carry', courses: [],
      students: [{ sid: s3.id, act: 're', enId: db.enrollments.of(c0.id, s3.id).id, remain: 11 }] }]
  };
  const r = db.terms.settle(plan);
  assert.ok(r.ok, r.msg);
  const nt = db.terms.list().find(x => x.name === '账本春季班');
  const nc = db.classes._all().find(c => c.termId === nt.id && c.name === '结转源班');
  const enN = db.enrollments.of(nc.id, s3.id);
  assert.ok(enN, '续报报名应存在');
  assert.strictEqual(enN.totalHours, 11);
  assert.strictEqual(enN.carriedFrom, db.enrollments.ofClass(c0.id).find(e => e.studentId === s3.id).id);
  const evs = db.ledger.ofEnrollment(enN.id);
  assert.strictEqual(evs[0].type, 'carry_in');
  assert.strictEqual(evs[0].balance, 11);
  const s = db.students.get(s3.id);
  assert.ok(s.clsIds.indexOf(c0.id) < 0, '结转后应移出旧班（V6）');
  assert.ok(s.clsIds.indexOf(nc.id) > -1);
});

ok('归档闸门（V13）：归档学期不能录/删/结清', () => {
  const t0 = db.terms.list().find(x => x.name === '账本秋季班');
  const c0 = db.classes._all().find(c => c.termId === t0.id);
  const s3 = db.students.list().find(x => x.name === '结转丙');
  const ar = db.terms.archive(t0.id);
  assert.ok(ar.ok, ar.msg);
  const r1 = db.records.save({ sid: s3.id, cls: c0.id, course: '硬笔', score: 90, tag: '优秀', note: '不该成功' }, false);
  assert.ok(!r1.ok, '归档学期不能录课');
  const oldRec = db.records.list().find(x => x.cid === c0.id);
  if (oldRec) {
    const r2 = db.records.remove(oldRec.id);
    assert.ok(!r2.ok, '归档学期不能删记录');
  }
  const r3 = db.records.settle(c0.id);
  assert.ok(!r3.ok, '归档学期不能推进课次');
});

ok('超耗（V4）：先上课后交费允许，流水 balance 为负', () => {
  const c = db.classes.create({ name: '超耗班', termId: db.terms.list().find(x => x.builtIn).id, mode: 'carry' }).item;
  const s = db.students.create({ name: '超耗丁', clsIds: [c.id] }).item;
  // 没开账先录：自动补 total=0 的账（V3 自动补账保留）
  const r1 = db.records.save({ sid: s.id, cls: c.id, course: '硬笔', score: 90, tag: '优秀', note: '一' }, false);
  assert.ok(r1.ok, r1.msg);
  const en = db.enrollments.of(c.id, s.id);
  assert.ok(en, '应自动补账');
  const r = db.enrollments.adjust(en.id, 2, '开课时账补录 2 次');
  assert.ok(r.ok, r.msg);
  db.records.save({ sid: s.id, cls: c.id, course: '硬笔', score: 90, tag: '优秀', note: '二' }, false);
  const r3 = db.records.save({ sid: s.id, cls: c.id, course: '硬笔', score: 90, tag: '优秀', note: '三' }, false);
  assert.ok(r3.ok, r3.msg);
  const evs = db.ledger.ofEnrollment(en.id);
  assert.strictEqual(evs[0].balance, -1, 'used 3 > total 2，balance 允许为负（超耗）');
  assert.strictEqual(db.enrollments.get(en.id).usedHours, 3);
});

ok('缴费记录（D3）：负责人可记、老师不可见金额、可软删', () => {
  const en = db.enrollments.of(cls2.id, s1.id);
  const r = db.fees.create({ studentId: s1.id, clsId: cls2.id, enrollmentId: en.id, amount: 200000, date: '2026-11-29', note: '第 3 期学费' });
  assert.ok(r.ok, r.msg);
  assert.strictEqual(db.fees.ofStudent(s1.id).length, 1);
  // 老师不可见缴费（V9：老师不碰钱）
  const tu = db.users.create({ name: '账本李老师', role: 'teacher', clsIds: [cls2.id] });
  assert.ok(tu.ok, tu.msg);
  const tid = db.users.list().find(x => x.name === '账本李老师').id;
  db.users.switchTo(tid);
  assert.strictEqual(db.fees.ofStudent(s1.id).length, 0, '老师不应看到缴费金额');
  assert.ok(db.ledger.ofStudent(s1.id).length > 0, '老师可看自己班的课时流水');
  const denied = db.fees.create({ studentId: s1.id, clsId: cls2.id, amount: 100, date: '2026-11-29', note: '老师记钱应被拒' });
  assert.ok(!denied.ok, '老师无 fee.manage');
  db.users.switchTo('t1');
  const fr = db.fees.remove(db.fees.ofStudent(s1.id)[0].id);
  assert.ok(fr.ok, fr.msg);
  assert.strictEqual(db.fees.ofStudent(s1.id).length, 0, '软删后列表不可见');
});

ok('家长视角：看得到自己孩子的账与流水，看不到别人家', () => {
  const pu = db.users.create({ name: '甲家长', role: 'parent', studentIds: [s1.id] });
  assert.ok(pu.ok, pu.msg);
  const pid = db.users.list().find(x => x.name === '甲家长').id;
  db.users.switchTo(pid);
  const mine = db.ledger.ofStudent(s1.id);
  assert.ok(mine.length > 0, '家长应看到孩子的流水');
  assert.strictEqual(db.enrollments.ofStudent(s2.id).length, 0, '别人孩子的账不可见');
  db.users.switchTo('t1');
});

ok('全局一致性断言（V17）：每张账的余额 == 最后一条流水的 balance', () => {
  db.enrollments.list().forEach(en => {
    if (en.removed) return;
    const evs = db.ledger.ofEnrollment(en.id);
    if (!evs.length) return;                       // 存量老账允许无流水
    const balance = (en.totalHours || 0) - (en.usedHours || 0);
    assert.strictEqual(evs[0].balance, balance,
      '账面与流水不一致：enrollment ' + en.id + ' 账面 ' + balance + ' 流水 ' + evs[0].balance);
  });
});

ok('流水不可改不可删（V16）：审计凭证冻结', () => {
  const facade = db.ledger;
  assert.strictEqual(typeof facade.update, 'undefined', '流水不允许有编辑入口');
  assert.strictEqual(typeof facade.remove, 'undefined', '流水不允许有删除入口');
  const count = db.ledger.list().length;
  assert.ok(count > 0);
});

console.log('\n共 ' + pass + ' 项课时账断言全部通过');
