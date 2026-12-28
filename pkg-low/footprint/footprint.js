// pkg-low/footprint/footprint.js —— 我的成果足迹：跨机构只读回看「我录入过的记录」
// 方案 docs/teacher-perms-plan.md §6：记录归属机构（离职后机构侧保留），
// 这里只按作者身份把历史捞出来看，无任何写路径。
// 取数顺序：云端 footprint 动作（换机也能看，含已离开的机构）→ 云不可用退本地跨机构聚合。
const db = require('../../utils/db');
const api = require('../../utils/api');
const theme = require('../../utils/theme');

const TAG_GOOD = ['优秀', '最佳'];
const tagCls = t => !t ? '' : TAG_GOOD.indexOf(t) > -1 ? 'good' : t === '良好' ? 'mid' : 'low';

Page({
  data: {
    loading: true, fromCloud: false, orgs: [], total: 0, empty: ''
  },
  onLoad() {
    theme.apply(this);
    this.load();
  },
  onShow() { theme.apply(this); },
  onPullDownRefresh() { this.load(() => wx.stopPullDownRefresh()); },
  load(done) {
    const finish = (orgs, fromCloud) => {
      const total = orgs.reduce((n, g) => n + g.records.length, 0);
      this.setData({
        loading: false, fromCloud, orgs, total,
        empty: total ? '' : '还没有录入过记录；录了课以后，这里能跨机构回看你的教学足迹'
      });
      if (done) done();
    };
    // 先本地兜底渲染（快、离线可用），云端可用再覆盖成权威数据
    const local = db.records.footprint();
    if (local && local.ok) finish(this.decorate(local.orgs || []), false);
    else finish([], false);
    if (api.enabled()) {
      api.footprint().then(out => {
        if (out && out.ok && Array.isArray(out.orgs)) finish(this.decorate(out.orgs), true);
      });
    }
  },
  decorate(orgs) {
    return (orgs || []).map(g => ({
      orgName: g.orgName || '该机构',
      count: g.records ? g.records.length : (g.count || 0),
      records: (g.records || []).map(r => ({
        id: r.id, date: r.date || '', session: r.session || 0,
        head: (r.cls ? r.cls + ' · ' : '') + (r.stu || ''),
        course: r.course || '', tag: r.tag || '', tcls: tagCls(r.tag),
        score: r.score, note: String(r.note || '').trim(),
        photos: (r.photos || []).slice(0, 3)
      }))
    }));
  },
  previewPhoto(e) {
    const urls = e.currentTarget.dataset.urls || [];
    wx.previewImage({ urls, current: urls[+e.currentTarget.dataset.i] || urls[0] });
  }
});
