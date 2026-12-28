// verify_tpl_flex.js —— 评价模板灵活性（2026-12 放宽）
// 背景：学科差异大，写死多套默认模板没人用。改后：
//   ① 新机构种子只留一条示例维度；
//   ② 维度可增/改名/删（不只选项）；
//   ③ template.write 放开给老师（家长仍然只读）；
//   ④ 面板 UI 承载维度级管理（新增/重命名/删除入口存在）。
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const ROOT = path.join(__dirname, '..');
const schema = require('../utils/db/schema');

/* ---------- 模拟 wx 存储（同 verify_teacher 的做法） ---------- */
const mem = {};
function boot() {
  Object.keys(require.cache).forEach(k => {
    if (k.indexOf(path.join(ROOT, 'utils')) === 0) delete require.cache[k];
  });
  global.wx = {
    getStorageSync: k => (k in mem ? JSON.parse(JSON.stringify(mem[k])) : ''),
    setStorageSync: (k, v) => { mem[k] = JSON.parse(JSON.stringify(v)); },
    removeStorageSync: k => { delete mem[k]; },
    getStorageInfoSync: () => ({ keys: Object.keys(mem), currentSize: 1, limitSize: 10240 }),
    showToast: () => {}, showModal: () => {}
  };
  const db = require('../utils/db');
  db.init();
  return db;
}

const tests = [];
const t = (name, fn) => tests.push([name, fn]);

function setup() {
  Object.keys(mem).forEach(k => delete mem[k]);
  const db = boot();
  // 老师身份：老师必须带班（校验口径），先建一个班再建老师
  const cls = db.classes.create({ name: '素描A班' });
  const tea = db.members.create({ role: 'teacher', name: '王老师', clsIds: [cls.item.id] });
  assert.ok(tea.ok, '老师成员创建失败：' + (tea.msg || ''));
  return { db, teacherId: tea.raw.userId, cls: cls.item };
}

/* ---------- 种子：一条示例 ---------- */
t('新机构种子只留一条示例维度（写死多套没人用）', () => {
  const s = setup();
  const list = s.db.templates.list();
  assert.strictEqual(list.length, 1, '种子应是 1 条示例，实际 ' + list.length);
  assert.ok(/示例/.test(list[0].name), '示例维度名应带「示例」字样：' + list[0].name);
  assert.ok(list[0].options.length > 0, '示例维度要带示范选项');
});

/* ---------- 维度级 CRUD（老师身份） ---------- */
t('老师可新增维度（学科自己的话术自己加）', () => {
  const s = setup();
  s.db.users.switchTo(s.teacherId);
  const r = s.db.templates.create({ name: '色彩感知' });
  assert.ok(r.ok, r.msg);
  assert.ok(s.db.templates.list().some(x => x.name === '色彩感知'), '新增的维度应在列表里');
});

t('维度重命名：示例维度可改成老师自己的维度名', () => {
  const s = setup();
  s.db.users.switchTo(s.teacherId);
  const g = s.db.templates.list()[0];
  const r = s.db.templates.update(g.id, { name: '素描基础' });
  assert.ok(r.ok, r.msg);
  assert.strictEqual(s.db.templates.get(g.id).name, '素描基础');
});

t('删除整个维度：软删，选项随维度一起不可见', () => {
  const s = setup();
  s.db.users.switchTo(s.teacherId);
  const g = s.db.templates.list()[0];
  const r = s.db.templates.remove(g.id);
  assert.ok(r.ok, r.msg);
  assert.strictEqual(s.db.templates.list().length, 0, '删除后列表应为空');
  assert.strictEqual(s.db.templates.get(g.id), null, 'get 对已删维度应返回 null');
});

t('维度名空/超长（>12字）拒绝，与 validate 同口径', () => {
  const s = setup();
  s.db.users.switchTo(s.teacherId);
  assert.strictEqual(s.db.templates.create({ name: '' }).ok, false);
  assert.strictEqual(s.db.templates.create({ name: '这个维度名字实在是太长太长了不合法' }).ok, false);
});

/* ---------- 权限：老师可改、家长只读 ---------- */
t('老师 template.write = true（2026-12 放宽）', () => {
  const s = setup();
  s.db.users.switchTo(s.teacherId);
  assert.strictEqual(s.db.auth.can('template.write'), true, '老师应可编辑模板');
});

t('家长 template.write = false（只读）', () => {
  const s = setup();
  const stu = s.db.students.create({ name: '小明', clsIds: [s.cls.id] });
  assert.ok(stu.ok, '学生创建失败：' + (stu.msg || ''));
  const pa = s.db.members.create({ role: 'parent', name: '李妈妈', studentIds: [stu.item.id] });
  assert.ok(pa.ok, '家长成员创建失败：' + (pa.msg || ''));
  s.db.users.switchTo(pa.raw.userId);
  assert.strictEqual(s.db.auth.can('template.write'), false, '家长不应可编辑模板');
});

/* ---------- UI 链路：面板承载维度级管理 ---------- */
t('面板 js 有新增/重命名/删除维度三个入口，且都走 db.templates 数据层', () => {
  const src = fs.readFileSync(path.join(ROOT, 'pkg-low/tpls/tpls.js'), 'utf8');
  ['addTpl', 'renameTpl', 'delTpl'].forEach(fn => assert.ok(src.indexOf(fn + '(') > -1, '缺 ' + fn));
  assert.ok(/templates\.create\(\{ name/.test(src), 'addTpl 必须走 db.templates.create');
  assert.ok(/templates\.update\(g\.id, \{ name/.test(src), 'renameTpl 必须走 db.templates.update');
  assert.ok(/templates\.remove\(g\.id\)/.test(src), 'delTpl 必须走 db.templates.remove');
});

t('面板 wxml 有维度级按钮且受 canEdit 控制，底部有新增维度入口', () => {
  const src = fs.readFileSync(path.join(ROOT, 'pkg-low/tpls/tpls.wxml'), 'utf8');
  assert.ok(src.indexOf('bindtap="renameTpl"') > -1, '缺维度重命名按钮');
  assert.ok(src.indexOf('bindtap="delTpl"') > -1, '缺维度删除按钮');
  assert.ok(src.indexOf('bindtap="addTpl"') > -1, '缺新增维度入口');
  // canEdit 出现在每个维度级按钮上（家长视图不出现管理动作）
  assert.ok(/wx:if="\{\{canEdit\}\}" class="mini" bindtap="renameTpl"/.test(src), '重命名按钮未受 canEdit 控制');
});

t('云端 templates 写门：老师放行、家长拒绝（与 permissions.js 同口径）', () => {
  const idx = fs.readFileSync(path.join(ROOT, 'cloudfunctions/syncv2/index.js'), 'utf8');
  assert.ok(idx.indexOf("c === 'templates' && !isMgr && (!mine || mine.role !== 'teacher' || packsOf(mine).indexOf('template') < 0)") > -1,
    '云端缺 templates 机构级专用门');
  assert.ok(collsOfMgr(idx).indexOf('templates') < 0, 'templates 不应再锁在管理专用白名单');
});

function collsOfMgr(idx) {
  const m = idx.match(/const COLL_MGR_ONLY = \[([^\]]*)\]/);
  assert.ok(m, 'COLL_MGR_ONLY 不存在');
  return m[1].match(/'([^']+)'/g).map(s => s.slice(1, -1));
}

/* ---------- 恢复路径重复（2026-12-17 真机实锤的 bug） ---------- */
t('收编去重：恢复路径（先pull后收编）同 id 骨架行不再变成重复模板', () => {
  const s = setup();
  const stamp = Date.now();
  // 模拟恢复路径：本机还在出厂号 org1（骨架在此），云端机构已拉回同 id 模板（内容较新）
  const realOrg = 'orgtestabcde';
  s.db.real().templates.push({
    id: 1, name: '示例·课堂表现', options: ['云端份'], sort: 0,
    orgId: realOrg, createdAt: stamp, updatedAt: stamp + 10000, removed: false
  });
  s.db.patchMeta({ orgId: realOrg });
  s.db.adoptFactoryRows(realOrg);   // syncNow 恢复路径 pull 之后的那一步
  const ones = s.db.templates.list().filter(x => x.id === 1);
  assert.strictEqual(ones.length, 1, '同 id 只能留一份，实际 ' + ones.length);
  assert.strictEqual(ones[0].options[0], '云端份', 'updatedAt 新的云端份应留下');
  assert.ok(s.db.templates.list().every(x => x.id !== 1 || x.orgId === realOrg), '收编后不应残留出厂号行');
});

t('存量自愈：同机构同 id 重复行被清理，updatedAt 新者留', () => {
  const s = setup();
  const orgId = s.db.real().meta.orgId;
  const stamp = Date.now();
  s.db.real().templates.push({
    id: 1, name: '重复副本', options: [], sort: 9,
    orgId, createdAt: stamp, updatedAt: stamp + 5000, removed: false
  });
  const n = s.db.dedupeIds();
  assert.ok(n.removed >= 1, '至少清掉一条');
  const ones = s.db.templates.list().filter(x => x.id === 1);
  assert.strictEqual(ones.length, 1, '去重后只剩一份');
  assert.strictEqual(ones[0].name, '重复副本', 'updatedAt 新者应留下');
});

/* ---------- 升级清理：旧出厂模板组（2026-12-24 拍板「只保留一个」） ---------- */
t('升级清理：旧种子组（反馈交流/课堂记录等）被移除，老师自建组保留', () => {
  const mig = require('../utils/db/migrate');
  const stamp = Date.now();
  const loaded = {
    meta: { version: 1, orgId: 'org1' },
    templates: [
      { id: 1, name: '上课态度', options: ['旧选项'], sort: 0 },
      { id: 2, name: '反馈交流', options: ['旧选项'], sort: 1 },
      { id: 3, name: '课堂记录', options: ['旧选项'], sort: 2 },
      { id: 4, name: '色彩感知', options: ['老师自建的'], sort: 3 }
    ]
  };
  const out = mig.upgrade(loaded, stamp);
  const names = out.templates.map(x => x.name);
  assert.ok(names.indexOf('上课态度') < 0 && names.indexOf('反馈交流') < 0 && names.indexOf('课堂记录') < 0,
    '旧种子组应被清掉：' + names.join(','));
  assert.ok(names.indexOf('色彩感知') > -1, '老师自建组必须保留');
  assert.ok(!out.templates.some(x => x.removed), '清掉的是物理移除，不留软删墓碑');
});

t('升级清理：历史名（知识点掌握/下次课程注意）一并清掉', () => {
  const mig = require('../utils/db/migrate');
  const out = mig.upgrade({
    meta: { version: 1, orgId: 'org1' },
    templates: [
      { id: 1, name: '知识点掌握', options: [], sort: 0 },
      { id: 2, name: '下次课程注意', options: [], sort: 1 }
    ]
  }, Date.now());
  assert.strictEqual(out.templates.length, 1, '清完应只剩兜底示例，实际 ' + out.templates.length);
  assert.ok(/示例/.test(out.templates[0].name), '兜底应是示例组：' + out.templates[0].name);
});

t('升级清理：老师把全部模板删光后升级，补一条示例保证选择器有内容', () => {
  const mig = require('../utils/db/migrate');
  const out = mig.upgrade({
    meta: { version: 1, orgId: 'org1' },
    templates: [{ id: 7, name: '反馈交流', options: [], sort: 0 }]
  }, Date.now());
  assert.strictEqual(out.templates.length, 1);
  assert.ok(out.templates[0].id > 0 && out.templates[0].options.length > 0, '兜底示例要带 id 和示范选项');
});

/* ---------- 运行 ---------- */
(async () => {
  let pass = 0, fail = 0;
  for (const [name, fn] of tests) {
    try { fn(); pass++; console.log('✔ ' + name); }
    catch (e) { fail++; console.log('✘ ' + name + '\n   ' + e.message); }
  }
  console.log('\nverify_tpl_flex: ' + pass + ' passed, ' + fail + ' failed');
  process.exit(fail ? 1 : 0);
})();
