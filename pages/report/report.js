// pages/report/report.js —— 课后成长报告（方案 docs/report-plan-2026-12-01.md P0-2）
// 老师端：选课次（1 次或多次）→ 长页预览 → 发布到家长端 / 分享；
// 家长端：只读，固定展示「最近一次填过报告内容的课次组」。
// 数据全部来自 records 上选填的报告槽位（diag/gain/focus/msg），本页不落任何新数据。
const db = require('../../utils/db');
const icons = require('../../utils/icons');
const theme = require('../../utils/theme');
const photocloud = require('../../utils/photocloud');

// 评价分档配色：与 student 页同款（优秀/最佳绿、良好橙、加油/待提高蓝灰）
const TAG_GOOD = ['优秀', '最佳'];
const tagCls = t => !t ? '' : TAG_GOOD.indexOf(t) > -1 ? 'good' : t === '良好' ? 'mid' : 'low';

// 评语行拆分：维度名（浅色）+ 正文（深色），与 student 页同款
const parseLine = t => {
  const i = t.indexOf('：') > -1 ? t.indexOf('：') : t.indexOf(':');
  return i > -1
    ? { label: t.slice(0, i), text: t.slice(i + 1).replace(/^\s+/, '') }
    : { label: '', text: t };
};

// 有没有填报告内容：四个槽位任一非空即算（家长端锚点/老师端默认勾选共用）
const hasRep = r => !!((r.diag || []).length || String(r.gain || '').trim()
  || String(r.focus || '').trim() || String(r.msg || '').trim());

Page({
  data: {
    isParent: false, sid: 0, stu: null, sessChips: [], selKeys: [],
    diag: [], gain: '', focus: '', msg: '', kblocks: [],
    lessonCount: 0, termText: '', teacherName: '', unsentCount: 0, hasAny: false,
    icoShare: icons.user, empty: ''
  },
  onLoad(q) {
    this.sid = +q.sid || +q.id || 0;   // 兼容 sid / id 两种参数名（分享卡与入口统一）
  },
  onShow() {
    theme.apply(this);
    this.render();
  },
  // 按班级 + 课次把记录分组（新 → 旧）；跨班学生各班独立成组，label 带班级名防串
  _groups(recs) {
    const by = {};
    recs.forEach(r => {
      const key = r.cid + ':' + (r.session || 0);
      const g = by[key] || (by[key] = { key, cid: r.cid, session: r.session || 0, records: [], hasRep: false });
      g.records.push(r);
      if (hasRep(r)) g.hasRep = true;
    });
    // 组内日期取最大（补录的更早课次日期仍正确代表该次课）；组间按日期新 → 旧
    return Object.keys(by).map(k => {
      const g = by[k];
      g.records.sort((a, b) => b.id - a.id);
      g.date = g.records.reduce((m, r) => (r.date > m ? r.date : m), g.records[0].date || '');
      // 补录自定义时刻：取组内最新一条的时刻展示（老记录空串不显示）
      g.time = g.records[0].time || '';
      g.clsName = db.classes.name(g.cid);
      return g;
    }).sort((a, b) => (a.date === b.date ? b.session - a.session : (a.date < b.date ? 1 : -1)));
  },
  render() {
    const isParent = db.auth.isParent();
    const s = db.students.get(this.sid);
    if (!s) {
      wx.showToast({ title: this.sid ? '该学生不在你的查看范围' : '没有找到这个学生', icon: 'none' });
      setTimeout(() => wx.navigateBack(), 900);
      return;
    }
    const recs = db.records.ofStudent(this.sid);
    const groups = this._groups(recs);

    // 课次选择：老师可多选；家长锁定「最近一次有报告内容」的组（没有 → 空态）
    let selKeys;
    if (isParent) {
      const hit = groups.find(g => g.hasRep);
      selKeys = hit ? [hit.key] : [];
    } else {
      if (!this._touched) {
        const hit = groups.find(g => g.hasRep) || groups[0];
        selKeys = hit ? [hit.key] : [];
        this._sel = selKeys.slice();
      } else {
        selKeys = this._sel;
      }
    }
    const sessChips = isParent ? [] : groups.map(g => ({
      k: g.key, on: selKeys.indexOf(g.key) > -1,
      n: g.clsName + ' · 第' + (g.session || 1) + '课' + (g.date ? ' ' + g.date.slice(5) : '') + (g.time ? ' ' + g.time : '') + (g.hasRep ? ' · 已填' : '')
    }));
    const sel = groups.filter(g => selKeys.indexOf(g.key) > -1);

    // 报告槽位：所选组里「日期最新的有值记录」说了算（多次课不拼串，取阶段结论）
    const repRecs = [];
    sel.forEach(g => g.records.forEach(r => { if (hasRep(r)) repRecs.push(r); }));
    repRecs.sort((a, b) => (a.date === b.date ? b.id - a.id : (a.date < b.date ? 1 : -1)));
    const anchor = repRecs[0] || null;
    const diag = anchor ? (anchor.diag || []).filter(x => String(x || '').trim()) : [];

    // 课堂记录区块：每组一段（照片 + 逐条评语），顺序与所选组一致。
    // 评语去重：同一段评语重复出现（历史重复保存的记录）只保留第一条——
    // 相同文字连排两遍只会让报告显得不体面；不同内容的记录照常逐条展示。
    const kblocks = sel.map(g => {
      const seenNotes = [];
      const items = g.records.map(r => ({
        id: r.id, course: r.course || '', tag: r.tag || '', tcls: tagCls(r.tag),
        noteLines: String(r.note || '').split('\n').filter(Boolean).map(parseLine)
      })).filter(it => {
        const text = it.noteLines.map(l => (l.label || '') + (l.text || '')).join('\n');
        if (text && seenNotes.indexOf(text) > -1) return false;
        if (text) seenNotes.push(text);
        return true;
      });
      return {
        key: g.key, clsName: g.clsName, session: g.session, date: g.date,
        photos: g.records.reduce((arr, r) => arr.concat(r.photos || []), []).filter(photocloud.liveMedia),
        items
      };
    });

    // 学期进度（与 student 页同口径：term 班 active 报名，已上=记录条数，共=报名总数）
    let termUsed = 0, termTotal = 0, hasTerm = false;
    db.enrollments.ofStudent(s.id).forEach(en => {
      if (en.status !== 'active') return;
      if (db.classes.mode(en.clsId) !== 'term') return;
      termUsed += recs.filter(r => Number(r.cid) === Number(en.clsId)).length;
      if ((en.totalHours || 0) > 0) { hasTerm = true; termTotal += en.totalHours; }
    });

    const clsNames = sel.map(g => g.clsName).filter((v, i, arr) => arr.indexOf(v) === i).join(' · ');
    const dates = sel.reduce((arr, g) => arr.concat(g.records.map(r => r.date)), []).sort();
    const teacherName = db.settings().teacher || '老师';
    const unsentCount = sel.reduce((n, g) => n + g.records.filter(r => !r.sent).length, 0);
    const lessonCount = sel.reduce((n, g) => n + g.records.length, 0);
    this.setData({
      isParent, sid: this.sid,
      stu: { name: s.name, photo: s.photo, clsNames },
      dateRange: dates.length ? (dates[0] === dates[dates.length - 1] ? dates[0] : dates[0] + ' ~ ' + dates[dates.length - 1]) : '',
      sessChips, selKeys,
      diag, gain: anchor ? String(anchor.gain || '').trim() : '',
      focus: anchor ? String(anchor.focus || '').trim() : '',
      msg: anchor ? String(anchor.msg || '').trim() : '',
      kblocks, lessonCount,
      termText: hasTerm ? '已上 ' + termUsed + ' / 共 ' + termTotal + ' 次' : '',
      teacherName, unsentCount,
      hasAny: !!(diag.length || (anchor && (anchor.gain || anchor.focus || anchor.msg)))
    });
  },
  // 老师：勾 / 取消一次课（至少保留一组，全取消会让报告页空掉，直接不让取消最后一组）
  toggleSess(e) {
    const k = e.currentTarget.dataset.k;
    const sel = this._sel.slice();
    const i = sel.indexOf(k);
    if (i > -1) {
      if (sel.length <= 1) { wx.showToast({ title: '至少保留一次课', icon: 'none' }); return; }
      sel.splice(i, 1);
    } else {
      sel.push(k);
    }
    this._sel = sel;
    this._touched = true;
    this.render();
  },
  // 发布：把所选组里未发布的记录批量标 sent（逐条过 record.send 权限，denied 如实回报）
  publish() {
    const recs = db.records.ofStudent(this.sid);
    const groups = this._groups(recs).filter(g => this.data.selKeys.indexOf(g.key) > -1);
    const ids = groups.reduce((arr, g) => arr.concat(g.records.filter(r => !r.sent).map(r => r.id)), []);
    if (!ids.length) return;
    const out = db.records.markSent(ids);
    if (out.ok === false) { wx.showToast({ title: out.msg || '发布失败', icon: 'none' }); return; }
    const denied = out.denied || 0;
    wx.showToast({
      title: '已发布 ' + out.count + ' 条' + (denied ? '，' + denied + ' 条无权限未发布' : ''),
      icon: denied ? 'none' : 'success'
    });
    this.render();
  },
  previewPhoto(e) {
    const urls = e.currentTarget.dataset.urls || [];
    wx.previewImage({ urls, current: urls[+e.currentTarget.dataset.i] || urls[0] });
  },
  onShareAppMessage() {
    return {
      title: (this.data.stu ? this.data.stu.name : '') + ' 的课后成长报告',
      path: '/pages/report/report?sid=' + this.sid
    };
  }
});
