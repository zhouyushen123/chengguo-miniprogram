// tests/verify_report.js —— 课后成长报告专项验证（方案 docs/report-plan-2026-12-01.md，P0-1 批次）
// 覆盖：normalizeRecord 白名单落库（新字段清洗 + 旧记录缺省）/ validate 约束（条数与长度）/
//       recordSave 透传（新建落库、编辑清空、未传保留）/ 草稿分槽含报告字段 /
//       schema 500 行守门 / 数据字典登记
const assert = require('assert');
const fs = require('fs');
const path = require('path');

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

console.log('\n【课后成长报告 report slots】');
let db = freshDb();
db.init();

// ---------- A. normalizeRecord 白名单与缺省 ----------
console.log('\n【A. normalizeRecord 白名单落库】');
const schema = require('../utils/db/schema');
ok('A1 新字段落库：diag 清洗为字符串数组、gain/focus/msg trim', () => {
  const n = schema.normalizeRecord({ id: 1, sid: 2, cid: 3, date: '2026-12-01',
    diag: [' 去括号漏变号 ', 9, null, '符号判断'], gain: ' g ', focus: ' f ', msg: ' m ' }, 'o1', 123);
  assert.deepStrictEqual(n.diag, ['去括号漏变号', '9', '符号判断']);
  assert.strictEqual(n.gain, 'g');
  assert.strictEqual(n.focus, 'f');
  assert.strictEqual(n.msg, 'm');
});
ok('A2 diag 最多保留 3 条（normalize 层截断）', () => {
  const n = schema.normalizeRecord({ id: 1, sid: 2, cid: 3, date: '2026-12-01',
    diag: ['a', 'b', 'c', 'd'] }, 'o1', 123);
  assert.strictEqual(n.diag.length, 3);
});
ok('A3 旧记录缺字段：读时缺省 diag=[] / gain/focus/msg=""（不报错、无需迁移）', () => {
  const n = schema.normalizeRecord({ id: 2, sid: 2, cid: 3, date: '2026-12-01' }, 'o1', 123);
  assert.deepStrictEqual(n.diag, []);
  assert.strictEqual(n.gain, '');
  assert.strictEqual(n.focus, '');
  assert.strictEqual(n.msg, '');
});

// ---------- B. validate 约束 ----------
console.log('\n【B. validate 约束】');
const baseRec = { sid: 2, cid: 3, date: '2026-12-01', photos: [], videos: [] };
ok('B1 diag 超过 3 条被拦（validate 兜底：直接调 validate 未走 normalize 的调用方）', () => {
  const e = Object.assign({}, schema.normalizeRecord(Object.assign({ id: 0 }, baseRec), 'o1', 123), { diag: ['1', '2', '3', '4'] });
  assert.ok(/诊断项最多 3 条/.test(schema.validate('record', e) || ''));
});
ok('B2 gain/focus/msg 超 500 字被拦', () => {
  const long = 'x'.repeat(501);
  const e = schema.normalizeRecord(Object.assign({ id: 0 }, baseRec, { gain: long }), 'o1', 123);
  assert.ok(/报告文字过长/.test(schema.validate('record', e) || ''));
});
ok('B3 未填报告字段的记录正常通过校验', () => {
  const e = schema.normalizeRecord(Object.assign({ id: 0 }, baseRec), 'o1', 123);
  assert.strictEqual(schema.validate('record', e), null);
});

// ---------- C. recordSave 透传 ----------
console.log('\n【C. recordSave 透传】');
db = freshDb();
db.init();
let cls, s1;
ok('C0 准备：班级 + 学生', () => {
  const t = db.terms.list().find(x => x.builtIn);
  const r = db.classes.create({ name: '报告测试班', termId: t.id, mode: 'term' });
  assert.ok(r.ok, r.msg);
  cls = r.item;
  s1 = db.students.create({ name: '报告甲', clsIds: [cls.id] }).item;
});
let rid;
ok('C1 新建落库：页面传 diag/gain/focus/msg 原样入记录', () => {
  const r = db.records.save({ sid: s1.id, cls: cls.id, course: '数学', score: 90, tag: '优秀',
    note: '整式化简有进步', diag: ['去括号漏变号', '负数代入不加括号'],
    gain: '能按步骤推进', focus: '先化简再求值', msg: '继续保持' }, false);
  assert.ok(r.ok, r.msg);
  rid = r.rid;
  const rec = db.records.get(rid);
  assert.deepStrictEqual(rec.diag, ['去括号漏变号', '负数代入不加括号']);
  assert.strictEqual(rec.gain, '能按步骤推进');
  assert.strictEqual(rec.focus, '先化简再求值');
  assert.strictEqual(rec.msg, '继续保持');
});
ok('C2 编辑清空：传空值（页面每次都传）能把报告字段清掉', () => {
  const r = db.records.save({ sid: s1.id, cls: cls.id, rid, course: '数学', score: 90,
    note: '整式化简有进步', diag: [], gain: '', focus: '', msg: '' }, false);
  assert.ok(r.ok, r.msg);
  const rec = db.records.get(rid);
  assert.deepStrictEqual(rec.diag, []);
  assert.strictEqual(rec.gain, '');
});
ok('C3 编辑重填：传新值覆盖旧值', () => {
  const r = db.records.save({ sid: s1.id, cls: cls.id, rid, course: '数学', score: 92,
    note: '整式化简有进步', diag: ['计算跳步'], gain: '主动检查', focus: '有理数混合运算', msg: '加油' }, false);
  assert.ok(r.ok, r.msg);
  const rec = db.records.get(rid);
  assert.deepStrictEqual(rec.diag, ['计算跳步']);
  assert.strictEqual(rec.msg, '加油');
});
ok('C4 不传保留原值（批量入口/老代码兼容，同 aiGen 哲学）', () => {
  const r = db.records.save({ sid: s1.id, cls: cls.id, rid, course: '数学', score: 93, note: '改分数' }, false);
  assert.ok(r.ok, r.msg);
  const rec = db.records.get(rid);
  assert.deepStrictEqual(rec.diag, ['计算跳步']);
  assert.strictEqual(rec.gain, '主动检查');
});

// ---------- D. 草稿分槽含报告字段 ----------
console.log('\n【D. 草稿 utils/draft.js 整对象存取】');
ok('D1 草稿存报告字段后原样读回（draft.set 无字段过滤）', () => {
  const draft = require('../utils/draft');
  const payload = { sid: 1, note: 'n', diag: ['a', 'b'], gain: 'g', focus: 'f', msg: 'm' };
  draft.set(9, payload, 'rec', 1);
  const d = draft.get(9, 'rec', 1);
  assert.deepStrictEqual(d.diag, ['a', 'b']);
  assert.strictEqual(d.gain, 'g');
  draft.clear(9, 'rec', 1);
  assert.strictEqual(draft.get(9, 'rec', 1), null);
});

// ---------- E. 工程纪律守门 ----------
console.log('\n【E. schema 守门与数据字典】');
ok('E1 schema.js 不超 500 行上限', () => {
  const src = fs.readFileSync(path.join(__dirname, '../utils/db/schema.js'), 'utf8');
  const lines = src.replace(/\n$/, '').split('\n').length;   // 与 wc -l 同口径（末尾换行不另算一行）
  assert.ok(lines <= 500, 'schema.js ' + lines + ' 行，超 500 上限');
});
ok('E2 entities.js 已登记 diag/gain/focus/msg', () => {
  const src = fs.readFileSync(path.join(__dirname, '../utils/db/entities.js'), 'utf8');
  ['diag', 'gain', 'focus', 'msg'].forEach(k => {
    assert.ok(src.indexOf("k: '" + k + "'") > -1, 'entities.js 缺字段 ' + k);
  });
});
ok('E3 数据字典已登记新字段（docs:schema 重生成）', () => {
  const doc = fs.readFileSync(path.join(__dirname, '../docs/data-dictionary.md'), 'utf8');
  ['diag', 'gain', 'focus', 'msg'].forEach(k => {
    assert.ok(doc.indexOf('`' + k + '`') > -1, '数据字典缺字段 ' + k);
  });
});

console.log('\n全部通过：' + pass + ' 项断言（verify_report）');
