const db = require('../../utils/db');
const api = require('../../utils/api');
const sec = require('../../utils/sec');
const icons = require('../../utils/icons');
const theme = require('../../utils/theme');
const draft = require('../../utils/draft');
const guide = require('../../utils/guide');

// 班级详情页：学生「本次录入」三状态（未录/已录/已发布）+ 筛选；下方本班记录支持按课次、日期、等级筛选
// 三状态按【课次】算而不是自然日：同一节课两个老师分两天录，状态依然准确。
// 节点由老师手动「结清」推进，不要求全员录完（请假/缺席的直接略过）。
// 色块排序：未录入 > 已录入 > 已发布（未录入的排最前，提醒优先录入），同状态内保持姓氏拼音序
const TAGS = ['待提高', '加油', '良好', '优秀', '最佳'];
const ST_WEIGHT = { none: 0, rec: 1, sent: 2 };

Page({
  data: {
    cls: null,
    tiles: [], shown: [],
    counts: { none: 0, rec: 0, sent: 0 }, pending: 0,
    filts: [{ n: '全部', c: 0 }, { n: '未录入', c: 0 }, { n: '已录入', c: 0 }, { n: '已发布', c: 0 }], filt: '全部',
    // 记录筛选：课次 + 日期 + 等级
    sess: 1, sessOpts: ['不限课次'], sessIdx: 0,
    dateOpts: ['不限日期'], dateIdx: 0,
    tagOpts: ['全部等级'].concat(TAGS), tagIdx: 0,
    recs: [], recTotal: 0, allCount: 0,
    canSettle: false, hasCurRecs: false,
    // 家长回执：本次课已发布记录里，有多少家长真的打开看过；有留言时也在这里露一句
    fbReady: false, fbSeen: 0, fbSent: 0, fbNotes: 0,
    // 一次性引导条：多班级 / 多老师协作（冯老师访谈：功能都在，但用户不知道）
    guideHint: '',
    icoChevD: icons.chevronDown, icoChev: icons.chevron
  },
  onLoad(q) {
    this.clsId = +q.id || 0;
  },
  onShow() { theme.apply(this); this.render(); },
  render() {
    const cls = db.classes.get(this.clsId);
    // 班级不在可见范围内时给出明确提示，而不是留一个白屏
    if (!cls) {
      wx.showToast({ title: '该班级不在你的管理范围', icon: 'none' });
      setTimeout(() => wx.navigateBack(), 900);
      return;
    }
    wx.setNavigationBarTitle({ title: cls.name });
    // 引导流水线场景提示（v3）：当前步若落在班级页（绑课程/添学生/邀老师/发布/回收站认知）就亮提示条。
    // 展示即计数（V10），第 3 次带「不再提醒」，O4 第 1 次就带「就我一个人教」（V12）；
    // 旧 hintOnce('cls-guide') 已迁移进引擎（V4）。老师进班即完成 T2（完成信号=进过班级页）。
    guide.markDone('T2');
    guide.refresh();
    const g = guide.scene('cls');
    this.setData({
      guideHint: g ? g.text : '',
      guideThird: !!(g && g.third),
      guideOpt: (g && g.optOut) || '',
      guideKey: g ? g.key : ''
    });
    // 本次录入 = 班级当前课次（session），不再按自然日
    const cur = Math.max(1, cls.session || 1);
    const students = db.students.of(this.clsId);
    const all = db.records.ofClass(this.clsId);
    // 有未保存草稿的学生（C0-1 分槽草稿）：色块上标「草稿」，谁没录完一眼看出
    const draftSids = draft.recSids(this.clsId);
    // 本次课每名学生的记录 → 三状态
    const curRecs = {};
    all.forEach(r => {
      if (r.session !== cur) return;
      const arr = curRecs[r.sid] || (curRecs[r.sid] = []);
      arr.push(r);
    });
    const statusOf = sid => {
      const arr = curRecs[sid];
      if (!arr || !arr.length) return 'none';
      return arr.some(r => r.sent) ? 'sent' : 'rec';
    };
    const tiles = students.map(s => ({ id: s.id, name: s.name, st: statusOf(s.id),
      draft: draftSids.indexOf(s.id) > -1 }))
      .sort((a, b) => ST_WEIGHT[a.st] - ST_WEIGHT[b.st]);
    const counts = {
      none: tiles.filter(x => x.st === 'none').length,
      rec: tiles.filter(x => x.st === 'rec').length,
      sent: tiles.filter(x => x.st === 'sent').length
    };
    // 本次待发布记录数（已录入但未发布）
    const pending = all.filter(r => r.session === cur && !r.sent).length;
    // 结清按钮的显隐只看「本次课有没有记录」：下面班级记录里全是往期课次时，
    // 不该出现「结清本次课」——空课次没有可发布、可收尾的成果。
    const curCount = all.filter(r => r.session === cur).length;
    // 记录筛选：课次（从新到旧）+ 日期（从新到旧）
    const sesses = [...new Set(all.map(r => r.session).filter(s => s > 0))].sort((a, b) => b - a);
    const sessOpts = ['不限课次'].concat(sesses.map(s => '第' + s + '课'));
    const dates = [...new Set(all.map(r => r.date))].sort((a, b) => b.localeCompare(a));
    const dateOpts = ['不限日期'].concat(dates);
    this._all = all;
    // 统计直接融进筛选页签：「未录入 2」一眼看出各状态多少人，不再单独占一行
    const filts = [
      { n: '全部', c: tiles.length },
      { n: '未录入', c: counts.none },
      { n: '已录入', c: counts.rec },
      { n: '已发布', c: counts.sent }
    ];
    this.setData({
      cls: { id: cls.id, name: cls.name },
      sess: cur, sessOpts, tiles, counts, filts, dateOpts, pending,
      // 结清 = 开启下一课的节点动作，能往这个班录课的人才能做；
      // 且本次课至少录了 1 条才显示（历史课次的记录不算）
      canSettle: db.auth.can('record.create', { clsId: this.clsId }),
      hasCurRecs: curCount > 0,
      allCount: this._all.length,
      // 已发布总数（B0-2 去向提示用）：不依赖云回执，本地计数
      pubCount: this._all.filter(r => r.sent).length
    }, () => { this._applyTiles(); this._applyRecs(); });
    this._loadFb();
  },
  // 本次课「家长已看 x/y」：只统计已发布的记录（没发布的家长本来也看不到）
  _loadFb() {
    const cur = this.data.sess;
    const sent = (this._all || []).filter(r => r.session === cur && r.sent);
    if (!sent.length || !api.enabled()) {
      if (this.data.fbReady) this.setData({ fbReady: false, fbSeen: 0, fbSent: 0, fbNotes: 0 });
      return;
    }
    const rids = sent.map(r => r.id).slice(0, 50);
    api.fbStats(rids).then(r => {
      if (!r || !r.ok) return;
      const st = r.stats || {};
      let seen = 0, notes = 0;
      rids.forEach(id => {
        const s = st[id];
        if (!s) return;
        if (s.viewed) seen++;
        notes += s.notes || 0;
      });
      this.setData({ fbReady: true, fbSeen: seen, fbSent: rids.length, fbNotes: notes });
    });
  },
  goFeedback() { wx.navigateTo({ url: '/pages/feedback/feedback?id=' + this.clsId }); },
  // 引导条按钮：不再提醒（V10，第 3 次才有）／就我一个人教（V12，一人机构跳过）
  muteGuide() {
    if (this.data.guideKey) guide.mute(this.data.guideKey);
    this.setData({ guideHint: '', guideThird: false, guideOpt: '' });
    wx.showToast({ title: '已关闭，可在 设置 → 新手引导 重开', icon: 'none' });
  },
  optOutGuide() {
    const self = this;
    wx.showModal({
      title: '按一人机构设置？',
      content: '「邀请老师协作」这一步将不再提示；以后机构扩张了可在 设置 → 新手引导 里重开。',
      confirmText: '就我一个人',
      success: res => {
        if (!res.confirm) return;
        guide.optOut(self.data.guideKey);
        self.setData({ guideHint: '', guideOpt: '', guideThird: false });
      }
    });
  },
  // 引导条只弹这一次，点 × 即收起（不再计数，下次进还会再提示）
  closeGuide() { this.setData({ guideHint: '' }); },
  // 学生状态筛选
  pickFilt(e) {
    this.setData({ filt: e.currentTarget.dataset.f }, () => this._applyTiles());
  },
  _applyTiles() {
    const f = this.data.filt;
    const map = { '全部': null, '未录入': 'none', '已录入': 'rec', '已发布': 'sent' };
    const st = map[f];
    this.setData({ shown: st ? this.data.tiles.filter(x => x.st === st) : this.data.tiles });
  },
  // 记录筛选：课次 + 日期 + 等级
  onSess(e) { this.setData({ sessIdx: +e.detail.value }, () => this._applyRecs()); },
  onDate(e) { this.setData({ dateIdx: +e.detail.value }, () => this._applyRecs()); },
  onTag(e) { this.setData({ tagIdx: +e.detail.value }, () => this._applyRecs()); },
  _applyRecs() {
    const sessV = this.data.sessOpts[this.data.sessIdx];
    const date = this.data.dateOpts[this.data.dateIdx];
    const tag = this.data.tagOpts[this.data.tagIdx];
    const list = this._all.filter(r =>
      (this.data.sessIdx === 0 || r.session === Number(sessV.replace(/[^0-9]/g, ''))) &&
      (this.data.dateIdx === 0 || r.date === date) &&
      (this.data.tagIdx === 0 || r.tag === tag)
    );
    const recs = list.slice(0, 50).map(r => {
      return { id: r.id, sid: r.sid, name: db.students.name(r.sid) || '—', course: r.course, date: r.date, score: r.score, tag: r.tag || '', sent: r.sent, sess: r.session || 0 };
    });
    this.setData({ recs, recTotal: list.length });
  },
  // 结清本次课：发布本次未发布的记录 + 进入下一课。不要求全员录完（请假/缺席直接略过）。
  sendAll() {
    if (!this.data.canSettle) {
      wx.showToast({ title: db.auth.denyReason('record.create'), icon: 'none' });
      return;
    }
    const cur = this.data.sess;
    const recs = db.records.ofClass(this.clsId).filter(r => r.session === cur);
    // 按钮已按本次记录数隐藏；这里再兜一层，防止旧渲染/外部调起把空课次白白推进
    if (!recs.length) {
      wx.showToast({ title: '本次课还没有录入记录', icon: 'none' });
      return;
    }
    const unSent = recs.filter(r => !r.sent).length;
    const unRec = this.data.counts.none;
    const parts = ['本次已录 ' + (recs.length ? this.data.counts.rec + this.data.counts.sent : 0) + ' 人'];
    if (unRec) parts.push('未录 ' + unRec + ' 人（请假/缺席将略过）');
    if (unSent) parts.push(unSent + ' 条将发布给家长');
    wx.showModal({
      title: '结清第 ' + cur + ' 次课？',
      content: parts.join('，') + '。结清后进入第 ' + (cur + 1) + ' 次课的录入。',
      confirmText: '结清',
      success: res => {
        if (!res.confirm) return;
        // 结清前记下要发布的清单：settle 成功后把这批推到云端（数据层不碰 api，推送归页面）
        const toPush = recs.filter(r => !r.sent).map(r => r.id);
        const out = db.records.settle(this.clsId);
        if (!out.ok) { wx.showToast({ title: out.msg || '结清失败，请重试', icon: 'none' }); return; }
        toPush.forEach(id => {
          const r = db.records.get(id);
          if (r && r.sent) api.pushRecord(r);
        });
        let tip = '已进入第 ' + out.session + ' 次课';
        if (out.sent) tip = '已发布 ' + out.sent + ' 条，' + tip;
        if (out.denied) tip += ('，' + out.denied + ' 条无权发布');
        wx.showToast({ title: tip, icon: out.denied ? 'none' : 'success' });
        // 触达已订阅的家长（未配模板/没人订阅时云端静默跳过，不阻塞结清主流程）
        const published = db.records.ofClass(this.clsId)
          .filter(r => r.session === cur && r.sent);
        if (out.sent || published.length) {
          api.familyNotify({ items: sec.itemsFromRecords(published, db.students.name, db.classes.name) });
        }
        this.render(); // 课次已推进，三状态/计数/筛选即时刷新
      }
    });
  },
  // 成绩单批量录入：全班一次补本次课（课后凭记忆/课堂照片批量处理的主入口）
  goBatch() {
    wx.navigateTo({ url: '/pkg-low/batch/batch?id=' + this.clsId });
  },
  // 点学生色块 → 录入页（班级、学生已带好）
  goRecord(e) {
    const sid = +e.currentTarget.dataset.sid;
    // #2 该生本次课已录过 → 直接进那条记录的编辑态（回显原分数/评语），
    // 不再是空白新建态（默认 85 分）——老师「改了分重开还是 85」的困惑源
    const cur = this.data.sess;
    const mine = db.records.ofClass(this.clsId).find(r => r.sid === sid && r.session === cur);
    if (mine) {
      wx.navigateTo({ url: '/pages/record/record?rid=' + mine.id });
      return;
    }
    getApp().globalData.pick = {
      cls: this.clsId, sid,
      score: 85, photos: [], videos: [], audio: null, tag: '', note: '', rid: null, course: ''
    };
    wx.navigateTo({ url: '/pages/record/record' });
  },
  openRec(e) {
    wx.navigateTo({ url: '/pages/student/student?id=' + e.currentTarget.dataset.sid + '&rid=' + e.currentTarget.dataset.rid });
  }
});
