// pkg-low/accts/accts.js —— 课时账总账：全机构「学生 × 班级」一页看全、单个调整、流水可查
// 数据全部来自现有 enrollments / ledger，不新增表；调整走 enrollmentAdjust，逐条留流水。
const db = require('../../utils/db');
const theme = require('../../utils/theme');
const voice = require('../../utils/voice');
const icons = require('../../utils/icons');

const PRESETS = [
  { v: '20', t: '续费 +20' }, { v: '10', t: '+10' }, { v: '5', t: '+5' },
  { v: '2', t: '送课 +2' }, { v: '1', t: '+1' }, { v: '-1', t: '扣课 -1' }
];
const FILTERS = [
  { k: 'all', t: '全部' }, { k: 'unopen', t: '未开账' },
  { k: 'low', t: '余课≤2' }, { k: 'over', t: '已超扣' }
];
const LEDGER_LABEL = {
  enroll: '开课时账', consume: '上课消课', adjust: '调整课时', carry_in: '结转带入',
  transfer: '转班带入', remove: '删记录退回', restore: '还原记录补扣'
};
const fmtDay = ts => {
  const d = new Date(Number(ts) || 0);
  return Number(ts) ? ((d.getMonth() + 1) + '月' + d.getDate() + '日') : '';
};

Page({
  data: Object.assign({
    canMgr: false, q: '', filter: 'all', filters: FILTERS,
    clsOpts: [{ id: 0, name: '全部班级' }], clsIdx: 0, expanded: 0,
    stat: { rows: 0, open: 0, unopen: 0, low: 0, over: 0, remain: 0 },
    rows: [],
    adjSheet: { on: false, enId: 0, stuName: '', clsName: '', delta: '', note: '', err: '' },
    adjKbH: 0, adjScrollInto: '', adjPresets: PRESETS, micKey: ''
  }, icons.std()),

  onShow() { theme.apply(this); this.refresh(); },

  refresh() {
    const canMgr = db.auth.can('term.manage');
    const q = String(this.data.q || '').trim().toLowerCase();
    const filter = this.data.filter;
    const clsId = (this.data.clsOpts[this.data.clsIdx] || {}).id || 0;
    const all = [];
    db.enrollments.list().forEach(en => {
      if (!en || en.removed || en.status !== 'active') return;
      const s = db.students.get(en.studentId);
      if (!s || s.removed) return;
      const cls = db.classes.get(en.clsId);
      const total = en.totalHours || 0, used = en.usedHours || 0;
      const remain = total - used;
      const unopen = total <= 0, low = !unopen && remain >= 0 && remain <= 2, over = remain < 0;
      const recent = db.ledger.ofEnrollment(en.id).slice(0, 12).map(ev => ({
        id: ev.id, date: fmtDay(ev.createdAt), tLabel: LEDGER_LABEL[ev.type] || ev.type,
        delta: ev.delta || 0, deltaText: (ev.delta > 0 ? '+' : '') + (ev.delta || 0),
        balance: ev.balance, note: ev.note || ''
      }));
      all.push({
        enId: en.id, sid: s.id, stuName: s.name || '', stuNo: s.no || '',
        clsId: en.clsId, clsName: cls ? cls.name : '已删班级',
        total, used, remain, unopen, low, over,
        pill: unopen ? 'pill-draft' : over ? 'pill-over' : low ? 'pill-low' : 'pill-ok',
        tag: unopen ? '未开账' : over ? '已超扣' : low ? '余课紧张' : '正常',
        recent
      });
    });
    const clsIds = {};
    all.forEach(r => { clsIds[r.clsId] = r.clsName; });
    const clsOpts = [{ id: 0, name: '全部班级' }].concat(
      Object.keys(clsIds).map(id => ({ id: Number(id), name: clsIds[id] }))
    );
    const stat = {
      rows: all.length,
      open: all.filter(r => !r.unopen).length,
      unopen: all.filter(r => r.unopen).length,
      low: all.filter(r => r.low).length,
      over: all.filter(r => r.over).length,
      remain: all.reduce((a, r) => a + r.remain, 0)
    };
    const rows = all.filter(r => {
      if (clsId && r.clsId !== clsId) return false;
      if (q && (r.stuName.toLowerCase().indexOf(q) < 0 && r.stuNo.toLowerCase().indexOf(q) < 0)) return false;
      if (filter === 'unopen') return r.unopen;
      if (filter === 'low') return r.low;
      if (filter === 'over') return r.over;
      return true;
    });
    this.setData({ canMgr, clsOpts, clsIdx: Math.min(this.data.clsIdx, clsOpts.length - 1), stat, rows });
  },

  onQ(e) { this.setData({ q: e.detail.value }, () => this.refresh()); },
  onMic(e) { voice.dictate(this, e.currentTarget.dataset.k); },
  onCls(e) { this.setData({ clsIdx: +e.detail.value }, () => this.refresh()); },
  setFilter(e) { this.setData({ filter: e.currentTarget.dataset.k, expanded: 0 }, () => this.refresh()); },
  toggleLedger(e) {
    const en = Number(e.currentTarget.dataset.en);
    this.setData({ expanded: this.data.expanded === en ? 0 : en });
  },
  goStudent(e) {
    const sid = Number(e.currentTarget.dataset.sid);
    if (sid) wx.navigateTo({ url: '/pages/student/student?id=' + sid });
  },

  // 单个调整：续费 +N / 送课 +N / 扣课 -N，原因必填，逐条写流水
  openAdj(e) {
    const r = this.data.rows.filter(x => x.enId === Number(e.currentTarget.dataset.en))[0];
    if (!r) return;
    this.setData({
      adjKbH: 0, adjScrollInto: '',
      adjSheet: { on: true, enId: r.enId, stuName: r.stuName, clsName: r.clsName, delta: '', note: '', err: '' }
    });
  },
  onAdjInput(e) { this.setData({ ['adjSheet.' + e.currentTarget.dataset.k]: e.detail.value, 'adjSheet.err': '' }); },
  pickAdjDelta(e) { this.setData({ 'adjSheet.delta': String(e.currentTarget.dataset.v), 'adjSheet.err': '' }); },
  onAdjKb(e) { this.setData({ adjKbH: Number((e.detail || {}).height) || 0 }); },
  onAdjFocus(e) { this.setData({ adjScrollInto: 'adj-' + e.currentTarget.dataset.k }); },
  onAdjMic() { voice.dictate(this, 'adjSheet.note'); },
  saveAdj() {
    const sh = this.data.adjSheet;
    const delta = Math.round(Number(sh.delta) || 0);
    const note = String(sh.note || '').trim();
    if (!delta) { this.setData({ 'adjSheet.err': '调整次数不能为 0（续费填 20，扣课填 -1）' }); return; }
    if (!note) { this.setData({ 'adjSheet.err': '请填写调整原因' }); return; }
    const r = db.enrollments.adjust(sh.enId, delta, note);
    if (!r.ok) { this.setData({ 'adjSheet.err': r.msg || '保存失败，请重试' }); return; }
    this.setData({ adjKbH: 0, adjScrollInto: '', adjSheet: { on: false, enId: 0, stuName: '', clsName: '', delta: '', note: '', err: '' } });
    wx.showToast({ title: '课时已调整', icon: 'success' });
    this.refresh();
  },
  closeAdj() { this.setData({ adjKbH: 0, adjScrollInto: '', 'adjSheet.on': false }); },
  noop() {}
});
