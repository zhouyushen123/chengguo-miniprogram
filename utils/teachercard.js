// utils/teachercard.js —— 老师邀请卡（可反复用的一张卡，发给同事自己确认加入）
//
// 为什么要做成卡片而不是邀请码：老师拿到 6 位码后还得先搜到本小程序、再进「输入邀请码」，
// 一堆人卡在"不知道去哪填码"。卡片是小程序链接，点开直接落到 join 页的确认界面。
//
// 与家长卡（invite_cards 里 role='parent'）同集合、同分享链路，区别在云端：
//   - 不绑学生、不需要学号，认领即以 teacher 身份加入（进来后再分班）
//   - 只有负责人/管理员能发
//   - 30 天有效、可反复转发给多位老师，不做「一人一卡」的一次性消耗
//
// 本模块只负责：生成卡片 + 给页面提供 onShareAppMessage 的返回值 + 卡面文案。
// 弹层的 wxml / wxss 由调用页（mine / orgid）各自承载——微信要求分享按钮在页面里。
const api = require('./api');
const sync = require('./sync');
const db = require('./db');

function expText(ts) {
  const d = new Date(Number(ts) || 0);
  if (!Number(ts)) return '';
  return (d.getMonth() + 1) + ' 月 ' + d.getDate() + ' 日';
}

// 生成卡片，成功后通过 page.setData({ teacherCard }) 展示分享弹层。
// 先强推一轮：服务端判权限靠「成员表里有我这条 + openid 对得上」，
// 刚建好的机构没推上去会白挨一个 NO_MEMBER（与家长卡、邀请码同一条坑）。
function create(page, perms) {
  if (!page || !api.enabled()) {
    wx.showToast({ title: '网络未就绪，请稍后重试', icon: 'none' });
    return;
  }
  if (page.data.teacherBusy) return;
  page.setData({ teacherBusy: true });
  wx.showLoading({ title: '生成卡片', mask: true });
  const orgId = (db.auth.member() || {}).orgId;
  const packIds = Array.isArray(perms) ? perms : require('./db/permissions').PACK_IDS;
  sync.syncNow({ force: true }).catch(() => {})
    .then(() => api.cardCreate(0, orgId, 'teacher', packIds))
    .then(out => {
      wx.hideLoading();
      page.setData({ teacherBusy: false });
      if (!out || !out.ok) {
        const msg = out && out.code === 'NO_MEMBER'
          ? '云端还没同步完，等半分钟再试一次'
          : ((out && out.msg) || '生成失败，请检查网络');
        wx.showToast({ title: msg, icon: 'none' });
        return;
      }
      page.setData({ teacherCard: {
        token: out.token,
        orgName: out.orgName || '',
        exp: expText(out.expiresAt),
        permsText: '已开启 ' + packIds.length + ' 项功能权限'
      } });
    })
    .catch(() => {
      wx.hideLoading();
      page.setData({ teacherBusy: false });
      wx.showToast({ title: '生成卡片失败，请重试', icon: 'none' });
    });
}

function close(page) { if (page) page.setData({ teacherCard: null }); }

// 页面 onShareAppMessage 里调：有老师卡就返回老师邀请卡，否则回 null 让页面走默认分享。
function share(page) {
  const c = page && page.data && page.data.teacherCard;
  if (!c || !c.token) return null;
  return {
    title: (c.orgName ? c.orgName + ' · ' : '') + '邀请你担任老师',
    path: '/pages/join/join?card=' + c.token
  };
}

module.exports = { create, close, share };
