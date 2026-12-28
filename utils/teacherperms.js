// utils/teacherperms.js —— 发老师卡前的「功能权限」勾选弹层（我的 / 机构与身份页共用）
//
// 口径：默认把老师能拥有的 6 个功能包全部预选，负责人只做减法；至少保留一项。
// 选完把包 id 数组交给 teachercard.create，写进卡与 members.perms，
// 前端 permissions.js 与云端 syncv2 同时按它拦截，不是只藏按钮。
const perms = require('./db/permissions');
const teachercard = require('./teachercard');

function rows(selected) {
  const sel = Array.isArray(selected) ? selected : perms.PACK_IDS;
  return perms.TEACHER_PACKS.map(p => ({
    k: p.k, n: p.n, d: p.d, on: sel.indexOf(p.k) > -1
  }));
}

function open(page) {
  if (!page) return;
  page.setData({ permSheet: { on: true, rows: rows(perms.PACK_IDS), err: '' } });
}

function close(page) { if (page) page.setData({ permSheet: null }); }

function toggle(page, k) {
  if (!page || !page.data.permSheet) return;
  const list = page.data.permSheet.rows.map(r => (r.k === k ? Object.assign({}, r, { on: !r.on }) : r));
  page.setData({ 'permSheet.rows': list, 'permSheet.err': '' });
}

function confirm(page) {
  if (!page || !page.data.permSheet) return;
  const chosen = page.data.permSheet.rows.filter(r => r.on).map(r => r.k);
  if (!chosen.length) {
    page.setData({ 'permSheet.err': '至少保留一项功能权限' });
    return;
  }
  page.setData({ permSheet: null });
  teachercard.create(page, chosen);
}

// 宿主页面在 onLoad 里调一次：把弹层事件挂到页面对象上（两个宿主页共用一份逻辑）
function bind(page) {
  if (!page) return;
  page.openPermSheet = function () { open(page); };
  page.closePermSheet = function () { close(page); };
  page.togglePerm = function (e) { toggle(page, e.currentTarget.dataset.k); };
  page.confirmPerms = function () { confirm(page); };
}

module.exports = { rows, open, close, toggle, confirm, bind };
