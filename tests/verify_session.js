// tests/verify_session.js —— 课次（session）专项验证
//
// 守三件事：
//   1. 节点由老师手动「结清」推进，不由自然日自动切换：
//      同一节课两个老师分两天录，三状态/统计口径都按课次算，跨天不串课。
//   2. 结清 = 发布本次未发布记录 + 课次 +1（一个事务）；不要求全员录完（请假/缺席略过）。
//   3. 补录：录入可显式归入更早的课次；最多只能「新开」一节（当前+1，选中即推进班级课次）；
//      跳两格以上拒绝；编辑不改课次。
// 外加：v6→v7 迁移（老记录按「同班同一天 = 同一课」补算）与家长无权结清。
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const schema = require('../utils/db/schema');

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

// 建班 + 建学生 + 录一条记录的快捷路径（owner 身份）
function setup() {
  const db = freshDb();
  db.init();
  const cls = db.classes.create({ name: '测试班' }).item;
  const stu = db.students.create({ name: '周诺昭', clsIds: [cls.id] }).item;
  return { db, cls, stu };
}

/* ================= A. 新装与录入盖课次 ================= */
console.log('\n【A. 录入盖课次】');
let t = setup();
ok('新班级 session 从 1 开始', () => {
  assert.strictEqual(t.cls.session, 1);
});
ok('新建记录自动盖上班级当前课次', () => {
  const r = t.db.records.save({ cls: t.cls.id, sid: t.stu.id, score: 90, note: '好' }, false);
  assert.ok(r.ok, r.msg);
  assert.strictEqual(r.record.session, 1);
});
ok('补录显式传更早课次：合法', () => {
  const r = t.db.records.save({ cls: t.cls.id, sid: t.stu.id, score: 80, session: 1 }, false);
  assert.ok(r.ok, r.msg);
  assert.strictEqual(r.record.session, 1);
});

/* ================= B. 结清 ================= */
console.log('\n【B. 结清本次课】');
t = setup();
t.db.records.save({ cls: t.cls.id, sid: t.stu.id, score: 90 }, false);
ok('结清：发布未发布记录 + 课次 +1', () => {
  const out = t.db.records.settle(t.cls.id);
  assert.ok(out.ok, out.msg);
  assert.strictEqual(out.session, 2);
  assert.strictEqual(out.sent, 1);
  const rec = t.db.records.list()[0];
  assert.strictEqual(rec.sent, true, '记录应已发布');
  assert.strictEqual(rec.session, 1, '记录课次不变');
});
ok('结清后新课次是干净的空白批次', () => {
  const cur = t.db.classes.get(t.cls.id).session;
  const recs = t.db.records.ofClass(t.cls.id).filter(r => r.session === cur);
  assert.strictEqual(recs.length, 0);
});
ok('空课次也能结清（这周没上课直接跳过）', () => {
  const out = t.db.records.settle(t.cls.id);
  assert.ok(out.ok, out.msg);
  assert.strictEqual(out.session, 3);
  assert.strictEqual(out.sent, 0);
});
ok('补录上一课合法；「新开」= 当前+1 放行并推进班级课次；跳两格拒绝', () => {
  const r2 = t.db.records.save({ cls: t.cls.id, sid: t.stu.id, score: 88, session: 2 }, false);
  assert.ok(r2.ok, r2.msg);
  assert.strictEqual(r2.record.session, 2);
  // 新开：结清到第 3 课后允许归入第 4 课（一天连上两节不用先结清），班级课次随之推进到 4
  const jump = t.db.records.save({ cls: t.cls.id, sid: t.stu.id, score: 88, session: 4 }, false);
  assert.ok(jump.ok, jump.msg);
  assert.strictEqual(jump.record.session, 4);
  assert.strictEqual(t.db.classes.get(t.cls.id).session, 4, '开新课后班级课次必须推进');
  // 只允许 +1：再往后跳（第 6 课）必须拒绝，防止统计口径悄悄错位
  const bad = t.db.records.save({ cls: t.cls.id, sid: t.stu.id, score: 88, session: 6 }, false);
  assert.strictEqual(bad.ok, false, '跳两格以上的课次必须拒绝');
  assert.ok(/课次/.test(bad.msg));
});

/* ================= C. 三状态按课次算（跨天不串课） ================= */
console.log('\n【C. 跨天录同一课不串课】');
t = setup();
const c1 = t.cls;
t.db.records.save({ cls: c1.id, sid: t.stu.id, score: 90, note: '第一天完成练习', date: '2026-11-04' }, true);  // 第一天录+发
t.db.records.save({ cls: c1.id, sid: t.stu.id, score: 95, note: '第二天巩固', date: '2026-11-05' }, false); // 第二天接着录同一课
ok('同课跨天两条记录同属一个课次', () => {
  const recs = t.db.records.ofClass(c1.id);
  assert.strictEqual(recs.length, 2);
  assert.ok(recs.every(r => r.session === 1), '未结清前都是第 1 课');
});
ok('编辑记录不改课次（结清后改老记录的分数）', () => {
  t.db.records.settle(c1.id);                      // 结清 → 课次 2
  const old = t.db.records.ofClass(c1.id).find(r => r.session === 1);
  const out = t.db.records.save({ rid: old.id, cls: c1.id, sid: t.stu.id, score: 99 }, false);
  assert.ok(out.ok, out.msg);
  assert.strictEqual(out.record.session, 1, '编辑后课次必须还是 1');
  assert.strictEqual(out.record.score, 99);
});

/* ================= D. 权限 ================= */
console.log('\n【D. 结清权限】');
t = setup();
t.db.records.save({ cls: t.cls.id, sid: t.stu.id, score: 90 }, false);
// 切到家长身份：建家长（人+成员一体），再切换当前身份
const pMem = t.db.users.create({ name: '家长甲', role: 'parent', studentIds: [t.stu.id] });
assert.ok(pMem.ok, pMem.msg);
t.db.users.switchTo(pMem.item.userId);
ok('家长不能结清', () => {
  const out = t.db.records.settle(t.cls.id);
  assert.strictEqual(out.ok, false);
});
ok('家长结清也不会改掉课次', () => {
  assert.strictEqual(t.db.classes.get(t.cls.id).session, 1);
});
t.db.users.switchHome();

/* ================= E. v6→v7 迁移：老记录按日期归课次 ================= */
console.log('\n【E. 迁移补算课次】');
ok('老数据按「同班同一天 = 同一课」归组，班级对齐最新一课', () => {
  const stamp = Date.now();
  const classes = [
    schema.normalizeClass({ id: 1, name: '老班' }, 'org1', stamp)
  ];
  const records = [
    schema.normalizeRecord({ id: 1, sid: 1, cid: 1, date: '2026-10-10', score: 80 }, 'org1', stamp),
    schema.normalizeRecord({ id: 2, sid: 2, cid: 1, date: '2026-10-10', score: 85 }, 'org1', stamp),
    schema.normalizeRecord({ id: 3, sid: 1, cid: 1, date: '2026-10-12', score: 90 }, 'org1', stamp),
    schema.normalizeRecord({ id: 4, sid: 1, cid: 1, date: '2026-10-15', score: 95 }, 'org1', stamp)
  ];
  schema.assignRecordSessions(classes, records);
  assert.deepStrictEqual(records.map(r => r.session), [1, 1, 2, 3], '同一天的归同一课');
  assert.strictEqual(classes[0].session, 3, '班级对齐到最新一课');
});
ok('迁移幂等：重跑结果不变', () => {
  const stamp = Date.now();
  const classes = [schema.normalizeClass({ id: 1, name: '老班' }, 'org1', stamp)];
  const records = [
    schema.normalizeRecord({ id: 1, sid: 1, cid: 1, date: '2026-10-10', score: 80 }, 'org1', stamp),
    schema.normalizeRecord({ id: 2, sid: 1, cid: 1, date: '2026-10-12', score: 90 }, 'org1', stamp)
  ];
  schema.assignRecordSessions(classes, records);
  const first = records.map(r => r.session);
  schema.assignRecordSessions(classes, records);
  assert.deepStrictEqual(records.map(r => r.session), first);
  assert.strictEqual(classes[0].session, 2);
});
ok('已有 session 的记录不被重算（混合数据安全）', () => {
  const stamp = Date.now();
  const classes = [schema.normalizeClass({ id: 1, name: '班', session: 2 }, 'org1', stamp)];
  const records = [
    schema.normalizeRecord({ id: 1, sid: 1, cid: 1, date: '2026-10-10', score: 80, session: 1 }, 'org1', stamp),
    schema.normalizeRecord({ id: 2, sid: 1, cid: 1, date: '2026-10-11', score: 90 }, 'org1', stamp)
  ];
  schema.assignRecordSessions(classes, records);
  assert.strictEqual(records[0].session, 1, '已标注的保持原样');
  assert.strictEqual(records[1].session, 2, '未标注的按日期序补算');
});

/* ================= F. 版本号 ================= */
console.log('\n【F. schema 版本】');
ok('schema.VERSION 不低于 7（课次从 v7 起）', () => {
  assert.ok(schema.VERSION >= 7);
});
ok('normalizeClass 的 session 兜底不小于 1', () => {
  const c = schema.normalizeClass({ id: 9, name: 'x', session: 0 }, 'org1', Date.now());
  assert.strictEqual(c.session, 1);
});

/* ================= G. 结清按钮只在本次课有记录时出现 ================= */
// 真机 2026-11-07：第 2 次课一条没录，下面班级记录全是第 1 课的，却赫然摆着
// 「结清本次课 · 进入第 3 次课」。空课次没有成果可收尾，按钮不该出现。
console.log('\n【G. 结清按钮显隐（页面层）】');
let modalCalls = 0;
Object.assign(global.wx, {
  setNavigationBarTitle() {},
  showToast() {},
  showModal(o) { modalCalls++; if (o && o.success) o.success({ confirm: true }); }
});

const gdb = freshDb();
gdb.init();
const gCls = gdb.classes.create({ name: '按钮显隐班' }).item;
const gStu = gdb.students.create({ name: '周诺昭', clsIds: [gCls.id] }).item;
// 先造往期记录再结清：当前是空的第 2 课，历史里有记录（复刻真机截图）
gdb.records.save({ cls: gCls.id, sid: gStu.id, score: 90, note: '第1课' }, false);
gdb.records.settle(gCls.id);

// 用假 Page 真加载页面，跑 render() 拿到真实 setData 结果，比正则盯源码更靠得住
let pageCfg = null;
global.Page = c => { pageCfg = c; };
const clsPagePath = require.resolve('../pages/cls/cls.js');
delete require.cache[clsPagePath];
require('../pages/cls/cls.js');
function clsPage(id) {
  const p = Object.assign({}, pageCfg);
  p.data = JSON.parse(JSON.stringify(pageCfg.data));
  p.clsId = id;
  p.setData = function (o, cb) {
    Object.keys(o).forEach(k => { p.data[k] = o[k]; });
    if (cb) cb.call(p);
  };
  return p;
}
const page = clsPage(gCls.id);

ok('本次课零记录：结清按钮不出现（下面全是往期记录）', () => {
  page.render();
  assert.strictEqual(page.data.sess, 2);
  assert.ok(page.data.allCount >= 1, '历史记录确实存在');
  assert.strictEqual(page.data.hasCurRecs, false);
});
ok('往期课次补录不算本次录了，按钮仍不出现', () => {
  gdb.records.save({ cls: gCls.id, sid: gStu.id, score: 70, session: 1 }, false);
  page.render();
  assert.strictEqual(page.data.hasCurRecs, false);
});
ok('本次课录 1 条 → 按钮出现且待发布数正确', () => {
  gdb.records.save({ cls: gCls.id, sid: gStu.id, score: 88 }, false);
  page.render();
  assert.strictEqual(page.data.hasCurRecs, true);
  assert.strictEqual(page.data.pending, 1);
});
ok('本次课录多条 → 按钮照常出现', () => {
  gdb.records.save({ cls: gCls.id, sid: gStu.id, score: 92 }, false);
  gdb.records.save({ cls: gCls.id, sid: gStu.id, score: 95 }, true);
  page.render();
  assert.strictEqual(page.data.hasCurRecs, true);
  assert.strictEqual(page.data.pending, 2);
});
ok('结清推进到下一课后，空白新课次又把按钮收起来', () => {
  const out = gdb.records.settle(gCls.id);
  assert.ok(out.ok, out.msg);
  page.render();
  assert.strictEqual(page.data.sess, 3);
  assert.strictEqual(page.data.hasCurRecs, false);
});
ok('空课次被调起 sendAll 也不推进课次、不弹确认框', () => {
  assert.strictEqual(page.data.canSettle, true, 'owner 本来有权限，测的才是记录数这道闸');
  const before = gdb.classes.get(gCls.id).session;
  const modals = modalCalls;
  page.sendAll();
  assert.strictEqual(gdb.classes.get(gCls.id).session, before);
  assert.strictEqual(modalCalls, modals);
});
ok('wxml 由 hasCurRecs 守卫按钮，按钮消失时给一句说明', () => {
  const wxml = fs.readFileSync(path.join(__dirname, '../pages/cls/cls.wxml'), 'utf8');
  assert.ok(/wx:if="\{\{hasCurRecs\}\}"[^>]*class="sendbtn/.test(wxml),
    '结清按钮必须受本次记录数控制');
  assert.ok(/wx:else class="hint settlehint"/.test(wxml));
  const js = fs.readFileSync(path.join(__dirname, '../pages/cls/cls.js'), 'utf8');
  assert.ok(/hasCurRecs: curCount > 0/.test(js));
  assert.ok(/if \(!recs\.length\)/.test(js));
});

/* ================= H. 个人进度模式（freeMode） ================= */
// 因材施教：同一班里有人跟班、有人按自己进度。标记落在课时账（freeMode）上，
// 班级批量动作只是批量改标记 + 记默认（defFreeMode），运行时判断永远只看账。
console.log('\n【H. 个人进度模式】');
t = setup();
const enH = t.db.enrollments.create({ clsId: t.cls.id, studentId: t.stu.id, totalHours: 5 });
assert.ok(enH.ok, enH.msg);
ok('默认跟班：跳两格以上的课次仍拒绝', () => {
  const bad = t.db.records.save({ cls: t.cls.id, sid: t.stu.id, score: 80, session: 3 }, false);
  assert.strictEqual(bad.ok, false);
});
ok('切个人进度后：任意跳号放行', () => {
  const m = t.db.enrollments.setMode(enH.item.id, true);
  assert.ok(m.ok, m.msg);
  const r = t.db.records.save({ cls: t.cls.id, sid: t.stu.id, score: 88, session: 7 }, false);
  assert.ok(r.ok, r.msg);
  assert.strictEqual(r.record.session, 7);
});
ok('个人进度不推进班级课次计数', () => {
  assert.strictEqual(t.db.classes.get(t.cls.id).session, 1);
});
ok('studentProgress：free/last/remain 取数正确', () => {
  const pr = t.db.records.progress(t.cls.id, t.stu.id);
  assert.strictEqual(pr.free, true);
  assert.strictEqual(pr.last, 7);
  assert.strictEqual(pr.remain, 5);
  assert.ok(pr.enId > 0);
});
ok('恢复跟班后跳号重新被拦', () => {
  const m = t.db.enrollments.setMode(enH.item.id, false);
  assert.ok(m.ok, m.msg);
  const bad = t.db.records.save({ cls: t.cls.id, sid: t.stu.id, score: 80, session: 9 }, false);
  assert.strictEqual(bad.ok, false);
});
ok('班级批量动作：全建制改标记 + 新开账继承默认', () => {
  const stu2 = t.db.students.create({ name: '乙', clsIds: [t.cls.id] }).item;
  const out = t.db.enrollments.setClassMode(t.cls.id, true);
  assert.ok(out.ok, out.msg);
  assert.strictEqual(out.changed, 1, ' stu1 已有账');
  const en2 = t.db.enrollments.create({ clsId: t.cls.id, studentId: stu2.id, totalHours: 10 });
  assert.ok(en2.ok, en2.msg);
  assert.strictEqual(en2.item.freeMode, 1, '新账继承班级默认（个人进度）');
  const back = t.db.enrollments.setClassMode(t.cls.id, false);
  assert.ok(back.ok && back.defFreeMode === 0);
});
ok('权限：老师能给自带班学生切个人进度，家长被拒', () => {
  // 建成员是管理员动作：先以 owner 建好老师/家长，再切换身份验证
  const tea = t.db.users.create({ name: '老师丙', role: 'teacher', clsIds: [t.cls.id] });
  assert.ok(tea.ok, tea.msg);
  const pMem = t.db.users.create({ name: '家长丙', role: 'parent', studentIds: [t.stu.id] });
  assert.ok(pMem.ok, pMem.msg);
  t.db.users.switchTo(tea.item.userId);
  const m = t.db.enrollments.setMode(enH.item.id, true);
  assert.ok(m.ok, m.msg);
  t.db.users.switchTo(pMem.item.userId);
  const m2 = t.db.enrollments.setMode(enH.item.id, false);
  assert.strictEqual(m2.ok, false, '家长只读，不能改进度模式');
  t.db.users.switchHome();
});
ok('schema：班级 defFreeMode / 账 freeMode 默认 0（老数据无感）', () => {
  const stamp = Date.now();
  assert.strictEqual(schema.normalizeClass({ id: 1, name: 'x' }, 'org1', stamp).defFreeMode, 0);
  assert.strictEqual(schema.normalizeEnrollment({ id: 1, studentId: 1, clsId: 1 }, 'org1', stamp).freeMode, 0);
});

console.log('\n全部 ' + pass + ' 项课次断言通过');
if (process.env.EXIT_STRICT) process.exit(0);
