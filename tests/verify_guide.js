// tests/verify_guide.js —— 分阶段引导流水线引擎（utils/guide.js v3）专项守卫
//
// 守六件事（对应方案 V1~V12 与拍板 1A/2C/3A/4B）：
//   1. 三次提醒：展示即计数、第 3 次带「不再提醒」、第 4 次起静默、mute 后恒静
//   2. V3 补判定：老机构首启一次性对齐进度（从第一个未完成步亮起）
//   3. V12 一人机构：O4 第 1 次就带「就我一个人教」，optOut 后流水线推进、进度分母剔除
//   4. 流水线推进：数据信号（建班/绑课/学生/记录/发布/家长）逐级完成 + UI 打点（O8/O9）
//   5. 老师路径：T2 打点完成、T6 看过 3 次自动完成（拍板 3A，防死锁）
//   6. 总开关：设置页一键关后 card/scene 全部静默
const path = require('path');
const assert = require('assert');

/* ---------------- 模拟小程序运行环境（空库起步） ---------------- */
const mem = {};
global.wx = {
  getStorageSync: k => (k in mem ? JSON.parse(JSON.stringify(mem[k])) : ''),
  setStorageSync: (k, v) => { mem[k] = JSON.parse(JSON.stringify(v)); },
  removeStorageSync: k => { delete mem[k]; },
  showToast: () => {},
  showModal: o => { if (o && o.success) o.success({ confirm: true }); },
  navigateTo: o => { if (o && o.success) o.success({}); },
  switchTab: () => {},
  navigateBack: () => {},
  setNavigationBarTitle: () => {}
};
global.getApp = () => ({ globalData: { pick: null } });

const db = require('../utils/db');
const guide = require('../utils/guide');
db.init();

let pass = 0;
const ok = (name, fn) => { fn(); pass++; console.log('  ✓ ' + name); };
const curKey = () => { const c = guide.card(); return c && c.step ? c.step.key : null; };

console.log('\n【负责人路径 · 空库起步】');
ok('空库：首页交给开通卡，流水线不铺路', () => {
  guide.refresh();
  assert.strictEqual(guide.card(), null);
});
ok('V3 补判定：建班后 O1 自动完成，当前步直接是 O2（不从"去建班"亮起）', () => {
  assert.ok(db.classes.create({ name: '素描基础班', mode: 'term' }).ok, '建班应成功');
  guide.refresh();
  assert.strictEqual(curKey(), 'O2');
});
ok('课程没挂到班级时 O2 不算完成；挂上后完成并推进到 O3', () => {
  const r = db.courses.create({ name: '石膏几何体' });
  assert.ok(r.ok);
  guide.refresh();
  assert.strictEqual(curKey(), 'O2', '课程存在但没挂班不该算完成');
  assert.ok(db.courses.bind(db.classes.list()[0].id, r.item.id).ok, '挂班应成功');
  guide.refresh();
  assert.strictEqual(curKey(), 'O3');
});
ok('建学生后推进到 O4；提示条第 1 次就带「就我一个人教」（V12）', () => {
  assert.ok(db.students.create({ name: '小明', clsIds: [db.classes.list()[0].id] }).ok);
  guide.refresh();
  assert.strictEqual(curKey(), 'O4');
  const g = guide.scene('cls');
  assert.ok(g && g.optOut === '就我一个人教', 'O4 第 1 次就要给 optOut 按钮');
});
ok('三次提醒：展示即计数，第 3 次带 third，第 4 次起静默（V10）', () => {
  guide.reset('O4');
  guide.refresh();
  assert.strictEqual(curKey(), 'O4');
  const g1 = guide.scene('cls'); assert.ok(g1 && !g1.third);
  const g2 = guide.scene('cls'); assert.ok(g2 && !g2.third);
  const g3 = guide.scene('cls'); assert.ok(g3 && g3.third, '第 3 次才带「不再提醒」');
  assert.strictEqual(guide.scene('cls'), null, '第 4 次起静默');
});
ok('mute 后场景提示恒静，但首页卡仍亮当前步（完成信号独立于提醒频率）', () => {
  guide.mute('O4');
  guide.refresh();
  assert.strictEqual(guide.scene('cls'), null);
  assert.strictEqual(curKey(), 'O4');
});
ok('V12 一人机构：optOut 为终态，流水线跳到 O5 且进度分母剔除', () => {
  guide.optOut('O4');
  guide.refresh();
  assert.strictEqual(curKey(), 'O5');
  const c = guide.card();
  assert.strictEqual(c.step.prog.total, 8, '9 步流水线跳过 1 步后分母是 8');
  const ls = guide.list();
  assert.strictEqual(ls.items.find(x => x.key === 'O4').status, 'optout');
});
ok('数据信号推进：录记录→O5 完成；发布→O6 完成；加家长/发卡→O7 完成（V2 统一扫描）', () => {
  const sid = db.students.list()[0].id;
  assert.ok(db.records.save({ sid, score: 80, note: '第一次课很认真' }, false).ok);
  guide.refresh();
  assert.strictEqual(curKey(), 'O6');
  assert.ok(db.records.save({ sid, score: 85, note: '第二次课有进步' }, true).ok, 'send 需要 canSend 通过');
  guide.refresh();
  assert.strictEqual(curKey(), 'O7');

  // O7 做的是「把家长请进来」，不是「发成果」——文案写错会让人以为要先录完课
  const c7 = guide.card();
  assert.strictEqual(c7.step.key, 'O7');
  assert.strictEqual(c7.step.title, '让家长加入');
  assert.ok(/邀请卡/.test(c7.step.text), '说明要讲清是发邀请卡');
  assert.ok(/tabK=stu&card=1/.test(c7.step.url), '「去处理」直达学生页签发卡，不落「新增成员」表单（家长确认时自己填姓名，老师零填写）');

  // 发过卡就算老师做完，家长没确认也不该一直催
  guide.markCardSent();
  guide.refresh();
  assert.strictEqual(curKey(), 'O8', '发过邀请卡应推进到下一步');

  assert.ok(db.members.create({ role: 'parent', name: '小明妈妈', studentIds: [db.students.list()[0].id] }).ok);
  guide.refresh();
  assert.strictEqual(curKey(), 'O8');
});
ok('UI 打点完成 O8/O9 后流水线全部走完，出现鼓励文案（1A 退役规则）', () => {
  guide.markDone('O8');
  guide.refresh();
  assert.strictEqual(curKey(), 'O9');
  guide.markDone('O9');
  guide.refresh();
  const c = guide.card();
  assert.ok(c && c.encouragement, '全部完成应显示鼓励文案');
  assert.strictEqual(c.step, null);
});
ok('设置页 list()：O4 显示「已跳过（一人机构）」，其余为已完成', () => {
  const ls = guide.list();
  assert.strictEqual(ls.items.find(x => x.key === 'O4').status, 'optout');
  assert.ok(ls.items.filter(x => x.status === 'done').length >= 7);
});
ok('reset 重开 O4：鼓励文案收回，O4 回到待提醒状态', () => {
  guide.reset('O4');
  guide.refresh();
  const c = guide.card();
  assert.strictEqual(c.step.key, 'O4', 'O4 重开后重新成为当前步');
  assert.strictEqual(c.encouragement, undefined);
});
ok('V1 状态维度：存储按「机构 × 路径」分桶', () => {
  const all = mem[guide.KEY] || {};
  const keys = Object.keys(all).filter(k => k.indexOf(':') > -1);
  assert.ok(keys.length > 0, '应存在 orgId:path 形态的桶');
  assert.ok(keys.every(k => /:(owner|teacher)$/.test(k)), '桶名应以 :owner/:teacher 结尾，实际：' + keys.join(','));
});
ok('总开关：一键关后 card/scene 全静（V 尊重老手）', () => {
  guide.setMasterOff(true);
  assert.strictEqual(guide.card(), null);
  assert.strictEqual(guide.scene('cls'), null);
  guide.setMasterOff(false);
  assert.ok(guide.card());
});
ok('首页引导卡可关闭：× / 左滑收起整卡，不弹下一步；设置页重开后恢复', () => {
  const before = guide.card();
  assert.ok(before && before.step, '前置：当前有引导卡');
  guide.dismissCard();
  assert.strictEqual(guide.card(), null, '关闭后整卡收起，不立刻冒下一张');
  guide.setMasterOff(false);
  assert.ok(guide.card(), '重开新手引导后恢复');
  const fs = require('fs');
  const wxml = fs.readFileSync(path.join(__dirname, '../pages/index/index.wxml'), 'utf8');
  const wxss = fs.readFileSync(path.join(__dirname, '../pages/index/index.wxss'), 'utf8');
  const js = fs.readFileSync(path.join(__dirname, '../pages/index/index.js'), 'utf8');
  assert.ok(/class="gclose"[^>]*catchtap="closeGuide"/.test(wxml), '卡片要有 × 关闭按钮');
  assert.ok(/bindtouchstart="onGuideTouchStart"/.test(wxml) && /bindtouchend="onGuideTouchEnd"/.test(wxml), '卡片要支持左滑');
  assert.ok(/closeGuide\(\)/.test(js) && /guide\.dismissCard\(\)/.test(js), '关闭要落盘');
  assert.ok(!/\.guidecard\.crit\s*\{\s*background:\s*var\(--brand\)/.test(wxss), '关键步不得再用重实色块');
  assert.ok(/linear-gradient\(135deg,\s*var\(--brand-soft-2\)/.test(wxss), '浅色渐变');
});

ok('V7 复活：O4 muted 后新建班级，提醒机会重新给 3 次（只对未完成步骤生效）', () => {
  guide.reset('O4');
  guide.refresh();
  assert.ok(guide.scene('cls'), '复活前置：O4 当前步可提示');
  guide.mute('O4');
  guide.refresh();
  assert.strictEqual(guide.scene('cls'), null, 'muted 期间静默');
  assert.ok(db.classes.create({ name: '新开的班', mode: 'term' }).ok);
  guide.refresh();
  const g = guide.scene('cls');
  assert.ok(g && !g.third, '复活后第 1 次提示（不带 third）');
});
console.log('\n【老师路径】');
ok('建老师成员并切换身份；老师被分到一个班后 T2 成为当前步', () => {
  const mt = db.members.create({ role: 'teacher', name: '李老师', clsIds: [db.classes.list()[0].id] });
  assert.ok(mt.ok, '建老师成员应成功（带分工班级）');
  const teacher = db.members.list().find(m => m.name === '李老师');
  const u = db.users.switchTo(teacher.userId);
  assert.ok(u.ok, '切换身份应成功');
  guide.refresh();
  assert.strictEqual(curKey(), 'T2');
});
ok('T2 进班即完成（UI 打点）；老师录第一条记录后推进到 T4（T3 由数据信号完成）', () => {
  guide.markDone('T2');
  guide.refresh();
  assert.strictEqual(curKey(), 'T3');
  const cid = db.classes.list()[0].id;
  const stu = db.students.create({ name: '小红', clsIds: [cid] });
  assert.ok(stu.ok);
  assert.ok(db.records.save({ sid: stu.item.id, score: 90, note: '构图准确' }, false).ok);
  guide.refresh();
  assert.strictEqual(curKey(), 'T4');
});
ok('T5 连续单条满 2 次触发；批量打点完成后推进到 T6', () => {
  const stu = db.students.list()[0];
  db.records.save({ sid: stu.id, score: 88, note: '第二课' }, false);
  guide.refresh();
  assert.strictEqual(curKey(), 'T4', '2 条记录时 T4 仍是当前步（完成要 3 条或用过 chips）');
  guide.markDone('T4');   // 老师点过历史课程 chips：T4 完成
  guide.refresh();
  assert.strictEqual(curKey(), 'T5', 'ownSaves>=2 后 T5 触发');
  guide.markDone('T5');
  guide.refresh();
  assert.strictEqual(curKey(), 'T6');
});
ok('拍板 3A：T6 看过 3 次自动完成（认知型步骤不死锁），推进到 T7', () => {
  const sid = db.students.list()[0].id;
  db.records.save({ sid, score: 90, note: '第三课' }, false);   // T6 触发条件：录满 3 条
  guide.refresh();
  const g1 = guide.scene('record'); assert.ok(g1);
  const g2 = guide.scene('record'); assert.ok(g2);
  const g3 = guide.scene('record'); assert.ok(g3, '第 3 次仍提示');
  guide.refresh();
  assert.strictEqual(curKey(), 'T7');
  const ls = guide.list();
  assert.strictEqual(ls.items.find(x => x.key === 'T6').status, 'done', '看过 3 次自动完成，无需「不再提醒」按钮');
});
ok('老师发布后 T7 完成；删除记录打点 T8 完成（拍坏可删的认知闭环）', () => {
  const sid = db.students.list()[0].id;
  assert.ok(db.records.save({ sid, score: 92, note: '第三课，进步明显' }, true).ok);
  guide.refresh();
  assert.strictEqual(curKey(), 'T8');
  guide.markDone('T8');
  guide.refresh();
  const c = guide.card();
  assert.ok(c && c.encouragement, '老师路径也应走完');
});
console.log('\n【V4 旧提示迁移】');
ok('旧 hintOnce 已弹过的 cls-guide：对应步骤从 n=1 起算，不重弹 3 次', () => {
  // 直接在存储层伪造旧标记 + 新引擎的 _pendingLegacy 延迟落账
  mem['chengguo_hints_v1'] = { 'cls-guide': 1 };
  const all = mem[guide.KEY] || {};
  all.__migrated = 0;                        // 触发重新迁移
  all._pendingLegacy = ['O4'];
  mem[guide.KEY] = all;
  guide.refresh();
  const st = (mem[guide.KEY] || {})[Object.keys(mem[guide.KEY]).find(k => k.indexOf(':owner') > -1)].steps.O4;
  assert.strictEqual(st.n, 1, '已看过一次的记 n=1，还剩 2 次机会');
});

ok('V7 done 不可逆：老师到位后 O4 由数据信号判定完成（真的请到了老师），终态不复活', () => {
  db.users.switchTo(db.members.list().find(m => m.role === 'owner').userId);
  guide.refresh();
  const ls = guide.list();
  assert.strictEqual(ls.items.find(x => x.key === 'O4').status, 'done', '老师成员存在 → O4 完成');
});

console.log('\n共 ' + pass + ' 项断言全部通过');
