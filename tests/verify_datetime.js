// verify_datetime.js —— 上课日期/时刻自定义 + 课次「新开」守卫
//   1. normTime：HH:mm 归一化，脏值回落空串
//   2. 保存链路：自定义 date/time 落库；未来日期拒绝；编辑可改日期时刻、也能清空时刻
//   3. 课次「新开」：当前+1 放行并推进班级课次；结清发布范围放宽为 ≤ 当前课次（跳号不落课）
//   4. 页面链路：录入页日期/时刻选择器与 payload；展示端（学生页/报告页）带时刻
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const ROOT = path.join(__dirname, '..');
const schema = require('../utils/db/schema');

/* ---------- 模拟 wx 存储（同 verify_session 的做法：每次测试全新库） ---------- */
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

const tests = [];
const t = (name, fn) => tests.push([name, fn]);

function setup() {
  const db = freshDb();
  db.init();
  const cls = db.classes.create({ name: '测试班' }).item;
  const stu = db.students.create({ name: '小明', clsIds: [cls.id] }).item;
  return { db, cls, stu };
}

t('normTime：合法 HH:mm 归一化补零；脏值/越界回落空串', () => {
  assert.strictEqual(schema.normTime('9:05'), '09:05');
  assert.strictEqual(schema.normTime('09:05'), '09:05');
  assert.strictEqual(schema.normTime('9：5'), '09:05', '全角冒号也要认');
  assert.strictEqual(schema.normTime('24:00'), '');
  assert.strictEqual(schema.normTime('9:60'), '');
  assert.strictEqual(schema.normTime('abc'), '');
  assert.strictEqual(schema.normTime(''), '');
  assert.strictEqual(schema.normTime(null), '');
});

t('保存链路：自定义日期 + 时刻落库，老记录缺省 time 为空串', () => {
  const s = setup();
  const r = s.db.records.save({ cls: s.cls.id, sid: s.stu.id, score: 90, date: '2026-12-01', time: '14:30' }, false);
  assert.ok(r.ok, r.msg);
  assert.strictEqual(r.record.date, '2026-12-01');
  assert.strictEqual(r.record.time, '14:30');
  const old = s.db.records.save({ cls: s.cls.id, sid: s.stu.id, score: 88 }, false);
  assert.ok(old.ok, old.msg);
  assert.strictEqual(old.record.time, '', '老口径（不传时刻）必须回落空串');
});

t('未来日期拒绝；过去日期（补录）放行', () => {
  const s = setup();
  const future = s.db.records.save({ cls: s.cls.id, sid: s.stu.id, date: '2031-01-01', note: 'x' }, false);
  assert.strictEqual(future.ok, false, '晚于今天的日期必须拒绝');
  assert.ok(/日期/.test(future.msg));
  const past = s.db.records.save({ cls: s.cls.id, sid: s.stu.id, date: '2026-11-01', time: '10:00', note: '补录' }, true);
  assert.ok(past.ok, past.msg);
});

t('编辑：日期/时刻可改，时刻可清空（传空串），课次不被挪动', () => {
  const s = setup();
  const r = s.db.records.save({ cls: s.cls.id, sid: s.stu.id, session: 1, date: '2026-12-01', time: '14:30' }, false);
  assert.ok(r.ok, r.msg);
  const u1 = s.db.records.save({ rid: r.rid, cls: s.cls.id, sid: s.stu.id, date: '2026-11-28', time: '09:15', note: '补录改时间' }, false);
  assert.ok(u1.ok, u1.msg);
  assert.strictEqual(u1.record.date, '2026-11-28');
  assert.strictEqual(u1.record.time, '09:15');
  assert.strictEqual(u1.record.session, 1, '编辑不许挪课次');
  const u2 = s.db.records.save({ rid: r.rid, cls: s.cls.id, sid: s.stu.id, time: '' }, false);
  assert.ok(u2.ok, u2.msg);
  assert.strictEqual(u2.record.time, '', '传空串 = 清空时刻');
});

t('课次「新开」：当前+1 放行并推进班级课次；跳两格拒绝', () => {
  const s = setup();
  const a = s.db.records.save({ cls: s.cls.id, sid: s.stu.id, session: 1 }, false);
  assert.ok(a.ok, a.msg);
  const b = s.db.records.save({ cls: s.cls.id, sid: s.stu.id, session: 2 }, false);
  assert.ok(b.ok, b.msg, '新开（1+1=2）必须放行');
  assert.strictEqual(s.db.classes.get(s.cls.id).session, 2, '班级课次必须推进到新开的课次');
  const bad = s.db.records.save({ cls: s.cls.id, sid: s.stu.id, session: 4 }, false);
  assert.strictEqual(bad.ok, false, '跳两格以上必须拒绝');
});

t('结清发布范围 ≤ 当前课次：跳号后结清不会落下前一次课的未发记录', () => {
  const s = setup();
  const a = s.db.records.save({ cls: s.cls.id, sid: s.stu.id, session: 1 }, false);   // 未发布
  assert.ok(a.ok, a.msg);
  const b = s.db.records.save({ cls: s.cls.id, sid: s.stu.id, session: 2 }, false);   // 新开，也未发布
  assert.ok(b.ok, b.msg);
  const st = s.db.records.settle(s.cls.id);
  assert.ok(st.ok, st.msg);
  assert.strictEqual(st.sent, 2, '两次课的未发记录都要发布，不能只发 === 当前课次的');
  assert.strictEqual(s.db.records.get(a.rid).sent, true);
  assert.strictEqual(s.db.records.get(b.rid).sent, true);
});

t('页面链路：录入页日期/时刻选择器 + payload 带日期时刻 + 课次「新开」选项', () => {
  const js = fs.readFileSync(path.join(ROOT, 'pages/record/record.js'), 'utf8');
  const wxml = fs.readFileSync(path.join(ROOT, 'pages/record/record.wxml'), 'utf8');
  // 选择器存在：mode=date（end 限今天）与 mode=time
  assert.ok(wxml.indexOf('mode="date"') > -1 && wxml.indexOf('end="{{todayStr}}"') > -1, '日期选择器必须以今天为上限');
  assert.ok(wxml.indexOf('mode="time"') > -1, '时刻选择器必须存在');
  assert.ok(wxml.indexOf('onRecDate') > -1 && wxml.indexOf('onRecTime') > -1, '选择器必须接处理函数');
  // payload 带日期/时刻
  const pay = js.slice(js.indexOf('const payload = {'), js.indexOf('this._saving = true;'));
  assert.ok(pay.indexOf('date: this.data.recDate') > -1, '保存必须带上自定义日期');
  assert.ok(pay.indexOf('time: this.data.recTime') > -1, '保存必须带上自定义时刻');
  // 课次选项必须含「新开」项（仅新建态）
  assert.ok(js.indexOf('（新开）') > -1, '课次选择器必须有「新开」项');
  // 草稿随日期时刻进出
  assert.ok(js.indexOf('date: c.recDate') > -1, '草稿必须带上日期');
  // 展示端
  const sw = fs.readFileSync(path.join(ROOT, 'pages/student/student.wxml'), 'utf8');
  assert.ok(sw.indexOf("rec.time ? ' ' + rec.time") > -1, '学生页详情必须展示时刻');
  assert.ok(sw.indexOf("item.time ? ' ' + item.time") > -1, '学生页列表必须展示时刻');
  const rj = fs.readFileSync(path.join(ROOT, 'pages/report/report.js'), 'utf8');
  assert.ok(rj.indexOf("g.time") > -1, '报告页课次标签必须带时刻');
});

(async () => {
  let fail = 0;
  for (const [name, fn] of tests) {
    try { await fn(); console.log('  ✔ ' + name); }
    catch (e) { fail++; console.log('  ✘ ' + name + ': ' + e.message); }
  }
  console.log(fail ? ('有 ' + fail + ' 项失败') : ('全部 ' + tests.length + ' 项通过'));
  process.exit(fail ? 1 : 0);
})();
