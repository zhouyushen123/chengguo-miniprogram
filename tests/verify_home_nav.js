// tests/verify_home_nav.js —— 首页任务导航（教学 / 管理双块 + 轻量主次偏重）守卫
//
// 守四件事：
//   1. 默认按身份自动偏重：负责人/管理员管理优先、老师教学优先，打开即用不用点任何按钮
//   2. 手动覆盖记住并落盘（不是每次进首页都重置），且可「恢复默认」
//   3. 两块任务始终全列、全可点，角色只决定主次，绝不隐藏功能
//   4. 偏重入口样式轻量（一行浅灰小胶囊），不做成大 tab，不制造「必须先选身份」的感觉
const assert = require('assert');
const fs = require('fs');
const path = require('path');

const mem = {};
const navs = [];
global.wx = {
  getStorageSync: k => (k in mem ? JSON.parse(JSON.stringify(mem[k])) : ''),
  setStorageSync: (k, v) => { mem[k] = JSON.parse(JSON.stringify(v)); },
  removeStorageSync: k => { delete mem[k]; },
  showToast: () => {}, showModal: () => {},
  navigateTo: o => navs.push(o && o.url), switchTab: () => {}, navigateBack: () => {},
  setNavigationBarTitle: () => {}, stopPullDownRefresh: () => {},
  showLoading: () => {}, hideLoading: () => {},
  getWindowInfo: () => ({ statusBarHeight: 20 }),
  getFileSystemManager: () => ({ copyFileSync() {} }),
  env: { USER_DATA_PATH: '/tmp' }
};
let captured = null;
global.Page = cfg => { captured = cfg; };
global.App = () => {};
global.getApp = () => ({ globalData: { pick: null, recMiss: false } });

function freshDb() {
  Object.keys(require.cache).forEach(k => {
    if (k.indexOf('utils\\db') > -1 || k.indexOf('utils/db') > -1) delete require.cache[k];
  });
  return require('../utils/db');
}
function loadIndex() {
  captured = null;
  const full = path.join(__dirname, '..', 'pages/index/index.js');
  delete require.cache[require.resolve(full)];
  require(full);
  const cfg = captured;
  const page = Object.assign({}, cfg);
  page.data = JSON.parse(JSON.stringify(cfg.data || {}));
  page.setData = function (patch, cb) {
    Object.keys(patch).forEach(k => {
      if (k.indexOf('.') > -1) {
        const parts = k.split('.'); let o = page.data;
        for (let i = 0; i < parts.length - 1; i++) { if (!o[parts[i]]) o[parts[i]] = {}; o = o[parts[i]]; }
        o[parts[parts.length - 1]] = patch[k];
      } else page.data[k] = patch[k];
    });
    if (cb) cb();
  };
  return page;
}

let pass = 0;
const ok = (name, fn) => { fn(); pass++; console.log('  ✓ ' + name); };

const db = freshDb();
db.init();
const cls = db.classes.create({ name: '素描班' }).item;
db.students.create({ name: '周诺昭', clsIds: [cls.id] });
const teacher = db.users.create({ name: '林老师', role: 'teacher', clsIds: [cls.id] });
const admin = db.users.create({ name: '王管理', role: 'admin', clsIds: [cls.id] });
assert.ok(teacher.ok && admin.ok, '测试身份创建成功');

const page = loadIndex();
const role = () => page._biasOfRole(db.auth.role());
const resetOv = () => db.patchMeta({ homeBias: '' });

console.log('\n【A. 默认按身份自动偏重】');
resetOv();
ok('负责人默认管理优先、无需点任何按钮', () => {
  page.onShow();
  assert.strictEqual(page.data.bias, 'mgr');
  assert.strictEqual(page.data.biasOverride, false);
});
ok('管理员默认管理优先', () => {
  db.users.switchTo(admin.item.userId);
  page.onShow();
  assert.strictEqual(page.data.bias, 'mgr');
  assert.strictEqual(page.data.biasOverride, false);
});
ok('老师默认教学优先', () => {
  db.users.switchTo(teacher.item.userId);
  page.onShow();
  assert.strictEqual(page.data.bias, 'teach');
  assert.strictEqual(page.data.biasOverride, false);
});

console.log('\n【B. 手动覆盖记住 + 恢复默认】');
ok('老师手动切「管理优先」立即生效并记住（重进首页不重置）', () => {
  page.setBias({ currentTarget: { dataset: { b: 'mgr' } } });
  assert.strictEqual(page.data.bias, 'mgr');
  assert.strictEqual(page.data.biasOverride, true);
  page.onShow();
  assert.strictEqual(page.data.bias, 'mgr', '重进首页应保留手动选择');
  assert.strictEqual(page.data.biasOverride, true);
});
ok('非法值不生效（fail-closed）', () => {
  page.setBias({ currentTarget: { dataset: { b: 'hack' } } });
  assert.strictEqual(page.data.bias, 'mgr');
});
ok('恢复默认后回到该身份的自动偏重', () => {
  page.resetBias();
  assert.strictEqual(page.data.bias, 'teach');
  assert.strictEqual(page.data.biasOverride, false);
  page.onShow();
  assert.strictEqual(page.data.bias, 'teach');
});
ok('再点一次当前高亮项即恢复默认（不占一行恢复文字）', () => {
  page.setBias({ currentTarget: { dataset: { b: 'mgr' } } });
  assert.strictEqual(page.data.biasOverride, true);
  page.setBias({ currentTarget: { dataset: { b: 'mgr' } } });
  assert.strictEqual(page.data.bias, 'teach');
  assert.strictEqual(page.data.biasOverride, false);
});
ok('负责人手动切「教学优先」同样记住并可恢复', () => {
  db.users.switchHome();
  page.setBias({ currentTarget: { dataset: { b: 'teach' } } });
  page.onShow();
  assert.strictEqual(page.data.bias, 'teach');
  assert.strictEqual(page.data.biasOverride, true);
  page.resetBias();
  assert.strictEqual(page.data.bias, 'mgr');
});

console.log('\n【C. 任务直达与界面守卫】');
ok('goTask 直达现有页面与课时账总账页', () => {
  navs.length = 0;
  ['batch', 'settle', 'lessons', 'tpls', 'accts', 'invite', 'setting'].forEach(t => {
    page.goTask({ currentTarget: { dataset: { t } } });
  });
  assert.strictEqual(navs.length, 7);
  assert.ok(navs.every(u => /^\/(pages|pkg-low)\//.test(u)), JSON.stringify(navs));
  assert.ok(navs[0].indexOf('/pkg-low/batch/batch?id=') > -1);
  assert.ok(navs[1].indexOf('/pages/cls/cls?id=') > -1);
  assert.ok(navs[3].indexOf('/pkg-low/tpls/tpls') > -1);
  assert.ok(navs[4] === '/pkg-low/accts/accts', '管课时账应直达总账页');
  assert.ok(navs[5] === '/pages/orgid/orgid?card=teacher', '邀请老师应直达老师邀请卡');
});
ok('两块任务始终全列、全可点，主配态都覆盖全部任务', () => {
  const w = fs.readFileSync(path.join(__dirname, '../pages/index/index.wxml'), 'utf8');
  const must = ['教学任务', '管理任务', '开始录入', '全班批量录', '补录本次未录',
    '结清并发布', '处理家长反馈', '全部记录', '最近成果',
    '建班级', '加学生', '开课程', '备课排课次', '改评价模板', '管课时账', '邀请老师', '机构设置',
    '班级 ›', '学生 ›', '本次未录入 ›'];
  must.forEach(t => assert.ok(w.indexOf(t) > -1, '首页缺少任务「' + t + '」'));
  assert.ok(!/管课时账[^<]*<\/text><[^>]*data-k="stu"/.test(w), '管课时账应直达总账而非学生列表');
  assert.ok(w.indexOf('data-t="accts"') > -1 && w.indexOf('data-t="invite"') > -1);
  assert.ok(w.indexOf('data-k="cls"') > -1 && w.indexOf('data-k="stu"') > -1);
  assert.ok(w.indexOf('setBias') > -1);
  assert.ok(w.indexOf('bias===\'teach\'') > -1 && w.indexOf('bias===\'mgr\'') > -1);
});
ok('教学主操作区含备课排课次，补录本次未录归入下方任务行', () => {
  const w = fs.readFileSync(path.join(__dirname, '../pages/index/index.wxml'), 'utf8');
  const teach = w.slice(w.indexOf('wx:if="{{bias===\'teach\'}}"'), w.indexOf('wx:if="{{bias===\'mgr\'}}"'));
  const herog = teach.slice(teach.indexOf('class="herog"'), teach.indexOf('<view class="taskrows">'));
  const rows = teach.slice(teach.indexOf('<view class="taskrows">'), teach.indexOf('</view>\n  <view wx:else class="card taskblock sub"'));
  assert.ok(herog.indexOf('data-t="lessons"') > -1 && herog.indexOf('备课排课次') > -1,
    '备课排课次应在教学主操作区');
  assert.ok(herog.indexOf('补录本次未录') === -1, '补录不应再占主操作区');
  assert.ok(rows.indexOf('补录本次未录') > -1 && rows.indexOf('bindtap="goRecords"') > -1,
    '补录本次未录应归入下方任务行');
});
ok('偏重两个组件与机构切换统一到顶行，三者行高一致、圆角统一', () => {
  const w = fs.readFileSync(path.join(__dirname, '../pages/index/index.wxml'), 'utf8');
  const s = fs.readFileSync(path.join(__dirname, '../pages/index/index.wxss'), 'utf8');
  const top = w.slice(w.indexOf('<view class="topbar">'), w.indexOf('<!-- 引导流水线'));
  assert.ok(top.indexOf('class="orgchip') > -1 && top.indexOf('class="biasopts"') > -1);
  assert.ok(!/class="biasrow"/.test(w), '独立偏重行已取消');
  assert.ok(/\.biasopt\.on\s*\{[^}]*background:\s*#fff/.test(s), '选中态只用浅色白底，不用品牌实色大按钮');
  assert.ok(/\.biasopts\s*\{[^}]*background:\s*var\(--brand-soft\)/.test(s),
    '偏重分段底色应与机构胶囊同用品牌浅底，不用灰底');
  ['orgchip', 'datechip', 'biasopts'].forEach(c => {
    assert.ok(new RegExp('\\.' + c + '\\s*\\{[^}]*height:\\s*72rpx').test(s), c + ' 应与顶行同高 72rpx');
  });
  assert.ok(/\.card\s*\{\s*border-radius:\s*32rpx/.test(s), '首页卡片圆角统一 32rpx');
  assert.ok(/\.hgc\s*\{[^}]*border-radius:\s*32rpx/.test(s), '首页主操作块圆角统一 32rpx');
  assert.ok(/\.task-wrap\s*\{[^}]*display:\s*flex/.test(s) && /\.taskblock\.main\s*\{[^}]*order:\s*-1/.test(s),
    '主任务块应排在前（管理模式下管理任务在上、教学任务在下）');
});
ok('主次偏重只决定排布，不隐藏任何任务（主配态切换不依赖角色隐藏）', () => {
  const js = fs.readFileSync(path.join(__dirname, '../pages/index/index.js'), 'utf8');
  assert.ok(/_biasOfRole/.test(js) && /homeBias/.test(js));
  assert.ok(/patchMeta\(\{ homeBias/.test(js), '手动偏重要走数据层落盘');
  assert.ok(!/wx\.(get|set|remove)StorageSync/.test(js), '页面不得直接读写存储');
});

console.log('\n【D. 排课次入口按课程选择】');
ok('无课程去建课、单门课直达、多门课弹课程列表选哪门进哪门', () => {
  db.users.switchHome();
  navs.length = 0;
  page.openLessonPick();
  assert.strictEqual(navs[0], '/pages/mgr/mgr?tabK=crs');
  const c1 = db.courses.create({ name: '静物', clsIds: [cls.id] }).item;
  navs.length = 0;
  page.openLessonPick();
  assert.strictEqual(navs[0], '/pkg-low/lessons/lessons?id=' + c1.id);
  assert.strictEqual(page.data.coursePickShow, false);
  db.courses.create({ name: '素描', clsIds: [cls.id] });
  navs.length = 0;
  page.openLessonPick();
  assert.strictEqual(page.data.coursePickShow, true);
  assert.strictEqual(page.data.pickCourses.length, 2);
  assert.strictEqual(navs.length, 0, '多门课先选课，不直达第一门');
  page.pickCourse({ currentTarget: { dataset: { id: c1.id } } });
  assert.strictEqual(page.data.coursePickShow, false);
  assert.strictEqual(navs[0], '/pkg-low/lessons/lessons?id=' + c1.id);
  page.closeLessonPick();
  assert.strictEqual(page.data.coursePickShow, false);
});

console.log('\nverify_home_nav: ' + pass + ' passed');
