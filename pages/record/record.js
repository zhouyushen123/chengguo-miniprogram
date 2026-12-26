const db = require('../../utils/db');
const api = require('../../utils/api');
const stt = require('../../utils/stt');
const voice = require('../../utils/voice');
const icons = require('../../utils/icons');
const media = require('../../utils/media');
const orient = require('../../utils/orient');   // 手动旋转：老师拍歪的照片点按钮转正
const sec = require('../../utils/sec');
const photocloud = require('../../utils/photocloud');
const theme = require('../../utils/theme');
const aipref = require('../../utils/aipref');
const firstrun = require('../../utils/firstrun');
const draft = require('../../utils/draft');
const guide = require('../../utils/guide');
const sync = require('../../utils/sync');   // 免发卡直达：发布后造认领卡前先同步一轮

// 媒体限制：单个文件 50MB；照片/视频张数取数据层那一份（db.LIMITS），不在这里再写一遍
const MAX_FILE = 50 * 1024 * 1024;
const MAX_PHOTOS = db.LIMITS.photos;
const MAX_VIDEOS = db.LIMITS.videos;

// 评分五档阶梯：待提高（最差）→ 加油（稍差）→ 良好 → 优秀 → 最佳
// anchor 为点击该档时自动填入的代表分
const TAGS = [
  { t: '待提高', anchor: 60 },
  { t: '加油', anchor: 75 },
  { t: '良好', anchor: 85 },
  { t: '优秀', anchor: 92 },
  { t: '最佳', anchor: 98 }
];

// AI 评价的「重点看什么」。k 与云函数 aiEval 的 VIEWS 一一对应：
// 改这里必须同步那边，否则勾了却没生效（tests/verify_ai_guide.js 会拦）。
const AI_VIEWS = [
  { k: 'skill', t: '专业技法' },
  { k: 'compose', t: '画面与结构' },
  { k: 'habit', t: '课堂状态' },
  { k: 'progress', t: '和上次比' },
  { k: 'mood', t: '情绪与状态' }
];

// 【AI 功能总开关】2026-11-24：小程序审核要求「深度合成-AI创作」类目（须第三方
// 备案材料），材料备齐前先隐藏 AI 入口过审，其余功能不受影响。
// 类目通过后把 false 改回 true 即可恢复；AI 合规标识（面板说明/角标/家长端标签）
// 已在 4ebf030 落好，恢复即生效，无需再改。
// AI 入口显隐统一走 utils/flags.js（批量录入页同用一个开关，别再各写一份常量）
const AI_FEATURE_ON = require('../../utils/flags').AI_FEATURE_ON;

Page({
  data: {
    shareCard: null,   // 免发卡直达：首次发布成功后的分享卡（token+rid），弹层转发给家长
    clsId: null, students: [], stuShow: [], stuQuery: '', stuExpanded: false, over45: false,
    courses: [], courseIdx: 0, course: '',
    // 历史课程名：班上还没绑课程时，从本班已录记录里取课程名供一键复用
    hisCourses: [],
    // 未保存状态（C0-3 顶部状态条 + C0-2 退出拦截共用一个开关）
    unsaved: false,
    // 补录切换：归入哪次课（默认本次）。选项末尾恒有「新开」项，一天连上多节不用先结清
    sessMax: 1, sessOpts: ['第1次课'], sessIdx: 0,
    // 个人进度模式：freeMode = 当前学生是否按个人进度（落在课时账 freeMode 上）；
    // sessNum = 实际要落的课次号（跟班 = sessIdx+1；个人模式 = 上次+1 或自定义），progHint = 「已上X·剩Y」
    freeMode: false, progEnId: 0, sessNum: 1, sessAuto: 0, sessManual: false, progHint: '',
    // 上课时间（可自定义）：默认现在；补录改日期/时刻，日期上限今天（picker end + 数据层双拦）
    recDate: '', recTime: '', todayStr: '',
    // 课程维度的课次（lessons）：选了有课次的课程才出现；0 = 不关联
    lessonOpts: [], lessonIds: [0], lessonIdx: 0, canMakeLesson: false,
    lsnSheet: false, lsnForm: { date: '', title: '', content: '' },
    score: 85, tags: TAGS, tag: '',
    note: '', photos: [], videos: [], audio: null, recording: false, recognizing: false, canSend: false, rotating: -1,
    // 成长报告槽位（选填）：阶段总结课才填；diagRows 是诊断项输入行（k 为稳定 key），
    // gain/focus/msg 直接存文本；repOpen 控制折叠区展开（有内容时自动展开）
    repOpen: false, diagRows: [], gain: '', focus: '', msg: '',
    // 评语是否由 AI 生成：决定录入页「AI 生成」角标与家长端合规标识（审核硬要求）
    noteAi: false,
    // AI 引导层：aiChips 是五个可选视角，aiWho 只用来告诉老师「这一条是写给谁、什么课」
    aiBusy: false, aiOpen: false, aiSay: '', aiWho: '',
    // AI 入口显隐：false 时隐藏「AI 评」按钮与引导层（审核期间，见 AI_FEATURE_ON）
    aiOn: AI_FEATURE_ON,
    aiChips: AI_VIEWS.map(v => ({ k: v.k, t: v.t, on: false })),
    selCount: 0, editing: false, saving: false,
    tplOpen: false, tplList: [], sel: [],
    icoCamera: icons.camera, icoAlbum: icons.album, icoAudio: icons.audio,
    icoMic: icons.mic(icons.brand()),   // 输入框麦克风常态图标（学生搜索/报告区 vmic 共用）
    icoOrange: icons.mic(icons.brand()),
    icoWhite: icons.mic('#FFFFFF'),
    icoChevD: icons.chevronDown
  },
  onLoad(q) {
    const app = getApp();
    let pick = app.globalData.pick || {};
    // 【I-09 / J-07】编辑态一律以「记录 id」为准，回库里取原内容，不再信调用方塞满的 pick：
    // 学生档案页只把 rid 放在 URL 上（?rid=），以前 onLoad 完全不读 q，就变成空白新建态，
    // 还残留上一次录入的班级/学生，看起来像「改到别的同学头上」、底部还是「发布到家长端」。
    // 现在两个入口（URL rid / pick.rid）都走同一条路，重建后的 pick 也写回 globalData，
    // 预览页、模板页读到的就是同一条记录的内容。
    const urlRid = q && q.rid ? Number(q.rid) : 0;
    const rid = urlRid || Number(pick.rid) || 0;
    const rec = rid ? db.records.get(rid) : null;
    if (rec) {
      pick = {
        cls: rec.cid, sid: rec.sid, rid: rec.id, score: rec.score,
        tag: rec.tag || '', note: rec.note || '', course: rec.course || '',
        aiGen: rec.aiGen === true,
        // 成长报告槽位：编辑时带回原值（normalizeRecord 白名单恒有字段，老记录缺省 []/''）
        diag: rec.diag || [], gain: rec.gain || '', focus: rec.focus || '', msg: rec.msg || '',
        photos: rec.photos || [], videos: rec.videos || [], audio: rec.audio || null,
        sent: !!rec.sent, date: rec.date, session: rec.session
      };
      app.globalData.pick = pick;
    }
    // 录入入口只开「进行中」学期的班级；编辑已有记录时其班级始终保留（哪怕已归档）
    const activeIds = db.terms.activeList().map(t => t.id);
    let classes = db.classes.list().filter(c => activeIds.indexOf(c.termId) > -1);
    if (pick.cls && !classes.some(c => c.id === pick.cls)) {
      const old = db.classes.get(pick.cls);
      if (old) classes = [old].concat(classes);
    }
    if (!classes.length) classes = db.classes.list();   // 兜底：一个进行中学期都没有时不至于无班可选
    const clsId = pick.cls || (classes[0] && classes[0].id);
    // 编辑老记录时若课程已从班上解绑，仍把它留在下拉里，别悄悄换成第一门课
    let courses = db.courses.of(clsId);
    if (pick.course && !courses.some(c => c.name === pick.course)) {
      courses = [{ id: 0, name: pick.course }].concat(courses);
    }
    // 班上没绑课程时，从本班已录记录里取历史课程名（去重）做快捷选择，
    // 让「录课程」不用先去管理页建课程实体（冯老师访谈：录课麻烦 → 一键复用）。
    // 有绑定课程时不显示（picker 已覆盖，历史名里绑过的会在下拉里）。
    let hisCourses = [];
    if (!courses.length) {
      db.records.ofClass(clsId).forEach(r => {
        const c = String(r.course || '').trim();
        if (c && hisCourses.indexOf(c) === -1) hisCourses.push(c);
      });
    }
    let students = db.students.of(clsId); // 已按姓氏拼音排序
    // 学生转班后仍要能看见/选中记录原本属于谁
    if (pick.sid && !students.some(s => s.id === pick.sid)) {
      const oldStu = db.students.get(pick.sid);
      if (oldStu) students = [oldStu].concat(students);
    }
    // 编辑已有记录时按记录里的课程名定位到下拉项，避免默认落到第一门课
    const ci = Math.max(0, courses.findIndex(c => c.name === pick.course));
    // 课次：默认归入班级当前课次；编辑老记录时默认落在它本来的课次上
    const clsRaw = db.classes.get(clsId);
    const sessMax = Math.max(1, (clsRaw && clsRaw.session) || 1);
    let sess = sessMax;
    let wasSent = false;
    if (rec) {
      if (rec.session >= 1 && rec.session <= sessMax) sess = rec.session;
      // 已发布过的记录再进来是「修改」，不是首发布：按钮文案与提示都要跟着变
      wasSent = !!rec.sent;
    }
    // H-23 双保险：记录列表跳转时直接带上 sent，即使本地按 rid 没查到（权限/同步中）
    // 也必须是「保存修改」，绝不能把已发布的记录显示成「发布到家长端」。
    if (pick.sent) wasSent = true;
    const sessOpts = [];
    for (let i = 1; i <= sessMax; i++) sessOpts.push('第' + i + '次课' + (i === sessMax ? '（本次）' : ''));
    // 「新开」项只在新建态出现：编辑历史记录不许挪课次（数据层也会忽略编辑传的 session）
    if (!rid) sessOpts.push('第' + (sessMax + 1) + '次课（新开）');
    // 上课时间：新建默认现在；编辑带回记录原值（老记录没存时刻则留空 = 按发布时间展示）
    const t0 = new Date();
    const p2 = n => (n < 10 ? '0' : '') + n;
    const todayStr = t0.getFullYear() + '-' + p2(t0.getMonth() + 1) + '-' + p2(t0.getDate());
    this.setData({
      clsId, students, courses, courseIdx: ci, hisCourses,
      sessMax, sessOpts, sessIdx: sess - 1,
      todayStr,
      recDate: rec ? (rec.date || todayStr) : todayStr,
      recTime: rec ? (rec.time || '') : (p2(t0.getHours()) + ':' + p2(t0.getMinutes())),
      over45: students.length > 45,
      course: courses[ci] ? courses[ci].name : pick.course || '',
      // 0 分也是合法分数，不能用 || 兜底成 85
      sid: pick.sid || null, score: (pick.score === undefined || pick.score === null) ? 85 : pick.score,
      tag: pick.tag || '',
      note: pick.note || '', photos: pick.photos || [], videos: pick.videos || [], audio: pick.audio || null,
      noteAi: pick.aiGen === true,
      rid: rid || null, editing: !!rid, wasSent,
      // 编辑态顶部明写改的是谁：老师一眼能看出没串到别的同学
      editStuName: pick.sid ? (db.students.name(pick.sid) || '') : '',
      editCourse: pick.course || '', editDate: pick.date || '',
      // 模板统一由机构维护：老师可选用，改模板需负责人/管理员权限
      canTplEdit: db.auth.can('template.write')
    });
    this._applyStuFilter();
    this._loadLessons();
    this.refreshCan();
    // 成长报告槽位带回（编辑态 / 草稿恢复共用）：有任一值时自动展开折叠区，不让老师以为没存上
    this._loadRep(pick.diag, pick.gain, pick.focus, pick.msg);
    // 自动草稿恢复（C0-1 分槽后）：只在「当前这个学生自己有草稿」时弹恢复窗，
    // 录 B 不再碰 A 的槽（不再互踩/串学生）。未选学生进入时看 0 号槽。
    this._applyProgress(pick.sid);   // 个人进度：按学生课时账重建课次下拉/默认值/提示
    if (!rid) {
      const d = draft.get(clsId, 'rec', pick.sid || 0);
      const hasContent = d && (String(d.note || '').trim() || (d.photos || []).length
        || (d.videos || []).length || d.audio || d.tag || String(d.course || '').trim());
      if (hasContent && (!pick.sid || String(d.sid || '') === String(pick.sid))) {
        const self = this;
        wx.showModal({
          title: '恢复未保存的录入？',
          content: '上次有一次没保存完的单条录入，恢复后继续；不恢复则丢弃。',
          confirmText: '恢复',
          cancelText: '丢弃',
          success: res => {
            if (!res.confirm) { draft.clear(clsId, 'rec'); return; }
            const ci2 = d.course ? self.data.courses.findIndex(c => c.name === d.course) : -1;
            self.setData({
              sid: (pick.sid ? self.data.sid : (d.sid || self.data.sid)) || null,
              score: d.score || 85, tag: d.tag || '', note: d.note || '',
              photos: (d.photos || []).slice(), videos: (d.videos || []).slice(),
              audio: d.audio || null, course: d.course || self.data.course,
              courseIdx: ci2 > -1 ? ci2 : self.data.courseIdx,
              recDate: d.date || self.data.recDate, recTime: d.time || self.data.recTime,
              sessIdx: (d.sess >= 1 && d.sess <= self.data.sessOpts.length) ? d.sess - 1 : self.data.sessIdx,
              // 个人模式的自定义号可能超出选项长度（如第8次），freeMode 下直接信任草稿号
              sessNum: (d.sess >= 1 && (d.sess <= self.data.sessOpts.length || self.data.freeMode))
                ? d.sess : (self.data.sessIdx + 1),
              sessManual: !!(self.data.freeMode && d.sess >= 1 && d.sess !== self.data.sessAuto)
            }, () => {
              self._loadRep(d.diag, d.gain, d.focus, d.msg);   // 报告槽位随草稿恢复（有值自动展开）
              self._applyStuFilter(); self.refreshCan(); self._draftSlot = pick.sid || 0; self._syncGuard();
            });
          }
        });
      }
    }
  },
  // 课程维度的课次列表：只有选中的课程建有课次才出这个选框（选填）。
  // 归档学期的课次带前缀，方便补录历史；默认选日期最接近今天的那次。
  _loadLessons() {
    const c = this.data.courses[this.data.courseIdx];
    const cid = c && c.id;
    // 编辑态不动课次（与 session 同哲学：改历史记录不能悄悄挪课）
    if (!cid || this.data.editing) {
      this.setData({ lessonOpts: [], lessonIds: [0], lessonIdx: 0, canMakeLesson: false });
      return;
    }
    const groups = db.lessons.groups(cid);
    const opts = ['不关联课次'];
    const ids = [0];
    const today = new Date();
    let best = 0, bestDiff = Infinity;
    groups.forEach(g => {
      const prefix = g.term && g.term.status === 'archived' ? '〔' + g.term.name + '〕' : '';
      g.lessons.forEach(l => {
        opts.push(prefix + '第' + l.seq + '次' + (l.date ? ' · ' + l.date.slice(5) : '') + (l.title ? ' · ' + l.title : ''));
        ids.push(l.id);
        if (l.date) {
          const d = Math.abs(new Date(l.date) - today);
          if (d < bestDiff) { bestDiff = d; best = ids.length - 1; }
        }
      });
    });
    this.setData({
      lessonOpts: opts, lessonIds: ids,
      lessonIdx: best,
      canMakeLesson: db.auth.can('lesson.write', { courseId: cid })
    });
  },
  onLesson(e) { this.setData({ lessonIdx: +e.detail.value }); },
  // 快捷新建本次课：录着录着发现课次还没建，就地弹层补一个，不中断录入
  openLsnSheet() {
    const t = new Date();
    const pad = n => (n < 10 ? '0' + n : '' + n);
    this.setData({ lsnSheet: true, lsnForm: { date: t.getFullYear() + '-' + pad(t.getMonth() + 1) + '-' + pad(t.getDate()), title: '', content: '' } });
  },
  closeLsnSheet() { this.setData({ lsnSheet: false }); },
  onLsnForm(e) { this.setData({ ['lsnForm.' + e.currentTarget.dataset.k]: e.detail.value }); },
  saveLsnForm() {
    const f = this.data.lsnForm;
    const c = this.data.courses[this.data.courseIdx];
    if (!c || !c.id) return;
    const r = db.lessons.create(c.id, { date: f.date, title: f.title, content: f.content });
    if (!r.ok) { wx.showToast({ title: r.msg, icon: 'none' }); return; }
    this.setData({ lsnSheet: false });
    this._loadLessons();
    // 自动选中新课次，接着录
    const i = this.data.lessonIds.indexOf(r.item.id);
    if (i > -1) this.setData({ lessonIdx: i });
    wx.showToast({ title: '已建第 ' + r.item.seq + ' 次课', icon: 'none' });
  },
  // 学生选择区：默认只展示 45 人，超出部分折叠；搜索时在全体中匹配
  _applyStuFilter() {
    const q = (this.data.stuQuery || '').trim();
    let list = this.data.students;
    if (q) {
      list = list.filter(s => s.name.indexOf(q) > -1);
    } else if (!this.data.stuExpanded) {
      list = list.slice(0, 45);
    }
    // 已选中的学生始终可见
    if (this.data.sid && !list.some(s => s.id === this.data.sid)) {
      const sel = this.data.students.find(s => s.id === this.data.sid);
      if (sel) list = [sel].concat(list);
    }
    this.setData({ stuShow: list });
  },
  onStuQuery(e) { this.setData({ stuQuery: e.detail.value }); this._applyStuFilter(); },
  toggleStuExpand() { this.setData({ stuExpanded: !this.data.stuExpanded }); this._applyStuFilter(); },
  // 阻止弹窗内点击冒泡到遮罩层的空处理
  noop() {},
  onShow() {
    theme.apply(this); // 主题：根类名 + 图标 + 原生 chrome
    // 从模板页返回：应用所选模板与语音状态
    const pick = getApp().globalData.pick;
    if (pick && pick.noteInsert) {
      const add = pick.noteInsert;
      this.setData({ note: (this.data.note ? this.data.note.replace(/\s+$/, '') + '\n' : '') + add });
      pick.noteInsert = '';
      pick.tplSel = [];
    }
    if (pick) this.setData({ selCount: (pick.tplSel || []).length });
    this.refreshCan();
    // 引导流水线场景提示（v3）：当前步落在录入页（录第一条/发布/课程复用/批量/补录）就亮提示条。
    // V6 分区限额：编辑态不教学；提示条独立于未保存条（unsavedbar 在页面顶部不变）。
    guide.refresh();
    const g = this.data.editing ? null : guide.scene('record');
    this.setData({
      guideHint: g ? g.text : '',
      guideThird: !!(g && g.third),
      guideOpt: '',
      guideKey: g ? g.key : ''
    });
  },
  // 提示条按钮：不再提醒（第 3 次才有）
  muteGuide() {
    if (this.data.guideKey) guide.mute(this.data.guideKey);
    this.setData({ guideHint: '', guideThird: false });
    wx.showToast({ title: '已关闭，可在 设置 → 新手引导 重开', icon: 'none' });
  },
  closeGuide() { this.setData({ guideHint: '' }); },
  // T4 完成信号之二：点过历史课程 chips 即算会用（数据信号是录满 3 条，二选一）
  markGuideDone(key) { guide.markDone(key); },
  refreshCan() {
    this.setData({ canSend: db.canSend(this.data) });
  },
  pickStu(e) {
    this.setData({ sid: e.currentTarget.dataset.sid });
    this._applyProgress(e.currentTarget.dataset.sid);   // 换学生：按新学生的进度账重建课次
    this.refreshCan();
    this._saveDraft();
  },
  onScore(e) { this.setData({ score: e.detail.value }); this._saveDraft(); },
  pickTag(e) {
    const t = e.currentTarget.dataset.t;
    const hit = TAGS.find(x => x.t === t);
    // 点选等级时，分数自动落到该档代表分，保持等级与分数一致
    this.setData({ tag: t, score: hit ? hit.anchor : this.data.score });
    this._saveDraft();
  },
  onCourse(e) {
    const c = this.data.courses[e.detail.value];
    this.setData({ courseIdx: e.detail.value, course: c ? c.name : '' });
    this._loadLessons();
  },
  // 历史课程名快捷选择（班上没绑课程时的一键复用）
  pickHisCourse(e) {
    this.setData({ course: e.currentTarget.dataset.c || '' });
    guide.markDone('T4');   // 用过历史课程 chips：T4 完成（数据信号是录满 3 条，二选一）
    this._saveDraft();
  },
  // 归入课次（跟班模式）：默认本次，可改选更早的课或「新开」；个人模式走下面的行内数字框
  onSess(e) {
    const i = +e.detail.value;
    this.setData({ sessIdx: i, sessNum: i + 1 });
    this._saveDraft();
  },
  // 个人模式：课次直接在行内数字框编辑，默认「上次 +1」，无需二次弹窗
  onSessNum(e) {
    this.setData({ sessNum: e.detail.value, sessManual: true });
    this._saveDraft();
  },
  onSessBlur() {
    if (!this.data.freeMode) return;
    const n = Math.round(Number(this.data.sessNum));
    if (!(n >= 1 && n <= 999)) {
      wx.showToast({ title: '课次请填 1~999 的数字', icon: 'none' });
      this.setData({ sessNum: this.data.sessAuto, sessManual: false });
      this._saveDraft();
      return;
    }
    this.setData({ sessNum: n });
    this._saveDraft();
  },
  resetSessAuto() {
    this.setData({ sessNum: this.data.sessAuto, sessManual: false });
    this._saveDraft();
  },
  /* ===== 个人进度模式（学生级，标记落在课时账 freeMode 上）=====
   * 因材施教班：同一班里每个学生进度不同，课次不跟班级走——
   * 录入时默认 = 该生上一条记录 + 1，可自定义任意号；班级课次计数只属于跟班学生。
   * 开关状态存进该生在这班的课时账（db.enrollments.setMode），下一次录入自动生效。
   */
  _progOf(sid) {
    const s = Number(sid) || 0;
    return s ? db.records.progress(this.data.clsId, s)
             : { free: false, enId: 0, last: 0, clsSession: this.data.sessMax || 1, remain: null };
  },
  // 按当前学生重建课次下拉/默认值/「已上X·剩Y」提示；forceFree 供切换后立即生效
  _applyProgress(sid) {
    const pr = this._progOf(sid);
    const free = !!pr.free;
    const clsSess = Math.max(1, pr.clsSession || 1);
    let sessOpts, sessIdx, sessNum, sessAuto = 0, sessManual = false;
    if (free) {
      sessNum = pr.last + 1;
      sessAuto = sessNum;
      sessOpts = [];
      sessIdx = 0;
    } else {
      sessNum = clsSess;
      sessOpts = [];
      for (let i = 1; i <= clsSess; i++) sessOpts.push('第' + i + '次课' + (i === clsSess ? '（本次）' : ''));
      if (!this.data.rid) sessOpts.push('第' + (clsSess + 1) + '次课（新开）');
      sessIdx = Math.min(Math.max(1, sessNum), clsSess) - 1;
    }
    const hint = (this.data.sid && !this.data.editing)
      ? ('已上 ' + pr.last + ' 次' + (pr.remain !== null ? ' · 剩 ' + pr.remain + ' 次' : '')
        + (free ? ' · 个人进度' : ''))
      : '';
    this.setData({
      freeMode: free, progEnId: pr.enId || 0, progHint: hint,
      sessOpts, sessIdx, sessNum: sessNum || (sessIdx + 1), sessAuto, sessManual
    });
  },
  toggleFreeMode() {
    if (this.data.editing) { wx.showToast({ title: '编辑历史记录不改进度模式', icon: 'none' }); return; }
    if (!this.data.progEnId) { wx.showToast({ title: '该生还没有课时账，请先在学生详情页开账', icon: 'none' }); return; }
    const to = !this.data.freeMode;
    const self = this;
    wx.showModal({
      title: to ? '切换为个人进度？' : '恢复跟班同步？',
      content: to
        ? '该生此后按个人进度记课次（默认自动 +1，可自定义跳号），不再跟班级同步；随时可在这里切回。'
        : '该生课次回到班级当前课次，此后跟随班级推进。',
      success: res => {
        if (!res.confirm) return;
        const r = db.enrollments.setMode(self.data.progEnId, to);
        if (!r.ok) { wx.showToast({ title: r.msg, icon: 'none' }); return; }
        self._applyProgress(self.data.sid);
        self._saveDraft();
        wx.showToast({ title: to ? '已切换为个人进度' : '已恢复跟班同步', icon: 'none' });
      }
    });
  },
  // 上课日期/时刻（补录自定义）：日期选择器 end 已限今天，数据层再拦一道未来值
  onRecDate(e) { this.setData({ recDate: e.detail.value || '' }); this._saveDraft(); },
  onRecTime(e) { this.setData({ recTime: e.detail.value || '' }); this._saveDraft(); },
  onNote(e) { this.setData({ note: e.detail.value }); this.refreshCan(); this._saveDraft(); },

  /* ================= 成长报告（选填折叠区） ================= */
  // 把纯值数组灌进输入行（编辑带回 / 草稿恢复共用）；有任一非空值时自动展开
  _loadRep(diag, gain, focus, msg) {
    const rows = (Array.isArray(diag) ? diag : []).filter(v => String(v || '').trim())
      .map((v, i) => ({ k: 'r' + i, v: String(v) }));
    this._diagSeq = rows.length;
    const has = rows.length > 0 || String(gain || '').trim()
      || String(focus || '').trim() || String(msg || '').trim();
    this.setData({ diagRows: rows, gain: gain || '', focus: focus || '', msg: msg || '', repOpen: has });
  },
  toggleRep() { this.setData({ repOpen: !this.data.repOpen }); },
  // 诊断项当前的非空值（存草稿 / 落库共用）
  _diagValues() {
    return (this.data.diagRows || []).map(r => String(r.v || '').trim()).filter(Boolean);
  },
  // 报告区是否有任一内容（草稿存不存 / 未保存条亮不亮共用）
  _repDirty() {
    return !!((this.data.diagRows || []).some(r => String(r.v || '').trim())
      || String(this.data.gain || '').trim() || String(this.data.focus || '').trim()
      || String(this.data.msg || '').trim());
  },
  onDiagRow(e) {
    const i = +e.currentTarget.dataset.i;
    const rows = this.data.diagRows.slice();
    if (!rows[i]) return;
    rows[i] = { k: rows[i].k, v: e.detail.value };
    this.setData({ diagRows: rows });
    this._saveDraft();
  },
  addDiagRow() {
    const rows = this.data.diagRows.slice();
    if (rows.length >= 3) return;   // 与数据层校验（diag 最多 3 条）同口径
    this._diagSeq = (this._diagSeq || 0) + 1;
    rows.push({ k: 'r' + this._diagSeq, v: '' });
    this.setData({ diagRows: rows });
    this._saveDraft();
  },
  rmDiagRow(e) {
    const rows = this.data.diagRows.slice();
    rows.splice(+e.currentTarget.dataset.i, 1);
    this.setData({ diagRows: rows });
    this._saveDraft();
  },
  onGain(e) { this.setData({ gain: e.detail.value }); this._saveDraft(); },
  onFocus(e) { this.setData({ focus: e.detail.value }); this._saveDraft(); },
  onMsg(e) { this.setData({ msg: e.detail.value }); this._saveDraft(); },

  // 一键清空课堂评语（字数左侧的 ✕）：评语可能是 AI 生成长文，误触代价高，先确认一次
  clearNote() {
    if (!this.data.note) return;
    wx.showModal({
      title: '清空课堂评语',
      content: '评语内容将全部清空，不可恢复',
      confirmText: '清空',
      confirmColor: '#C0564A',
      success: res => {
        if (res.confirm) this.setData({ note: '', noteAi: false }, () => this._saveDraft());
      }
    });
  },
  goTpls() { wx.navigateTo({ url: '/pkg-low/tpls/tpls?mode=select' }); },

  // AI 评：先让老师把"这节课想让人看见什么"勾一下，再交给 aiEval 生成。
  // 以前是直接把照片丢给模型：它不知道这孩子学什么、上次写到哪、今天想让他被夸什么，
  // 只能吐「孩子们表现非常棒」这种谁都能用的话——家长看完等于没看。
  aiDraft() {
    if (this.data.aiBusy) return;
    if (!this.data.photos.length) { wx.showToast({ title: '先拍或选一张照片，AI 才有得看', icon: 'none' }); return; }
    if (String(this.data.note || '').trim()) {
      wx.showModal({
        title: '覆盖当前评价？', content: 'AI 将根据照片重新生成，替换已输入的内容',
        success: r => { if (r && r.confirm) this._openAi(); }
      });
      return;
    }
    this._openAi();
  },
  // 引导层：上次勾过的视角默认带上，省得每节课重选一遍
  _openAi() {
    const pref = aipref.views();
    const kid = this.data.sid ? (db.students.name(this.data.sid) || '') : '';
    this.setData({
      aiOpen: true,
      aiSay: '',
      aiChips: AI_VIEWS.map(v => ({ k: v.k, t: v.t, on: pref.indexOf(v.k) > -1 })),
      aiWho: [kid, this.data.course].filter(Boolean).join(' · ')
    });
  },
  aiPickView(e) {
    const k = e.currentTarget.dataset.k;
    this.setData({ aiChips: this.data.aiChips.map(c => (c.k === k ? { k: c.k, t: c.t, on: !c.on } : c)) });
  },
  onAiSay(e) { this.setData({ aiSay: e.detail.value }); },
  aiSayClear() { this.setData({ aiSay: '' }); },
  aiClose() { this.setData({ aiOpen: false }); },
  // 什么都不勾也允许生成：默认路径已经带上姓名 / 课程 / 学科维度 / 上次评语，
  // 引导是加分项，不是必经步骤——录入现场老师赶时间，多一道强制就是负担。
  aiGo() {
    const views = this.data.aiChips.filter(c => c.on).map(c => c.k);
    const say = String(this.data.aiSay || '').trim().slice(0, 120);
    aipref.save(views);
    this.setData({ aiOpen: false });
    // 返回 promise：调用方（含测试）能等它跑完，不用猜加载圈什么时候结束
    return this._aiRun(views, say);
  },
  // 该生上一次已发布的评语：让 AI 接着上次说，而不是每次都像第一次见这孩子
  _prevNote(sid, rid) {
    if (!sid) return '';
    try {
      const hit = db.records.ofStudent(sid)
        .filter(r => r.id !== rid && r.sent && String(r.note || '').trim())
        .sort((a, b) => (a.date === b.date ? b.id - a.id : (a.date < b.date ? 1 : -1)))[0];
      return hit ? String(hit.note).slice(0, 200) : '';
    } catch (e) { return ''; }
  },
  // 课程名 → 学科 gid：让云端挑对专业词表（美术说线条明暗，数学说算理步骤）
  _subjectGid(course) {
    try {
      const id = db.subjects.guessFor(course);
      const s = id ? db.subjects.get(id) : null;
      return s ? String(s.gid || '') : '';
    } catch (e) { return ''; }
  },
  // 图片通道：云存储图直接传 fileID；本地图压缩后转 base64（callFunction 有包体上限，必须先压）
  async _aiRun(views, say) {
    this.setData({ aiBusy: true });
    // 识图本来就要几秒，先说清楚要等，免得老师以为没反应就反复点
    wx.showLoading({ title: 'AI 识图中，约需几秒…', mask: true });
    try {
      const src = this.data.photos[0];
      // 老师脑子里的上下文全在这一包里：谁、什么课、什么学科、什么等第、第几次、
      // 想强调什么（views/say）、上次写到哪（prev）。少一项，AI 就退回说套话。
      const payload = {
        hint: this.data.course || '',
        kid: this.data.sid ? (db.students.name(this.data.sid) || '') : '',
        course: this.data.course || '',
        subjectGid: this._subjectGid(this.data.course),
        tag: this.data.tag || '',
        session: this.data.sessNum || ((this.data.sessIdx || 0) + 1),
        views: views || [],
        say: say || '',
        prev: this._prevNote(this.data.sid, this.data.rid)
      };
      if (String(src).indexOf('cloud://') === 0) {
        payload.fileID = src;
      } else {
        let p = src;
        try {
          p = await new Promise((res, rej) => wx.compressImage({ src, quality: 'low', success: r => res(r.tempFilePath), fail: rej }));
        } catch (e) { /* 压缩失败用原图 */ }
        payload.imageBase64 = await new Promise((res, rej) =>
          wx.getFileSystemManager().readFile({ filePath: p, encoding: 'base64', success: r => res(r.data), fail: rej }));
      }
      // 网络 / 云函数超时由 api 层自动补两次，这里只负责把重试进度显示出来
      const r = await api.aiEvalDraft(payload, {
        onRetry: n => wx.showLoading({ title: '第 ' + (n + 1) + ' 次尝试…', mask: true })
      });
      if (!r || !r.ok) {
        const err = new Error((r && r.msg) || '生成失败');
        err.code = r && r.code;   // 业务错误码（如 NO_KEY）比 msg 文本更可靠
        throw err;
      }
      const text = String(r.text || '').trim().slice(0, 500);
      if (!text) throw new Error('AI 没有返回内容，请重试');
      this.setData({ note: text, noteAi: true });
      this.refreshCan();
      // 审核要求：AI 生成内容须有显著标识，成功提示里也带上
      wx.showToast({ title: 'AI 已生成，可自由修改', icon: 'success' });
    } catch (e) {
      const m = String((e && e.message) || '');
      // 微信侧掐断云函数是 -504003 / time out，别只说「请重试」：多半是 aiEval 超时还停在 3 秒。
      // 云函数自己回的「GLM 请求超时」是 AI 服务慢，走普通 toast，不误报配置问题
      const timeout = /-504003|time\s*out|timeout|云函数超时/i.test(m);
      if (timeout) {
        wx.hideLoading && wx.hideLoading();
        wx.showModal({
          title: 'AI 生成超时',
          content: '已自动重试 2 次仍没拿到结果。云函数 aiEval 的超时多半还是 3 秒，而识图要 5~10 秒。请到云开发控制台 → 云函数 → aiEval → 配置，把超时改成 20 秒（只需设一次，之后一次就能出结果）。\n\n错误：' + m.slice(0, 120),
          showCancel: false, confirmText: '知道了'
        });
        return;
      }
      const tip = (e && e.code) === 'RATE_LIMIT' ? '今日 AI 次数已用完（80 次），请明天再试'
        : (e && e.code) === 'NO_KEY' ? 'AI 未配置：云函数缺 ZHIPU_API_KEY 环境变量'
        : m.indexOf('CLOUD_OFF') > -1 ? '云开发未开通：需开通环境并部署 aiEval 云函数'
        : m.indexOf('NO_KEY') > -1 ? 'AI 未配置：云函数缺 ZHIPU_API_KEY 环境变量'
        : m.indexOf('GLM 请求超时') > -1 ? 'AI 服务响应慢，请稍后再试'
        : (m || '生成失败，请重试');
      wx.showToast({ title: tip, icon: 'none' });
    } finally {
      wx.hideLoading && wx.hideLoading();
      this.setData({ aiBusy: false });
    }
  },

  // 拍摄 / 相册：均支持照片与小视频（同微信），单文件上限 50MB
  addMedia(e) {
    const src = e.currentTarget.dataset.src; // camera | album
    const left = MAX_PHOTOS - this.data.photos.length + MAX_VIDEOS - this.data.videos.length;
    if (left <= 0) { wx.showToast({ title: '最多 ' + MAX_PHOTOS + ' 张照片 + ' + MAX_VIDEOS + ' 个视频', icon: 'none' }); return; }
    wx.chooseMedia({
      count: src === 'camera' ? 1 : Math.min(9, left),
      mediaType: ['image', 'video'],
      sourceType: [src],
      sizeType: ['compressed'],
      maxDuration: 30,   // 视频收口 30 秒：课堂片段够用，云存储成本可控（quota 台账按量预警）
      camera: 'back',
      success: r => {
        const photos = this.data.photos.slice(), videos = this.data.videos.slice();
        let over = 0, lost = 0, longV = 0;
        (r.tempFiles || []).forEach(f => {
          if ((f.size || 0) > MAX_FILE) { over++; return; }
          // 必须转存到用户目录：tempFilePath 在小程序退出后会被系统清理，历史记录会全部裂图
          const isVideo = f.fileType === 'video' || /\.mp4$/i.test(f.tempFilePath || '');
          // 视频收口 30 秒（maxDuration 只拦拍摄；相册选的老视频在这里补检，超出不收）
          if (isVideo) {
            let dur = 0;
            try { dur = (wx.getVideoInfoSync(f.tempFilePath) || {}).duration || 0; } catch (e) { /* 取不到时长就放行，别误伤 */ }
            if (dur && dur > 30) { longV++; return; }
          }
          // 转存失败会返回空串：宁可这次少一张，也不要存一条注定裂图的引用
          const p = media.persist(f.tempFilePath, isVideo ? 'video' : 'photo');
          if (!p) { lost++; return; }
          if (isVideo) videos.push(p); else photos.push(p);
        });
        const tips = [];
        if (over) tips.push('跳过 ' + over + ' 个超大文件');
        if (longV) tips.push('视频超 30 秒请剪辑后再发');
        if (lost) tips.push(lost + ' 个没能保存（存储空间可能已满）');
        if (tips.length) wx.showToast({ title: tips.join('，'), icon: 'none' });
        this.setData({ photos: photos.slice(0, MAX_PHOTOS), videos: videos.slice(0, MAX_VIDEOS) });
        this.refreshCan();
        this._saveDraft();
      },
      fail: err => media.handleChooseFail(err, this)
    });
  },
  // 注意：这里只从表单里移除引用，不删物理文件。
  // 编辑旧记录时删掉的照片可能仍被这条记录的原始版本引用，而用户中途放弃保存时
  // 删文件就会把库里还在用的图片删掉。垃圾文件的清理留到上云后统一做（媒体走云存储）。
  rmVideo(e) {
    const i = e.currentTarget.dataset.i;
    const videos = this.data.videos.slice();
    videos.splice(i, 1);
    this.setData({ videos });
    this.refreshCan();
    this._saveDraft();
  },
  rmPhoto(e) {
    const i = e.currentTarget.dataset.i;
    const photos = this.data.photos.slice();
    photos.splice(i, 1);
    this.setData({ photos });
    this.refreshCan();
    this._saveDraft();
  },
  previewPhoto(e) { wx.previewImage({ urls: this.data.photos, current: this.data.photos[e.currentTarget.dataset.i] }); },
  // 手动旋转：老师拍歪/横躺的照片点一下顺时针转 90°。
  // orient.rotate 任何失败都返回原路径；这里再兜一层「转存失败不动原图」，
  // 保证旋转永远不会弄丢照片——最坏就是没转成。
  rotatePhoto(e) {
    const i = e.currentTarget.dataset.i;
    const old = this.data.photos[i];
    if (!old || this.data.rotating > -1) return;
    this.setData({ rotating: i });
    wx.showLoading({ title: '旋转中', mask: true });
    orient.rotate(old, 90).then(np => {
      wx.hideLoading();
      if (!np || np === old) {
        this.setData({ rotating: -1 });
        wx.showToast({ title: '这台手机转不动这张，可删掉重拍', icon: 'none' });
        return;
      }
      // canvas 出图落在临时目录，退出即被清理：必须重新转存用户目录才能进草稿
      const p = media.persist(np, 'photo');
      if (!p) {
        this.setData({ rotating: -1 });
        wx.showToast({ title: '没能保存旋转结果，原图未动', icon: 'none' });
        return;
      }
      const photos = this.data.photos.slice();
      photos[i] = p;
      this.setData({ photos, rotating: -1 }, () => {
        this.refreshCan();
        this._saveDraft();
      });
    }).catch(() => {
      wx.hideLoading();
      this.setData({ rotating: -1 });
    });
  },
  // 留言条麦克风：优先语音转文字（同声传译插件），识别结果写入留言可手动修改；
  // 插件不可用时降级为录音（MediaRecorder 等价物），语音作为附件随记录发送
  toggleRec() {
    // 录音前一次性轻提示（冯老师访谈：录音噪音大影响体验；不做降噪，只提醒环境）
    if (firstrun.hintOnce('rec-quiet')) {
      wx.showToast({ title: '建议在安静环境下录制，效果更好', icon: 'none' });
    }
    if (this.data.recognizing) { if (this.recog) this.recog.stop(); return; }
    if (stt.available()) {
      // 开录前已有的文字是「底稿」。识别过程中每次回调都拿全文重新拼一次（替换），
      // 绝不能把中间结果一行行追加到 note 后面 —— 插件的 onRecognize 给的是累计全文，
      // 追加会把同一句话越叠越长（11-07 真机截图的 8 行重复评语）。
      const base = String(this.data.note || '').replace(/\s+$/, '');
      const join = t => (base ? base + '\n' : '') + String(t || '').trim();
      let last = '';
      this.recog = stt.createRecognizer({
        onPartial: t => { if (this._leaving) return; last = t || ''; const v = join(t); if (v !== this.data.note) this.setData({ note: v }); },
        onDone: t => {
          if (this._leaving) return;
          this.recog = null;
          this.setData({ recognizing: false });
          const final = t || last;
          const v = join(final);
          if (v !== this.data.note) this.setData({ note: v });
          this.refreshCan();
          wx.showToast({ title: final ? '已转成文字，可修改' : '没听清，再试一次？', icon: 'none' });
        },
        onError: () => {
          if (this._leaving) return;
          this.recog = null;
          this.setData({ recognizing: false, note: base });
          wx.showToast({ title: '识别失败，请重试或手输', icon: 'none' });
        }
      });
      this.setData({ recognizing: true });
      this.recog.start();
      return;
    }
    if (this.data.recording) { this.rec.stop(); return; }
    this.rec = wx.getRecorderManager();
    this.rec.onStop(res => {
      this.setData({ recording: false });
      if (!res.tempFilePath) return;
      // 先转存为持久文件，再尝试上传云存储；未接云端时用的是本地持久路径
      const local = media.persist(res.tempFilePath, 'audio');
      api.uploadFile(res.tempFilePath, 'audio').then(url => {
        const src = url || local || null;
        this.setData({ audio: src });
        this.refreshCan();
        // 本地与云端都没存下来：如实说，不要让用户以为录上了
        wx.showToast({ title: src ? '语音已录入' : '语音没能保存，请重试', icon: src ? 'success' : 'none' });
      });
    });
    this.rec.onError(() => { this.setData({ recording: false }); wx.showToast({ title: '录音失败', icon: 'none' }); });
    this.rec.start({ format: 'mp3', duration: 60000 });
    this.setData({ recording: true });
  },
  // 播放语音：复用同一个 innerAudioContext。
  // 以前每点一次就 new 一个，连点十次就有十个实例在后台挂着、且从不 destroy()。
  playAudio() {
    if (!this.data.audio) return;
    if (!this._audioCtx) this._audioCtx = wx.createInnerAudioContext();
    this._audioCtx.stop();          // 上一次还没播完就重播，不要叠着放
    this._audioCtx.src = this.data.audio;
    this._audioCtx.play();
  },
  onUnload() {
    this._leaving = true;
    if (this._audioCtx) { this._audioCtx.destroy(); this._audioCtx = null; }
    if (this.rec && this.data.recording) this.rec.stop();
    if (this.recog) { this.recog.stop(); this.recog = null; }
    voice.stop(this); // 语音输入的录音也别带到页面外
    this._saveDraft();
  },
  // 语音输入：点搜索框后的麦克风说话，再点一次结束
  onMic(e) { voice.dictate(this, e.currentTarget.dataset.k); },
  // 语音写完也要落草稿（报告区输入不经过 bindinput，靠这个钩子补存）
  onVoiceDone() { this._saveDraft(); },
  onHide() {
    if (this.recog) { this.recog.stop(); this.recog = null; this.setData({ recognizing: false }); }
    voice.stop(this);
    this._saveDraft();   // 录到一半被打断也不丢内容（B0-3）
  },
  rmAudio() { this.setData({ audio: null }); this.refreshCan(); this._saveDraft(); },
  // 单条录入草稿（C0-1 分槽）：每班 × 每生一条，录谁就存谁的槽；
  // 编辑态不存（以库里记录为准）；保存成功后由 _doSave 清掉当前槽。
  // 切换学生时，旧槽里的内容已随页面带到新学生头上，旧槽随之清掉，不留僵尸草稿。
  _saveDraft() {
    if (this.data.editing || this._saving || !this.data.clsId) return;
    const c = this.data;
    const hasContent = !!(String(c.note || '').trim() || (c.photos || []).length
      || (c.videos || []).length || c.audio || c.tag || String(c.course || '').trim()
      || this._repDirty());
    const slot = c.sid || 0;
    if (!hasContent) {
      draft.clear(c.clsId, 'rec', slot);
      this._draftSlot = null;
      this._syncGuard();
      return;
    }
    draft.set(c.clsId, {
      sid: slot, score: c.score, tag: c.tag, note: c.note,
      photos: (c.photos || []).slice(), videos: (c.videos || []).slice(),
      audio: c.audio || null, course: c.course || '',
      // 成长报告槽位：随草稿分槽进出（空数组/空串表示没填，恢复时不展开）
      diag: this._diagValues(), gain: c.gain || '', focus: c.focus || '', msg: c.msg || '',
      // 上课时间随草稿走：恢复补录时不用重选日期时刻
      date: c.recDate || '', time: c.recTime || '',
      sess: c.sessNum || (c.sessIdx + 1)
    }, 'rec', slot);
    if (this._draftSlot !== null && this._draftSlot !== undefined && this._draftSlot !== slot) {
      draft.clear(c.clsId, 'rec', this._draftSlot);   // 换了学生：旧槽内容已跟人走，不留双份
    }
    this._draftSlot = slot;
    this._syncGuard();
  },
  // 未保存状态：拦截返回（C0-2）+ 顶部状态条（C0-3）。内容存在即视为未保存，
  // 弹窗只负责"让用户知道"，真正的兜底是分槽草稿本身。
  _syncGuard() {
    const c = this.data;
    const dirty = !c.editing && !!(String(c.note || '').trim() || (c.photos || []).length
      || (c.videos || []).length || c.audio || c.tag || String(c.course || '').trim()
      || this._repDirty());
    if (this.data.unsaved !== dirty) this.setData({ unsaved: dirty });
    if (typeof wx.enableAlertBeforeUnload !== 'function') return;   // mock/低版本环境静默跳过
    if (dirty && !this._guardOn) {
      this._guardOn = true;
      wx.enableAlertBeforeUnload({ message: '还有没保存的内容。离开后会自动存为草稿，下次录入该生时可恢复。' });
    } else if (!dirty && this._guardOn) {
      this._guardOn = false;
      wx.disableAlertBeforeUnload();
    }
  },
  preview() {
    // 预览页要一并展示照片/视频/语音，跳转前把当前媒体同步进 pick
    const pick = getApp().globalData.pick || (getApp().globalData.pick = {});
    pick.photos = this.data.photos.slice();
    pick.videos = this.data.videos.slice();
    pick.audio = this.data.audio || null;
    // 文案要用的业务字段同样取「页面当前值」：不补的话 pick 还是入口时的旧值——
    // 分数恒为入口默认 85，从记录列表入口进来甚至没有 score → 文案拼出「undefined 分」
    pick.cls = this.data.clsId;
    pick.sid = this.data.sid;
    pick.course = this.data.course;
    pick.score = this.data.score;
    pick.tag = this.data.tag;
    pick.note = this.data.note;
    wx.navigateTo({ url: '/pkg-low/tpls/tpls?mode=preview' });
  },
  save(e) {
    // 【防重】保存是同步的，但成功后有 800ms 的停留再返回上一页。
    // 这段时间里再点一次 = 再存一条记录 + 结转班再扣一次课时，账就错了。
    // setData 是异步的，所以用一个同步标志而不是只靠按钮 disabled。
    if (this._saving) return;
    if (this.data.freeMode) {
      const sn = Math.round(Number(this.data.sessNum));
      if (!(sn >= 1 && sn <= 999)) { wx.showToast({ title: '课次请填 1~999 的数字', icon: 'none' }); return; }
      this.setData({ sessNum: sn });
    }
    const send = e.currentTarget.dataset.send === '1';
    // 只回传业务字段：data 里的班级叫 clsId，而记录模型用 cid，这里显式映射一次
    const payload = {
      cls: this.data.clsId, sid: this.data.sid, rid: this.data.rid,
      course: this.data.course, score: this.data.score, tag: this.data.tag,
      note: this.data.note, photos: this.data.photos, videos: this.data.videos, audio: this.data.audio,
      aiGen: this.data.noteAi === true,
      // 成长报告槽位：每次保存都传（含空值），编辑时才能清空；空值由数据层白名单缺省
      diag: this._diagValues(),
      gain: String(this.data.gain || '').trim(),
      focus: String(this.data.focus || '').trim(),
      msg: String(this.data.msg || '').trim(),
      // 归入课次：默认本次；补录时是老师改选的那一课；选「新开」项 = 当前课次+1（数据层同步推进班级课次）；
      // 个人进度模式 sessNum 是自定义号（数据层放行跳格、不推进班级计数）
      session: this.data.sessNum || (this.data.sessIdx + 1),
      // 上课时间（可自定义）：日期恒传（数据层拦未来值），时刻恒传（含空串，编辑时才能清掉）
      date: this.data.recDate || undefined,
      time: this.data.recTime || '',
      // 关联课次（课程维度）：只在新建时传，编辑保持原关联
      lessonId: this.data.editing ? undefined : (this.data.lessonIds[this.data.lessonIdx] || 0)
    };
    this._saving = true;
    this.setData({ saving: true });
    // 评语与报告文字均属 UGC：云在线时先过内容安全再落库（87014 拦下让老师改）；
    // 离线（本地开发/测试环境没有 wx.cloud）保持同步直存，不引入无谓的异步。
    const ugcTexts = [this.data.note].concat(this._diagValues(),
      [this.data.gain, this.data.focus, this.data.msg]).filter(t => String(t || '').trim());
    if (api.enabled() && ugcTexts.length) {
      sec.checkMany(ugcTexts).then(secOut => {
        if (secOut.risky.size) {
          this._saving = false;
          this.setData({ saving: false });
          wx.showModal({
            title: '评语未通过安全检查', content: '这段评语可能含有不合适的内容，请修改后再发布。', showCancel: false
          });
          return;
        }
        this._doSave(payload, send);
      });
      return;
    }
    this._doSave(payload, send);
  },
  _doSave(payload, send) {
    const res = db.records.save(payload, send);
    if (!res.ok) {
      this._saving = false;
      this.setData({ saving: false });
      wx.showToast({ title: res.msg, icon: 'none' });
      return;
    }
    api.pushRecord(res.record); // 线上模式自动上推，本地模式静默跳过
    // 照片云备份：后台直传云存储，传完把记录里的本地路径换成 fileID；
    // 慢/失败都不阻塞保存主流程（失败保留本地路径，首页空闲时会补传）
    if (api.enabled() && (res.record.photos || []).length) photocloud.flushRecord(res.rid);
    // 直接发布给家长时，顺手把订阅通知交出去（未配模板/云未通时 familyNotify 静默跳过）
    if (res.record.sent) api.familyNotify({ items: sec.itemsFromRecords([res.record], db.students.name, db.classes.name) });
    // warn：记录已存下，但关联的课时账没记上（空间不足），得让老师知道
    // 已发布过的记录再保存 = 修改，文案不骗人说「已发布」；发布成功顺带说清去向（B0-2）
    draft.clear(this.data.clsId, 'rec', this.data.sid || 0);
    this._draftSlot = null;
    this._guardOn = false;
    if (typeof wx.disableAlertBeforeUnload === 'function') wx.disableAlertBeforeUnload();
    if (this.data.unsaved) this.setData({ unsaved: false });
    wx.showToast({
      title: res.warn || (send ? (this.data.wasSent ? '已保存修改' : '已发布') : '已存草稿'),
      icon: res.warn ? 'none' : 'success'
    });
    // 免发卡直达：首次发布成功 → 生成认领卡并弹分享层，发布+发卡一个动作完成。
    // 保存修改/存草稿不弹；卡生成失败也有降级提示，不会卡在这页。
    if (send && !this.data.wasSent) { this._afterPublish(res); return; }
    setTimeout(() => wx.navigateBack(), 800);
  },
  /* ================= 免发卡直达：发布即出卡 =================
   * 首次发布成功后：云端造一张绑在这个孩子身上的家人可复用卡（复用 cardCreate），
   * 弹出分享层让老师转发。家长点开直达卡：
   *   已绑定 → 直接进这条成果（join 页按 cardInfo.mine 放行）；
   *   未绑定 → 现有认领流程，确认完自动跳进这条成果；家人转发各自确认（最多 5 位）。
   * 链接只有 token + rid，不带码/学号/成绩。
   */
  _afterPublish(res) {
    const rid = res.rid, sid = this.data.sid;
    if (!api.enabled() || !sid) { this._shareFallback(); return; }
    const orgId = (db.auth.member() || {}).orgId;
    wx.showLoading({ title: '生成分享卡', mask: true });
    sync.syncNow({ force: true }).catch(() => {}).then(() => api.cardCreate(sid, orgId)).then(out => {
      wx.hideLoading();
      if (!out || !out.ok) { this._shareFallback(); return; }
      guide.markCardSent();   // 卡也发出去了，首页引导不再催「让家长加入」
      const d = new Date(out.expiresAt);
      this.setData({
        shareCard: {
          token: out.token, rid, stuName: out.stuName || db.students.name(sid) || '孩子',
          orgName: out.orgName || db.family.orgNameOf(orgId) || '',
          clsName: out.clsName || db.classes.name(this.data.clsId) || '',
          exp: (d.getMonth() + 1) + ' 月 ' + d.getDate() + ' 日'
        }
      });
    }).catch(() => { wx.hideLoading(); this._shareFallback(); });
  },
  // 卡片生成失败的降级：已绑定家长仍可用普通直达分享；未绑定让老师去成员页发邀请卡
  _shareFallback() {
    wx.showModal({
      title: '已发布',
      content: '分享卡生成失败（网络原因）。已绑定的家长打开小程序即可看到这条成果；还没绑定的家长请到「成员管理」发邀请卡。',
      showCancel: false,
      confirmText: '知道了',
      success: () => wx.navigateBack()
    });
  },
  closeShare() {
    this.setData({ shareCard: null });
    wx.navigateBack();
  },
  // 分享层转发时同步返回；路径只有 token + rid，不带机构码/学号/成绩
  onShareAppMessage() {
    const c = this.data.shareCard;
    if (c && c.token) {
      return {
        title: (c.orgName ? c.orgName + ' · ' : '') + c.stuName + ' 课堂成果',
        path: '/pages/join/join?card=' + c.token + '&rid=' + c.rid
      };
    }
    return { title: '橙果 · 让每一次进步都被看见', path: '/pages/index/index' };
  },
  /* ================= 模板：页内全屏面板（多选/增删改） ================= */
  toggleTpl() {
    if (this.data.tplOpen) { this.setData({ tplOpen: false }); return; }
    const pick = getApp().globalData.pick || {};
    this._sel = (pick.tplSel || []).slice();
    this._reloadTpls();
    this.setData({ tplOpen: true, tplList: this._render(), sel: this._sel, selCount: this._sel.length });
  },
  // 从模板实体重新取一份本地副本（每次增删改后都要重取，保证下标与库一致）
  _reloadTpls() {
    this._tpl = db.templates.list().map(t => ({ id: t.id, n: t.name, opts: t.options.slice() }));
  },
  _render() {
    // WXML 不支持方法调用，选中态在此预计算
    return this._tpl.map((d, di) => ({
      n: d.n,
      opts: d.opts.map((t, oi) => ({ t, on: this._sel.indexOf(di + ':' + oi) >= 0 }))
    }));
  },
  _sync(extra) {
    const pick = getApp().globalData.pick || (getApp().globalData.pick = {});
    pick.tplSel = this._sel.slice();
    this.setData(Object.assign({ tplList: this._render(), sel: this._sel.slice(), selCount: this._sel.length }, extra || {}));
  },
  tplClose() { this.setData({ tplOpen: false }); },
  tplToggle(e) {
    const k = e.currentTarget.dataset.k, i = this._sel.indexOf(k);
    i >= 0 ? this._sel.splice(i, 1) : this._sel.push(k);
    this._sync();
  },
  tplAdd(e) {
    const di = +e.currentTarget.dataset.di;
    const g = this._tpl[di];
    if (!g) return;
    wx.showModal({
      title: '新增选项 · ' + g.n, editable: true, placeholderText: '输入选项内容',
      success: r => {
        if (!r.confirm || !r.content || !r.content.trim()) return;
        const res = db.templates.addOption(g.id, r.content.trim());
        if (!res.ok) { wx.showToast({ title: res.msg, icon: 'none' }); return; }
        this._reloadTpls(); this._sync();
      }
    });
  },
  tplEdit(e) {
    const di = +e.currentTarget.dataset.di, oi = +e.currentTarget.dataset.oi;
    const g = this._tpl[di];
    if (!g) return;
    wx.showModal({
      title: '编辑选项', editable: true, content: g.opts[oi],
      success: r => {
        if (!r.confirm || !r.content || !r.content.trim()) return;
        const res = db.templates.updateOption(g.id, oi, r.content.trim());
        if (!res.ok) { wx.showToast({ title: res.msg, icon: 'none' }); return; }
        this._reloadTpls(); this._sync();
      }
    });
  },
  tplDel(e) {
    const di = +e.currentTarget.dataset.di, oi = +e.currentTarget.dataset.oi;
    const g = this._tpl[di];
    if (!g) return;
    wx.showModal({ title: '删除这个选项？', success: r => {
      if (!r.confirm) return;
      const res = db.templates.removeOption(g.id, oi);
      if (!res.ok) { wx.showToast({ title: res.msg, icon: 'none' }); return; }
      // 选中项随删除位移：同维度中排在被删项之后的整体前移一位，否则会错位选中其它评语
      this._sel = this._sel.filter(k => k !== di + ':' + oi).map(k => {
        const p = k.split(':'), d = +p[0], o = +p[1];
        return (d === di && o > oi) ? (d + ':' + (o - 1)) : k;
      });
      this._reloadTpls(); this._sync();
    } });
  },
  tplClear() { this._sel = []; this._sync(); },
  tplApply() {
    const sel = this._sel, byDim = {};
    sel.forEach(k => {
      const [di, oi] = k.split(':').map(Number);
      const opt = this._tpl[di] && this._tpl[di].opts[oi];
      if (opt) (byDim[di] = byDim[di] || []).push(opt);
    });
    const lines = Object.keys(byDim).sort((a, b) => a - b)
      .map(di => this._tpl[di].n + '：' + byDim[di].join('；'));
    const add = lines.join('\n');
    if (!add) { wx.showToast({ title: '请先勾选选项', icon: 'none' }); return; }
    this.setData({ note: (this.data.note ? this.data.note.replace(/\s+$/, '') + '\n' : '') + add, tplOpen: false });
    this.refreshCan();
    wx.showToast({ title: '已插入 ' + lines.length + ' 个维度', icon: 'none' });
  }
});
