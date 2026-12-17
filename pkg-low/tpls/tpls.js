// 模板面板：mode=select 多选插入留言 / mode=preview 通知文本预览；也承载模板管理（新增/编辑/删除/语音录入）
const db = require('../../utils/db');
const stt = require('../../utils/stt');
const icons = require('../../utils/icons');
const theme = require('../../utils/theme');

Page({
  data: { mode: 'manage', groups: [], sel: [], previewText: '', addingIdx: -1,
    pvPhotos: [], pvVideos: [], pvAudio: null, hasMedia: false,
    // H-20：预览要像家长端卡片，不再只是「一段通知文本 + 附件列表」
    pvName: '—', pvAva: '', pvCls: '', pvCourse: '', pvScore: 0, pvTag: '',
    pvDate: '', pvNoteLines: [],
    // 模板是机构统一话术：负责人/管理员/老师都能改（2026-12 放宽），家长只读
    canEdit: false,
    icoMic: icons.mic(icons.brand()), icoEdit: icons.edit, icoClose: icons.close, icoPlus: icons.plus(icons.brand()), icoAudio: icons.audio },
  onLoad(q) {
    this.mode = q.mode || 'manage';
    const pick = getApp().globalData.pick || {};
    this.sel = pick.tplSel || [];
    this.setData({ mode: this.mode, sel: this.sel.slice(), canEdit: db.auth.can('template.write') });
    this.render();
    if (this.mode === 'preview') this.buildPreview();
  },
  onShow() { theme.apply(this); this.render(); },
  onUnload() { if (this._au) this._au.destroy(); },
  render() {
    const t = db.templates.list();
    this.setData({ groups: t.map((g, i) => ({ id: g.id, n: g.name, i, opts: g.options.map((o, j) => ({ o, j, on: this.sel.includes(i + ':' + j) })) })) });
  },
  toggleOpt(e) {
    const k = e.currentTarget.dataset.k;
    const i = this.sel.indexOf(k);
    if (i >= 0) this.sel.splice(i, 1); else this.sel.push(k);
    this.setData({ sel: this.sel.slice() });
    this.render();
  },
  // 保留选择并返回录入页（record 页 onShow 时读取 pick.tplSel 写入 note）
  confirmSel() {
    const pick = getApp().globalData.pick || (getApp().globalData.pick = {});
    pick.tplSel = this.sel.slice();
    const list = db.templates.list();
    const lines = this.sel.map(k => {
      const [d, j] = k.split(':').map(Number);
      const g = list[d];
      return g ? (g.name + '：' + g.options[j]) : '';
    }).filter(Boolean);
    pick.noteInsert = lines.join('\n');
    wx.navigateBack();
  },
  clearSel() { this.sel = []; this.setData({ sel: [] }); this.render(); },
  // —— 维度级管理（2026-12：学科差异大，维度也要能加/改名/删，不只选项）——
  // 新增维度：机构级模板池追加一个空维度，选项进去后再加
  addTpl() {
    wx.showModal({
      title: '新增模板维度', editable: true, placeholderText: '如：色彩感知 / 构图能力',
      success: r => {
        if (!r.confirm || !r.content || !r.content.trim()) return;
        const res = db.templates.create({ name: r.content.trim() });
        if (!res.ok) { wx.showToast({ title: res.msg, icon: 'none' }); return; }
        this.render(); wx.showToast({ title: '已新增，去加选项' });
      }
    });
  },
  renameTpl(e) {
    const i = +e.currentTarget.dataset.i;
    const g = db.templates.list()[i];
    if (!g) return;
    wx.showModal({
      title: '重命名维度', editable: true, content: g.name,
      success: r => {
        if (!r.confirm || !r.content || !r.content.trim()) return;
        const res = db.templates.update(g.id, { name: r.content.trim() });
        if (!res.ok) { wx.showToast({ title: res.msg, icon: 'none' }); return; }
        this.render(); wx.showToast({ title: '已改名' });
      }
    });
  },
  delTpl(e) {
    const i = +e.currentTarget.dataset.i;
    const g = db.templates.list()[i];
    if (!g) return;
    wx.showModal({
      title: '删除「' + g.name + '」整个维度？', content: '维度下的 ' + g.options.length + ' 个选项一起删除，不影响已发出的记录',
      success: r => {
        if (!r.confirm) return;
        const res = db.templates.remove(g.id);
        if (!res.ok) { wx.showToast({ title: res.msg, icon: 'none' }); return; }
        // 整维度删除后，后面的维度整体前移一位，选中键同步平移
        this.sel = this.sel.filter(k => k.split(':')[0] !== String(i)).map(k => {
          const p = k.split(':'), d = +p[0], o = +p[1];
          return d > i ? (d - 1) + ':' + o : k;
        });
        this.setData({ sel: this.sel.slice() });
        this.render(); wx.showToast({ title: '已删除维度' });
      }
    });
  },
  // —— 模板管理 ——
  addOpt(e) {
    const i = +e.currentTarget.dataset.i;
    const g = db.templates.list()[i];
    if (!g) return;
    wx.showModal({
      title: '新增「' + g.name + '」选项', editable: true, placeholderText: '输入选项内容',
      success: r => {
        if (!r.confirm || !r.content || !r.content.trim()) return;
        const res = db.templates.addOption(g.id, r.content.trim());
        if (!res.ok) { wx.showToast({ title: res.msg, icon: 'none' }); return; }
        this.render(); wx.showToast({ title: '已添加' });
      }
    });
  },
  editOpt(e) {
    const i = +e.currentTarget.dataset.i, j = +e.currentTarget.dataset.j;
    const g = db.templates.list()[i];
    if (!g) return;
    wx.showModal({
      title: '编辑选项', editable: true, content: g.options[j],
      success: r => {
        if (!r.confirm || !r.content || !r.content.trim()) return;
        const res = db.templates.updateOption(g.id, j, r.content.trim());
        if (!res.ok) { wx.showToast({ title: res.msg, icon: 'none' }); return; }
        this.render(); wx.showToast({ title: '已修改' });
      }
    });
  },
  delOpt(e) {
    const i = +e.currentTarget.dataset.i, j = +e.currentTarget.dataset.j;
    const g = db.templates.list()[i];
    if (!g) return;
    wx.showModal({
      title: '删除该选项？', success: r => {
        if (!r.confirm) return;
        const res = db.templates.removeOption(g.id, j);
        if (!res.ok) { wx.showToast({ title: res.msg, icon: 'none' }); return; }
        // 选中项随删除位移：同维度中被删项之后的整体前移一位
        this.sel = this.sel.filter(k => k !== i + ':' + j).map(k => {
          const p = k.split(':'), d = +p[0], o = +p[1];
          return (d === i && o > j) ? (d + ':' + (o - 1)) : k;
        });
        this.setData({ sel: this.sel.slice() });
        this.render(); wx.showToast({ title: '已删除' });
      }
    });
  },
  // 语音录入新选项：接入「微信同声传译」插件后，说话内容自动成为该维度的新选项
  voiceOpt(e) {
    const i = +e.currentTarget.dataset.i;
    const g = db.templates.list()[i];
    if (!g) return;
    if (!stt.available()) { wx.showToast({ title: '需配置同声传译插件，详见 README', icon: 'none', duration: 2500 }); return; }
    if (this.recog) { this.recog.stop(); return; }
    this.setData({ addingIdx: i });
    this.recog = stt.createRecognizer({
      onDone: t => {
        this.recog = null; this.setData({ addingIdx: -1 });
        if (!t) return;
        const res = db.templates.addOption(g.id, t);
        this.render();
        wx.showToast({ title: res.ok ? ('已加入「' + g.name + '」') : res.msg, icon: 'none' });
      },
      onError: () => { this.recog = null; this.setData({ addingIdx: -1 }); wx.showToast({ title: '识别失败，请重试', icon: 'none' }); }
    });
    this.recog.start();
  },
  // —— 家长视角预览（H-20）——
  // 通知文本仍保留，但降级成卡片下方的「可复制文案」；主体是家长打开小程序时
  // 真正会看到的那张成果卡：孩子、课程、分数档位、评语全文、照片/语音。
  buildPreview() {
    const pick = getApp().globalData.pick || {};
    const s = db.students.get(pick.sid);
    const lines = (pick.note || '').split('\n').filter(Boolean);
    // score 兜底：某些入口的 pick 没带分数，别把「undefined」拼给家长
    const scoreTxt = (pick.score === undefined || pick.score === null || pick.score === '') ? '—' : pick.score;
    const txt = `【橙果·课后成果】${s ? s.name : '—'} 同学今天的${db.classes.name(pick.cls)}·${pick.course || ''}课成果：${scoreTxt}分${pick.tag ? '（' + pick.tag + '）' : ''}\n${lines.map(l => '· ' + l).join('\n')}`;
    const d = new Date();
    const pad = n => (n < 10 ? '0' : '') + n;
    this.setData({
      previewText: txt,
      pvName: s ? s.name : '—', pvAva: s ? (s.photo || '') : '',
      pvCls: db.classes.name(pick.cls) || '', pvCourse: pick.course || '',
      pvScore: pick.score || 0, pvTag: pick.tag || '',
      pvDate: d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()),
      pvNoteLines: lines,
      pvPhotos: pick.photos || [], pvVideos: pick.videos || [], pvAudio: pick.audio || null,
      hasMedia: (pick.photos || []).length > 0 || (pick.videos || []).length > 0 || !!pick.audio
    });
  },
  pvPhoto(e) {
    const i = +e.currentTarget.dataset.i;
    wx.previewImage({ current: this.data.pvPhotos[i], urls: this.data.pvPhotos });
  },
  pvPlayAudio() {
    if (!this.data.pvAudio) return;
    if (this._au) this._au.destroy();
    this._au = wx.createInnerAudioContext();
    this._au.src = this.data.pvAudio;
    this._au.play();
  },
  copyPreview() {
    wx.setClipboardData({ data: this.data.previewText, success: () => wx.showToast({ title: '已复制，可发给家长', icon: 'none' }) });
  }
});
