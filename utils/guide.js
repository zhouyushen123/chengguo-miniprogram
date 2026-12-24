// utils/guide.js —— 分阶段引导流水线引擎（方案见 docs/guide-pipeline-plan-2026-11-29.md v3）
//
// 为什么单独一个文件：引导状态是"本机×机构×角色路径"的进度账，既不是业务实体（进 db 会污染模型），
// 也不能散在各页面（计数/补判定/复活规则必须只有一处实现）。与 firstrun.js 同层，但能力更强：
// firstrun 是"弹一次永久消失"，这里是"每步 3 次、第 3 次给关闭开关、新场景复活、做完自动推进"。
//
// 定稿规则（周老师拍板 1A/2C/3A/4B + V1~V12）：
//   V1  状态按「机构 × 路径」分桶，切机构/切身份互不污染
//   V2  refresh() 统一扫全部 done 信号，页面 onShow 只调这一个入口
//   V3  首启补判定：一次性算完所有数据信号，从第一个未完成步亮起（老机构自动对齐进度）
//   V4  旧 hintOnce 已弹过的步骤记 n=1，不重弹 3 次
//   V5  条件不可满足的步骤 skip（≠挂起），首页卡跳到下一个可执行步，条件恢复自动归队
//   V7  done / skipped 都是终态，业务回退不回滚；muted 的复活只对未完成步骤生效
//   V10 展示即计数（tick 返回时 +1）；第 3 次带「不再提醒」；第 4 次起静默
//   V11 步骤带权限键，无权限按 skip 处理（引擎只有一种"跳过"语义）
//   V12 一人机构：O4 提示第 1 次就带「就我一个人教」optOut，跳过为终态、设置页可改
const db = require('./db');

const KEY = 'chengguo_guide_v1';
const OFF_KEY = 'chengguo_guide_off_v1';
const LEGACY_HINTS_KEY = 'chengguo_hints_v1';
const ENC_DAYS = 7;              // 引导全部完成后，鼓励文案保留 7 天再淡出（1A 退役规则）

/* ---------------- 步骤定义（O=负责人路径，T=老师路径） ---------------- */
// done:    数据层事实信号（refresh 每次扫）
// skip:    条件不可满足 → 本轮不亮不挂起（V5）
// trig:    场景提示的额外触发条件（不满足时提示条不出现，但步骤仍是"当前步"）
// scene:   提示条所在页面（index 卡不受 scene 限制）
// autoDone: 认知型步骤，看过 3 次即算完成（拍板 3A，防流水线死锁）
// optOut:  「用不上」按钮（V12，一期仅 O4）
const DEF = {
  /* ---- 负责人路径 ---- */
  O1: { role: 'owner', t: '建第一个班级', text: '先建一个班，学生和成果都挂在班里', url: '/pages/mgr/mgr?tabK=cls', perm: 'class.write',
        done: () => db.classes.list().length > 0 },
  O2: { role: 'owner', t: '给班级录课程', text: '在班级里录入课程内容（如"石膏几何体"），家长端按课程看成果', url: '/pages/mgr/mgr?tabK=course', perm: 'course.write',
        done: () => db.courses.list().some(c => (c.classIds || []).length > 0) },
  O3: { role: 'owner', t: '添加学生', text: '班级建好了，把学生加进来才能录成果', url: '/pages/mgr/mgr?tabK=stu', perm: 'student.write',
        done: () => db.students.list().length > 0 },
  O4: { role: 'owner', t: '邀请老师协作', text: '班里的事可以请其他老师一起录：在「我的 → 邀请成员」生成机构码',
        url: '/pages/mgr/mgr?tabK=member', perm: 'member.manage', scene: 'cls', optOut: '就我一个人教',
        done: () => db.members.list().filter(m => ['owner', 'admin', 'teacher'].indexOf(m.role) > -1).length >= 2 },
  O5: { role: 'owner', t: '录第一条成果', text: '选学生、打分、写评语，第一条成果就这样录成了', url: '/pages/index/index', scene: 'record',
        done: () => db.records.list().length > 0 },
  O6: { role: 'owner', t: '发布给家长', text: '录入时勾「发送到家长端」，家长从邀请卡进入就能看到', url: '/pages/index/index', scene: 'record', critical: true,
        trig: () => db.records.list().some(r => !r.sent),
        done: () => db.records.list().some(r => r.sent) },
  // 这一步做的是「把家长请进来」，不是「发成果」——文案写错会让人以为要先录完课才能做。
  // 落点直达发卡：mgr 学生页签带 card=1，只有一个学生时自动弹卡；不落「新增成员」表单——
  // 手工填姓名/手机/关联孩子是管理员建档的边缘路径，家长确认时自己填，老师零填写。
  O7: { role: 'owner', t: '让家长加入', text: '选一个孩子生成邀请卡，转发到家长的家庭群，家人各自点开确认就能看到成果', url: '/pages/mgr/mgr?tabK=stu&card=1', perm: 'member.manage', scene: 'cls', critical: true,
        trig: () => db.members.list().every(m => m.role !== 'parent') && !_aux().cardSentAt,
        // 发过邀请卡也算做完：老师该做的动作已经做了，剩下的等家长点确认，不该一直催他
        done: () => db.members.list().some(m => m.role === 'parent') || !!_aux().cardSentAt },
  O8: { role: 'owner', t: '看看家长反馈', text: '发布后家长看不看、留没留言，在「家长反馈」里能查到', url: '/pages/feedback/feedback', scene: 'cls',
        done: null },   // UI 打点：打开反馈页即完成（数据层拿不到已读数）
  O9: { role: 'owner', t: '试试批量录入', text: '全班一起录更快：班级页右上角「批量录入」，照片一池子分给学生', url: '/pages/index/index', scene: 'record',
        trig: () => _aux().ownSaves >= 2,
        done: null },   // UI 打点：批量页保存成功
  /* ---- 老师路径 ---- */
  T2: { role: 'teacher', t: '认识班级页', text: '这里能看到班里每个学生的录入状态，点色块直接录入', url: '/pages/index/index', scene: 'cls',
        skip: () => db.classes.list().length === 0,
        done: null },   // UI 打点：进过班级详情
  T3: { role: 'teacher', t: '录第一条成果', text: '选学生、打分、写评语，第一条成果就这样录成了', url: '/pages/index/index', scene: 'record',
        skip: () => db.classes.list().length === 0,
        done: () => _ownRecords().length > 0 },
  T4: { role: 'teacher', t: '课程名一键复用', text: '录入页的课程名会记住班里录过的，点一下就填上，不用每次打字', url: '/pages/index/index', scene: 'record',
        skip: () => db.classes.list().length === 0,
        trig: () => _ownRecords().length >= 2,
        done: () => _ownRecords().length >= 3 },   // 或点过历史 chips（UI 打点）
  T5: { role: 'teacher', t: '试试批量录入', text: '全班一起录更快：班级页右上角「批量录入」，照片一池子分给学生', url: '/pages/index/index', scene: 'record',
        trig: () => _aux().ownSaves >= 2,
        done: null },   // UI 打点：批量页保存成功
  T6: { role: 'teacher', t: '可以补录以前的课', text: '上次的课忘录了？批量录入页能把记录归到更早的课次和日期', url: '/pages/index/index', scene: 'record', autoDone: true,
        skip: () => db.classes.list().length === 0,
        trig: () => _ownRecords().length >= 3,
        done: null },
  T7: { role: 'teacher', t: '发布给家长', text: '录入时勾「发送到家长端」，家长从邀请卡进入就能看到', url: '/pages/index/index', scene: 'record', critical: true,
        skip: () => db.classes.list().length === 0,
        trig: () => _ownRecords().some(r => !r.sent),
        done: () => _ownRecords().some(r => r.sent) },
  T8: { role: 'teacher', t: '拍坏了可以删', text: '录得不满意？学生页每条记录带「删除」，删掉的在回收站能恢复', url: '/pages/index/index', scene: 'cls',
        skip: () => db.classes.list().length === 0,
        trig: () => _ownRecords().length >= 5,
        done: null }    // UI 打点：删除过一条自己的记录
};
const PATH_OF = role => (['owner', 'admin'].indexOf(role) > -1 ? 'owner' : (role === 'teacher' ? 'teacher' : ''));

/* ---------------- 状态存取（V1：机构 × 路径分桶） ---------------- */
let _cache = null;
function _load() {
  if (_cache) return _cache;
  let raw = {};
  try { raw = wx.getStorageSync(KEY) || {}; } catch (e) { raw = {}; }
  _cache = raw;
  _migrateLegacy(raw);
  return raw;
}
function _bucket() {
  const o = db.orgs.current();
  const path = PATH_OF(db.auth.role());
  if (!o || !path) return null;
  const bkey = o.id + ':' + path;
  const all = _load();
  if (!all[bkey]) all[bkey] = { steps: {}, aux: {} };
  return { all, bkey, bucket: all[bkey], defs: DEF, path };
}
function _st(key) {
  const b = _bucket();
  if (!b) return null;
  if (!b.bucket.steps[key]) b.bucket.steps[key] = { n: 0, muted: false, skipped: false, doneAt: 0 };
  return b.bucket.steps[key];
}
function _aux() {
  const b = _bucket();
  if (!b) return {};
  if (!b.bucket.aux) b.bucket.aux = {};
  return b.bucket.aux;
}
function _save() { try { wx.setStorageSync(KEY, _load()); } catch (e) { /* 存不下就算了 */ } }
function _me() { const a = db.auth.actor(); return a ? a.userId : ''; }
function _ownRecords() { const me = _me(); return db.records.list().filter(r => r.tid === me); }

/* V4 迁移：旧 hintOnce 已弹过的，对应步骤记 n=1，不从头再弹 3 次 */
function _migrateLegacy(all) {
  if (all.__migrated) return;
  all.__migrated = 1;
  let legacy = {};
  try { legacy = wx.getStorageSync(LEGACY_HINTS_KEY) || {}; } catch (e) { legacy = {}; }
  const path = PATH_OF(db.auth.role());
  const key = path === 'teacher' ? 'T2' : (path === 'owner' ? 'O4' : '');
  if (key && legacy['cls-guide'] && (!all._pendingLegacy || all._pendingLegacy.indexOf(key) === -1)) {
    all._pendingLegacy = (all._pendingLegacy || []).concat(key);   // 延迟到对应桶第一次使用时落账
  }
  _flushPendingLegacy(all);
}
function _flushPendingLegacy(all) {
  const pend = all._pendingLegacy || [];
  if (!pend.length) return;
  const b = _bucket();
  if (!b) return;
  pend.forEach(key => {
    if (b.path === (key[0] === 'O' ? 'owner' : 'teacher')) {
      if (!b.bucket.steps[key]) b.bucket.steps[key] = { n: 1, muted: false, skipped: false, doneAt: 0 };
    }
  });
  all._pendingLegacy = pend.filter(key => {
    const want = key[0] === 'O' ? 'owner' : 'teacher';
    return b.path !== want;   // 只有当前路径的落完账才摘掉
  });
}

/* ---------------- 主开关（尊重老手：设置页一键关） ---------------- */
function masterOff() { try { return !!wx.getStorageSync(OFF_KEY); } catch (e) { return false; } }
function setMasterOff(off) {
  try {
    off ? wx.setStorageSync(OFF_KEY, 1) : wx.removeStorageSync(OFF_KEY);
    // 设置页重新打开新手引导时，一并收回「关闭首页卡」的标记，让引导卡能回来
    if (!off) { const a = _aux(); delete a.cardHidden; _save(); }
  } catch (e) { /* 同上 */ }
}
/* 首页引导卡「× / 左滑」关闭：只收起这张卡，不动流水线进度，
 * 也不立刻弹出下一步（否则关一张又来一张，跟牛皮膏药一样）。
 * 想再看：设置 → 新手引导，关一次再开即可恢复。 */
function dismissCard() { _aux().cardHidden = 1; _save(); }

/* ---------------- V2+V3：统一信号扫描（含首启补判定 + V7 复活） ---------------- */
function refresh() {
  if (db.auth.isParent() || masterOff()) return;
  const b = _bucket();
  if (!b) return;
  Object.keys(b.defs).forEach(key => {
    if (b.defs[key].role !== b.path) return;
    const def = b.defs[key];
    const s = _st(key);
    if (def.done && !s.doneAt && def.done()) s.doneAt = Date.now();   // V3 补判定：数据到位就标完成
  });
  _revive(b);
  _maybeDoneAll(b);
  _save();
}
/* V7 复活：muted/静默的未完成步骤，新场景出现时重新给 3 次 */
function _revive(b) {
  const aux = _aux();
  const clsCount = db.classes.list().length;
  const ownSaves = _ownRecords().length;
  const ownClsIds = _ownRecords().map(r => r.cid).filter((v, i, a) => a.indexOf(v) === i);
  const o4 = b.bucket.steps.O4;
  if (o4 && !o4.doneAt && !o4.skipped && o4.muted && clsCount > (aux.lastCls || 0)) {
    o4.n = 0; o4.muted = false;   // 新建了班级 → 邀老师的机会重新给 3 次
  }
  aux.lastCls = clsCount;
  const t4 = b.bucket.steps.T4;
  if (t4 && !t4.doneAt && t4.muted && ownClsIds.some(id => (aux.lastClsIds || []).indexOf(id) === -1)) {
    t4.n = 0; t4.muted = false;   // 换了个新班录入 → 课程复用提示重新给 3 次
  }
  aux.lastClsIds = ownClsIds;
  const t5 = b.bucket.steps.T5;
  if (t5 && !t5.doneAt && t5.muted && ownSaves - (aux.lastOwnSaves || 0) >= 2) {
    t5.n = 0; t5.muted = false;   // 又连续录了 2 条单条 → 批量提示重新给 3 次
  }
  if (!t5 || !t5.muted) aux.lastOwnSaves = ownSaves;
}
/* 全部适用步骤完成/跳过 → 记鼓励文案起始时间（1A 退役规则） */
function _maybeDoneAll(b) {
  const aux = _aux();
  if (aux.doneAllAt) return;
  const keys = Object.keys(b.defs).filter(k => b.defs[k].role === b.path);
  const allSettled = keys.every(k => {
    const s = b.bucket.steps[k] || {};
    return s.doneAt || s.skipped;
  });
  if (allSettled) { aux.doneAllAt = Date.now(); _save(); }
}

/* ---------------- 首页「下一步」卡（1A） ---------------- */
function card() {
  if (db.auth.isParent() || masterOff() || _aux().cardHidden) return null;
  // 全新机构交给首页的开通卡（onboard），流水线不重复铺路
  if (db.classes.list().length === 0 && db.students.list().length === 0) return null;
  const b = _bucket();
  if (!b) return null;
  const aux = _aux();
  if (aux.doneAllAt && Date.now() - aux.doneAllAt > ENC_DAYS * 864e5) return null;
  const cal = _calendar();
  if (aux.doneAllAt) {
    return { step: null, encouragement: { text: '引导完成，功能入口都在首页', sub: '有需要可在 设置 → 新手引导 重看提示' }, calendar: cal };
  }
  const cur = _current(b);
  const keys = Object.keys(b.defs).filter(k => b.defs[k].role === b.path);
  const prog = { cur: keys.filter(k => (b.bucket.steps[k] || {}).doneAt).length + 1, total: keys.filter(k => !(b.bucket.steps[k] || {}).skipped).length };
  if (!cur) return cal.show ? { step: null, calendar: cal } : null;
  return {
    step: {
      key: cur.key, title: cur.def.t, text: cur.def.text, url: cur.def.url,
      critical: !!cur.def.critical, optOut: cur.def.optOut || '',
      prog
    },
    calendar: cal
  };
}
/* 当前步：第一个未完成、未跳过、未被 skip 条件挡住的步骤（V5/V11 统一为"跳过"语义） */
function _current(b) {
  const keys = Object.keys(b.defs).filter(k => b.defs[k].role === b.path);
  for (let i = 0; i < keys.length; i++) {
    const def = b.defs[keys[i]];
    const s = b.bucket.steps[keys[i]] || {};
    if (s.doneAt || s.skipped) continue;
    if (def.perm && !db.auth.can(def.perm)) continue;          // V11
    if (def.skip && def.skip()) continue;                       // V5
    return { def, key: keys[i] };
  }
  return null;
}

/* ---------------- 场景提示条（V10：展示即计数；2C：critical 分级） ---------------- */
function scene(page) {
  if (db.auth.isParent() || masterOff()) return null;
  const b = _bucket();
  if (!b) return null;
  const cur = _current(b);
  if (!cur || cur.def.scene !== page) return null;
  if (cur.def.trig && !cur.def.trig()) return null;
  const s = _st(cur.key);
  if (s.muted) return null;
  s.n += 1;
  if (s.n > 3) return null;                                   // V10：第 4 次起静默（第 3 次没点关闭就不再打扰）
  if (cur.def.autoDone && s.n >= 3) s.doneAt = Date.now();    // 拍板 3A：看过 3 次即完成
  _save();
  return {
    key: cur.key, text: cur.def.text,
    critical: !!cur.def.critical,
    third: s.n >= 3 && !s.doneAt,                              // 第 3 次才给「不再提醒」
    optOut: cur.def.optOut || ''
  };
}

/* ---------------- 动作：完成打点 / 不再提醒 / 一人机构 / 重置 ---------------- */
function markDone(key) {
  const def = DEF[key];
  if (!def) return;
  const b = _bucket();
  if (!b || b.path !== def.role) return;   // 只记当前路径的步骤（批量页会同时打 O9/T5 两个点）
  const s = _st(key);
  if (!s.doneAt) { s.doneAt = Date.now(); _save(); }
}
/* 发出邀请卡 = 「让家长加入」这一步老师该做的动作已完成。
 * 云端不落本地的卡记录，所以在这里记一笔时间戳；O7 的 done 认这个信号，
 * 免得家长还没点确认时首页一直催「让家长加入」。下次 refresh 会把它落成 doneAt。 */
function markCardSent() {
  _aux().cardSentAt = Date.now();
  _save();
}
function mute(key) {
  const s = _st(key);
  if (!s) return;
  s.muted = true;
  _save();
}
function optOut(key) {
  const s = _st(key);
  if (!s) return;
  s.skipped = true;                    // V12：一人机构，终态；设置页可改
  _maybeDoneAll(_bucket());
  _save();
}
function reset(key) {
  const s = _st(key);
  if (!s) return;
  s.n = 0; s.muted = false; s.skipped = false; s.doneAt = 0;
  const b = _bucket();
  if (b && b.bucket.aux) delete b.bucket.aux.doneAllAt;   // 重开步骤时鼓励文案一并收回
  _save();
}
function list() {
  if (db.auth.isParent()) return { path: '', items: [], off: masterOff() };
  const b = _bucket();
  if (!b) return { path: '', items: [], off: masterOff() };
  const cur = _current(b);
  const items = Object.keys(b.defs).filter(k => b.defs[k].role === b.path).map(k => {
    const s = b.bucket.steps[k] || { n: 0 };
    return {
      key: k, t: b.defs[k].t,
      status: s.doneAt ? 'done' : s.skipped ? 'optout' : s.muted || s.n >= 3 ? 'muted' : (cur && cur.key === k ? 'current' : 'pending'),
      n: s.n || 0
    };
  });
  return { path: b.path, items, off: masterOff() };
}

/* ---------------- 日历步 C1：学期结转（拍板 4B，时间驱动不占流水线） ---------------- */
function _calendar() {
  const hide = { show: false };
  if (!db.auth.isAdmin()) return hide;
  const soon = [];
  const today = new Date();
  const days = d => Math.floor((new Date(d + 'T23:59:59') - today) / 864e5);
  db.terms.activeList().forEach(t => {
    if (t.builtIn || !t.endDate) return;                        // V8：内置长期班不参与
    const dd = days(t.endDate);
    if (dd > 7) return;
    const carryCls = db.classes.list().some(c => c.mode === 'carry' && c.termId === t.id);
    if (!carryCls) return;
    soon.push({ t, overdue: dd < 0 });
  });
  if (!soon.length) return hide;
  soon.sort((a, b2) => (a.overdue === b2.overdue) ? days(a.t.endDate) - days(b2.t.endDate) : (a.overdue ? -1 : 1));
  const first = soon[0];
  return {
    show: true,
    critical: first.overdue,                                     // V8：逾期升关键级
    text: first.overdue
      ? '学期「' + first.t.name + '」已结束，还有课时结转没办，去结转向导处理'
      : '学期「' + first.t.name + '」' + days(first.t.endDate) + ' 天后结束，记得办课时结转',
    url: '/pkg-low/terms/terms'
  };
}

module.exports = {
  KEY, OFF_KEY,
  refresh, card, scene, markDone, mute, optOut, reset, list, markCardSent, dismissCard,
  masterOff, setMasterOff
};
