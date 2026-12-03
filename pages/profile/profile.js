const db = require('../../utils/db');
const theme = require('../../utils/theme');
const voice = require('../../utils/voice');
const tel = require('../../utils/phone');
const icons = require('../../utils/icons');
const { dateStr } = require('../../utils/term-presets');

Page({
  data: { fields: [
    // 这个页面没有字段级标签，placeholder 就是家长唯一能看到的「这格是什么」，
    // 所以每条都必须是「字段名（示例/说明）」，不能只写用途——不然一填内容就认不出了
    { k: 'nick', label: '昵称', ph: '昵称（孩子的小名）' },
    { k: 'birth', label: '生日', ph: '生日（如：2018-06-01）' },
    { k: 'school', label: '学校/班级', ph: '学校 / 班级（如：实验小学一年级）' },
    { k: 'phone', label: '联系电话', ph: '手机号（11 位，方便老师联系）', type: 'number' },
    { k: 'wechat', label: '微信号', ph: '微信号（选填，方便老师联系）' },
    { k: 'level', label: '当前水平', ph: '当前水平（如：已学 1 年）' },
    { k: 'goal', label: '学习目标', ph: '学习目标（如：考级 / 兴趣培养）' },
    { k: 'note', label: '备注', ph: '备注（其他需要老师了解的信息）' }
  ], f: {}, today: '', birthDef: '', icoChevD: icons.chevronDown },
  onShow() { theme.apply(this); },

  onLoad(q) {
    this.sid = +q.id;
    const s = db.students.get(this.sid);
    const p = (s && s.profile) || {};
    // 出生日期只认 YYYY-MM-DD：早期是自由输入框，存过 2014/9/18 这类写法，
    // 原样塞进 picker 会被判无效。不合格式的当没填，让家长重选一次。
    const birth = /^\d{4}-\d{2}-\d{2}$/.test(p.birth || '') ? p.birth : '';
    this.setData({
      f: { nick: p.nick || '', birth, school: p.school || '', phone: p.phone || '', wechat: p.wechat || '', level: p.level || '', goal: p.goal || '', note: p.note || '' },
      today: dateStr(new Date()),
      // 原生 picker 没有空态：不给起点会落在「今天」，家长随手一点就存成今天出生。
      // 起点只决定滚轮打开时停在哪，界面仍显示「请选择生日」，值保持空。
      birthDef: (new Date().getFullYear() - 10) + '-01-01'
    });
  },
  // 生日：滚轮选完直接写值，格式由系统保证
  onBirth(e) {
    const f = Object.assign({}, this.data.f);
    f.birth = e.detail.value;
    this.setData({ f });
  },
  onInput(e) {
    const f = Object.assign({}, this.data.f);
    const k = e.currentTarget.dataset.k;
    // 手机号输入中只放裸数字（type="number" 容不下 "-"，真机边输边格式化会调乱），失焦再分段
    f[k] = k === 'phone' ? tel.digits(e.detail.value) : e.detail.value;
    this.setData({ f });
  },
  onPhoneBlur() { this.setData({ 'f.phone': tel.fmt(this.data.f.phone) }); },
  submit() {
    const f = this.data.f;
    const ph = tel.digits(f.phone);
    if (ph && !/^1\d{10}$/.test(ph)) { wx.showToast({ title: '手机号需 11 位、1 开头', icon: 'none' }); return; }
    f.phone = ph;
    const r = db.students.updateProfile(this.sid, f);
    if (!r.ok) { wx.showToast({ title: r.msg, icon: 'none' }); return; }
    // 家长填写的是孩子资料，属于学生实体的 profile 字段，一并推云端
    require('../../utils/api').pushRecord({ type: 'profile', sid: r.item.id, profile: r.item.profile });
    wx.showToast({ title: '资料已提交', icon: 'success' });
    setTimeout(() => wx.navigateBack(), 800);
  },
  // 语音输入：点输入框右端的麦克风说话，再点一次结束
  onMic(e) { voice.dictate(this, e.currentTarget.dataset.k); },
  onHide() { voice.stop(this); }
});
