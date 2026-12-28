const db = require('../../utils/db');
const api = require('../../utils/api');
const icons = require('../../utils/icons');
const theme = require('../../utils/theme');
const guide = require('../../utils/guide');
const voice = require('../../utils/voice');
const photocloud = require('../../utils/photocloud');
const sync = require('../../utils/sync');   // 免发卡直达：重发直达卡前先同步一轮

// 家长端媒体过滤：云端 fileID / 真 https 才可显示；老师设备同步过来的本地临时路径
// 在家长手机上必然加载失败（binderror 占位兑底），渲染前直接滤掉不进列表
const liveOf = (arr, pv) => (pv ? (arr || []).filter(photocloud.liveMedia) : (arr || []));

// 评价分档配色：优秀/最佳绿、良好橙、加油/待提高蓝灰
const TAG_GOOD = ['优秀', '最佳'];
const tagCls = t => !t ? '' : TAG_GOOD.indexOf(t) > -1 ? 'good' : t === '良好' ? 'mid' : 'low';

Page({
  data: {
    s: null, tab: 0, latest: null, history: [], rec: null, photoUrls: [], videoUrls: [], photoCls: '',
    shareCard: null, notMine: false,   // 免发卡直达：老师重发直达卡弹层 / 查无记录兜底
    // 照片/视频加载失败标记（binderror）：{ 下标: true }——本地临时路径跨会话失效后源文件已不存在，
    // 渲染成空白像坏了；标记后换成占位提示，老师可点去修改记录重传
    brokenP: {}, brokenV: {}, parentView: false,
    // 照片轮播高度（rpx）：按真实宽高比自适应，加载失败回落 660
    pswH: 660,
    // 照片轮播：swAuto=自动播放开关（手指按住暂停，松手延迟恢复）；_swTimer 挂 this 上不进 data
    swAuto: true,
    filters: [], filt: '全部', total: 0, shown: 0, expandId: 0,
    // 新增：个人卡统计 / 资料入口 / 班级筛选 / 评价汇总
    stats: null, profileFilled: true, clsFilters: [], clsF: 'all', tagCounts: [],
    hoursRemain: 0, hasCarry: false,
    // 课时账（D1/D2）：各班账行 + 流水；canMgr 负责人/管理员可操作，家长只读
    acctOn: false, canMgr: false, accounts: [], noAcct: false, ledgerView: [],
    acctSheet: { on: false, opts: [], clsIdx: 0, total: '', used: '', err: '' },
    adjSheet: { on: false, enId: 0, clsName: '', clsId: 0, delta: '', note: '', err: '' },
    // 调整课时弹层：键盘高度（px）收窄遮罩，弹层不被压缩；聚焦时滚到对应输入框
    adjKbH: 0, adjScrollInto: '',
    adjPresets: [
      { v: '20', t: '+20' }, { v: '10', t: '+10' }, { v: '5', t: '+5' },
      { v: '2', t: '+2' }, { v: '1', t: '+1' }, { v: '-1', t: '-1' }
    ],
    trSheet: { on: false, enId: 0, clsId: 0, fromName: '', opts: [], idx: 0, exitOld: true, err: '' },
    // 学期制进度：已上 X / 共 Y 次（Y 取报名填的总课次；没填就不显示，宁缺不瞎报）
    termUsed: 0, termTotal: 0, hasTerm: false,
    playing: '', teacher: '', icoPlay: icons.play(icons.brand()), icoPause: icons.pause(icons.brand()),
    icoChev: icons.chevron, icoPlus: icons.plus('#FFFFFF'), icoCam: icons.camera, icoUser: icons.user,
    // 家长留言 / 已读回执：fbOn = 云通 + 真的是家长，入口才出现（失败就整块不显示，绝不吓家长）
    fbOn: false, fbCard: [], fbMine: [],
    fbSheet: false, fbRid: 0, fbCourse: '', fbDate: '',
    fbText: '', fbBusy: false, fbErr: '', fbNotes: []
  },
  onLoad(q) {
    // pid：平台身份（跨机构）。家长端首页传 pid=1&id=p_xxx，一个孩子在两家机构的记录并在一页
    this.pid = (q && q.pid) ? String(q.id || q.sid || '') : '';
    this.sid = +q.id || +q.sid || 0; // 兼容 id / sid 两种参数名
    this.rid = +q.rid || 0;
  },
  onShow() {
    theme.apply(this);
    // icoPlus 是品牌色按钮上的白色加号，std() 的整包刷新给的是品牌色版，这里单独纠正
    this.setData({ icoPlus: icons.plus('#FFFFFF') });
    this.render();
    // 家长留言 / 已读回执：先问云端「我是谁、我写过什么」，成功才显示入口
    this._initFb();
  },
  // 统一渲染：拉记录 → 按班级/课程双维过滤 → 首条做详情，其余进历史列表
  render() {
    // 兼容只带 rid 的入口（如首页最近成果）：先从记录反查学生
    if (!this.pid && !this.sid && this.rid) {
      const r0 = db.records.get(this.rid);
      if (r0) this.sid = r0.sid;
    }
    let s = null, recs = [];
    if (this.pid) {
      /* 跨机构档案：一个孩子在 A、B 两家各有一条学生档案，pid 把它们认成同一个人。
       * 学生实体只是"显示用的那一条"（姓名、头像），记录从 family 取 —— 两家已发布的都在里面。 */
      const k = db.family.kid(this.pid);
      if (k && k.orgs.length) {
        const base = k.orgs[0];
        s = { id: base.sid, pid: k.pid, name: k.name, photo: k.photo, clsIds: base.clsIds || [], orgId: base.orgId };
        recs = db.family.records(this.pid);
        this.sid = base.sid;
        this.orgs = k.orgs;
      }
    } else {
      s = db.students.get(this.sid);
      if (s) recs = db.records.ofStudent(this.sid);
    }
    // 学生不在可见范围（老师跨班、家长非自家孩子）时明确提示，不留白屏
    if (!s) {
      wx.showToast({ title: this.sid ? '该学生不在你的查看范围' : '没有找到这个学生', icon: 'none' });
      setTimeout(() => wx.navigateBack(), 900);
      return;
    }
    // 语音条上的老师名：优先用这条记录的录入老师，老数据回退到机构默认老师
    // 署名兜底：新装没填名字时不留空白，署「老师」
    const tname = r => (r && db.users.name(r.tid)) || db.settings().teacher || '老师';
    // 评价行拆分：维度名（浅色）+ 正文（深色），如「上课态度：听讲认真」
    const parseLine = t => {
      const i = t.indexOf('：') > -1 ? t.indexOf('：') : t.indexOf(':');
      return i > -1
        ? { label: t.slice(0, i), text: t.slice(i + 1).replace(/^\s+/, '') }
        : { label: '', text: t };
    };
    const withLines = r => r ? Object.assign({}, r, { noteLines: (r.note || '').split('\n').filter(Boolean).map(parseLine) }) : r;
    // 照片网格自适应：1 张铺满整行，2 张对半，3 张及以上三列
    const pgCls = n => n >= 3 ? 'pg3' : n === 2 ? 'pg2' : n === 1 ? 'pg1' : '';
    // 记录的可读视图：班级名 + 评价分档配色 + 照片数 + 评价首行摘要（历史行用）
    // null 入参直接返回 null：零记录学生的 list[0]、rid 找不到记录时都会传 null 进来，
    // 不设防会在 onLoad 阶段抛异常 → 白屏 + 错误陷阱弹「内容已复制」
    const deco = r => {
      if (!r) return null;
      const x = withLines(r);
      const first = (x.noteLines && x.noteLines[0]) || null;
      let snip = first ? (first.text || first.label) : '';
      if (snip.length > 16) snip = snip.slice(0, 16) + '…';
      // 班级结课前的记录随时可改：能不能改由权限层判定（负责人/管理员全可改，老师限本人）
      return x && Object.assign(x, {
        // clsName：跨机构时 family 已经把机构名/班级名带好了（两家都有 id=11 的班，
        // 只按 id 查会张冠李戴）；单机构仍然走原来的查表
        clsName: r.clsName || db.classes.name(r.cid),
        orgName: r.orgName || '',
        tcls: tagCls(r.tag), pcnt: (r.photos || []).length, snip, sess: r.session || 0,
        // 补录自定义的时刻：随记录走（老记录空串不显示）
        time: r.time || '',
        canEdit: db.auth.can('record.update', { record: r }),
        canDel: db.auth.can('record.delete', { record: r })
      });
    };

    // 指定某条记录（从记录列表点入）
    if (this.rid) {
      const rec = deco(recs.find(r => r.id === this.rid) || null);
      const pv = db.auth.isParent();
      if (rec && pv) rec.audio = photocloud.liveMedia(rec.audio) ? rec.audio : null;
      this.setData({
        s: this.stuView(s), rec, latest: null, history: [],
        photoUrls: liveOf((rec || {}).photos, pv), videoUrls: liveOf((rec || {}).videos, pv),
        photoCls: pgCls(((rec || {}).photos || []).length),
        brokenP: {}, brokenV: {}, parentView: db.auth.isParent(),
        fixRid: rec ? rec.id : 0,
        // 直达卡误传/卡片被转给别人：查无此记录时明确说清，不用「暂无课程记录」误导
        notMine: !rec,
        filters: [], filt: '全部', total: 0, shown: 0, teacher: tname(rec)
      });
      this._sizePhotos((rec || {}).photos || []);
      // 家长从记录列表/首页点进来的「单条成果」：打开即算看过
      this._markSeen();
      this._syncFbCard();
      return;
    }

    // ---- 个人卡统计（口径对全量记录，不随筛选变，避免数字跳来跳去） ----
    const daySet = {};
    recs.forEach(r => { daySet[r.date] = 1; });
    const stats = {
      lessons: recs.length,
      great: recs.filter(r => TAG_GOOD.indexOf(r.tag) > -1).length,
      days: Object.keys(daySet).length
    };
    // ---- 剩余课时：结转制班级的 active 报名求和（课时包家庭最关心的数字） ----
    // V14：只有真的开过账（total>0）才显示「剩余 N」——未开账的自动补账（total=0）
    // 会把「剩余 0 课时」推给家长，比不显示可怕得多。
    let hoursRemain = 0, hasCarry = false;
    db.enrollments.ofStudent(s.id).forEach(en => {
      if (en.status !== 'active') return;
      if (db.classes.mode(en.clsId) !== 'carry') return;
      if ((en.totalHours || 0) > 0) hasCarry = true;
      hoursRemain += Math.max(0, (en.totalHours || 0) - (en.usedHours || 0));
    });
    // ---- 课时账区块（D1/D2，跨机构 pid 视角不展示——那边的账属于各机构） ----
    const canMgr = !this.pid && db.auth.can('term.manage');
    const accounts = [];
    if (!this.pid) {
      db.enrollments.ofStudent(s.id).forEach(en => {
        if (en.status !== 'active') return;
        const total = en.totalHours || 0, used = en.usedHours || 0;
        const remain = total - used;
        accounts.push({
          enId: en.id, clsId: en.clsId, clsName: db.classes.name(en.clsId),
          total, used, remain,
          over: remain < 0, low: remain >= 0 && remain <= 2
        });
      });
    }
    // V3：有在上课的班但没有任何 total>0 的账 → 负责人端黄条提醒开账
    const noAcct = canMgr && accounts.length > 0 && !accounts.some(a => a.total > 0);
    // 流水：账怎么算出来的。展示层直接用 balance 快照，绝不重算（口径变了历史凭证不能变）
    const LEDGER_LABEL = {
      enroll: '开课时账', consume: '上课消课', adjust: '调整课时', carry_in: '结转带入',
      transfer: '转班带入', remove: '删记录退回', restore: '还原记录补扣'
    };
    const fmtDay = ts => {
      const d = new Date(Number(ts) || 0);
      return Number(ts) ? ((d.getMonth() + 1) + '月' + d.getDate() + '日') : '';
    };
    const ledgerView = this.pid ? [] : db.ledger.ofStudent(s.id).slice(0, 8).map(ev => ({
      id: ev.id, date: fmtDay(ev.createdAt), tLabel: LEDGER_LABEL[ev.type] || ev.type,
      delta: ev.delta, deltaText: (ev.delta > 0 ? '+' : '') + ev.delta, balance: ev.balance, note: ev.note
    }));
    const acctOn = !this.pid && (accounts.length > 0 || noAcct);
    // ---- 学期制进度：已上 X / 共 Y 次 ----
    // 学期班不消课（consumeHours 只走 carry），「已上」以该班记录条数为准，
    // 与统计行「X 节课」同口径；「共 Y 次」取报名里填的总课次，没填的班不参与，
    // 避免 Y 缺数时把「还剩多少课」报成空话（冯老师访谈的高价值需求点）。
    let termUsed = 0, termTotal = 0, hasTerm = false;
    db.enrollments.ofStudent(s.id).forEach(en => {
      if (en.status !== 'active') return;
      if (db.classes.mode(en.clsId) !== 'term') return;
      termUsed += recs.filter(r => Number(r.cid) === Number(en.clsId)).length;
      if ((en.totalHours || 0) > 0) { hasTerm = true; termTotal += en.totalHours; }
    });
    // ---- 资料入口：家长资料表单（profile）一个字没填才提示「待填写」 ----
    const p = s.profile || {};
    const profileFilled = ['nick', 'birth', 'school', 'phone', 'wechat', 'level', 'goal', 'note'].some(k => p[k]);
    // ---- 班级筛选：学生同时在一个以上班级时才出现 ----
    const clsFilters = (s.clsIds || []).length > 1
      ? [{ k: 'all', n: '全部班级' }].concat(s.clsIds.map(id => ({ k: id, n: db.classes.name(id) })))
      : [];
    const clsF = clsFilters.some(f => String(f.k) === String(this.data.clsF)) ? this.data.clsF : 'all';
    let pool = recs;
    if (clsF !== 'all') pool = recs.filter(r => r.cid === Number(clsF));

    const courses = [];
    pool.forEach(r => { if (r.course && courses.indexOf(r.course) === -1) courses.push(r.course); });
    const filters = ['全部'].concat(courses);
    const filt = filters.indexOf(this.data.filt) > -1 ? this.data.filt : '全部';
    const list = filt === '全部' ? pool : pool.filter(r => r.course === filt);

    // ---- 评价汇总：当前筛选下各档评价的次数 ----
    const tc = {};
    list.forEach(r => { if (r.tag) tc[r.tag] = (tc[r.tag] || 0) + 1; });
    // 家长端本地死路径过滤（含最新一条的语音：别的设备传来的本地路径在家长手机上必失效）
    const pv = db.auth.isParent();
    const latestRec = list[0] ? deco(list[0]) : null;
    if (latestRec && pv) latestRec.audio = photocloud.liveMedia(latestRec.audio) ? latestRec.audio : null;
    const tagCounts = db.TAGS.filter(t => tc[t]).map(t => ({ t, n: tc[t], cls: tagCls(t) }));

    this.setData({
      s: this.stuView(s), rec: null,
      stats, profileFilled, clsFilters, clsF, tagCounts,
      hoursRemain, hasCarry, termUsed, termTotal, hasTerm,
      acctOn, canMgr, accounts, noAcct, ledgerView,
      filters, filt, total: recs.length, shown: list.length,
      latest: latestRec,
      // 历史条目带全量字段，行内展开详情用（不再跳新页）
      history: list.slice(1).map(r => Object.assign(deco(r), { pcls: pgCls((r.photos || []).length) })),
      photoUrls: liveOf((list[0] || {}).photos, pv),
      videoUrls: liveOf((list[0] || {}).videos, pv),
      photoCls: pgCls(((list[0] || {}).photos || []).length),
      brokenP: {}, brokenV: {}, parentView: pv,
      notMine: false,
      fixRid: (list[0] || {}).id || 0,
      teacher: tname(list[0])
    });
    this._sizePhotos((list[0] || {}).photos || []);
    // 学生页最新一次成果就是详情本身（首页只摆摘要，不算看过）
    this._markSeen();
    this._syncFbCard();
  },
  /* ================= 家长已读回执 + 留言 =================
   * 口径：只有家长「真正打开某条已发布成果的详情」才算看过。进首页看摘要不算，
   * 收到微信服务通知也不算 —— 否则老师会看到一片假已读。
   * 两张表在云端（不进同步集合），所以这里只要失败就整块不显示，不做任何乐观假设。
   */
  _initFb() {
    if (!db.auth.isParent()) return;
    if (!api.enabled()) return;
    api.fbList('parent').then(r => {
      // 云按真实 openid 鉴权并回传 scope。切身份预览家长端时，本地 isParent() 为真，
      // 但云端认的还是这个微信实际绑定的老师/负责人 openid → scope='teacher'。
      // 此时绝不能开留言入口，否则按钮点下去必被 fbNote 拒（能点不能发）。
      if (!r || !r.ok || r.scope !== 'parent') return;
      const mine = (r.notes || []).map(n => Object.assign({}, n, { time: this._fmtTime(n.createdAt) }));
      this.setData({ fbOn: true, fbMine: mine });
      // 首次进来时 fbOn 还是 false，render 里的上报会被跳过，这里补一次
      this._markSeen();
      this._syncFbCard();
    });
  },
  _fmtTime(ts) {
    const t = Number(ts) || 0;
    if (!t) return '';
    const d = new Date(t);
    const hh = ('0' + d.getHours()).slice(-2), mm = ('0' + d.getMinutes()).slice(-2);
    return (d.getMonth() + 1) + '月' + d.getDate() + '日 ' + hh + ':' + mm;
  },
  // 当前详情是哪条记录（单条视图优先，否则最新一次）
  _curRec() { return this.data.rec || this.data.latest || null; },
  _markSeen() {
    if (!this.data.fbOn || !db.auth.isParent()) return;
    const r = this._curRec();
    if (!r || !r.id || !r.sent) return;
    this._seen = this._seen || {};
    if (this._seen[r.id]) return;
    this._seen[r.id] = 1;
    api.fbView(r.id, this.sid);   // 静默失败，不提示、不阻塞
  },
  _syncFbCard() {
    if (!this.data.fbOn) return;
    const r = this._curRec();
    const rid = r ? r.id : 0;
    const list = rid ? (this.data.fbMine || []).filter(n => Number(n.rid) === rid) : [];
    this.setData({ fbCard: list });
  },
  openNote(e) {
    const d = e.currentTarget.dataset;
    const rid = Number(d.rid) || 0;
    if (!rid) return;
    const mine = (this.data.fbMine || []).filter(n => Number(n.rid) === rid);
    this.setData({
      fbSheet: true, fbRid: rid, fbCourse: d.course || '', fbDate: d.date || '',
      fbText: '', fbErr: '', fbBusy: false, fbNotes: mine
    });
  },
  closeNote() {
    voice.stop(this);
    this.setData({ fbSheet: false, fbText: '', fbErr: '' });
  },
  noop() { /* 弹层内的点击不穿透到遮罩 */ },

  /* ================= 免发卡直达：老师随时重发这条成果的直达卡 =================
   * 发布时忘转/换了微信都能在学生页补发；每次重发都是新 token（旧的仍可撤销）。
   * 路径只有 token + rid，不带码/学号/成绩。
   */
  shareRec() {
    const rec = this.data.rec;
    if (this._cardBusy || !rec) return;
    if (!api.enabled()) { wx.showToast({ title: '网络未就绪，请稍后重试', icon: 'none' }); return; }
    const sid = (this.data.s || {}).id || rec.sid;
    const orgId = (db.auth.member() || {}).orgId;
    this._cardBusy = true;
    wx.showLoading({ title: '生成分享卡', mask: true });
    sync.syncNow({ force: true }).catch(() => {}).then(() => api.cardCreate(sid, orgId)).then(out => {
      wx.hideLoading();
      this._cardBusy = false;
      if (!out || !out.ok) { wx.showToast({ title: (out && out.msg) || '生成失败，请检查网络', icon: 'none' }); return; }
      guide.markCardSent();
      const d = new Date(out.expiresAt);
      this.setData({
        shareCard: {
          token: out.token, rid: rec.id,
          stuName: out.stuName || (this.data.s || {}).name || '孩子',
          orgName: out.orgName || db.family.orgNameOf(orgId) || '',
          exp: (d.getMonth() + 1) + ' 月 ' + d.getDate() + ' 日'
        }
      });
    }).catch(() => {
      wx.hideLoading();
      this._cardBusy = false;
      wx.showToast({ title: '生成分享卡失败，请重试', icon: 'none' });
    });
  },
  closeShare() { this.setData({ shareCard: null }); },
  // 分享层转发时同步返回（button open-type=share 触发）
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
  onFbInput(e) { this.setData({ fbText: e.detail.value, fbErr: '' }); },
  onFbMic() { voice.dictate(this, 'fbText'); },
  sendNote() {
    if (this.data.fbBusy) return;
    const text = String(this.data.fbText || '').trim();
    if (!text) { this.setData({ fbErr: '先写一句再发吧' }); return; }
    if (!this.data.fbOn) { this.setData({ fbErr: '网络未就绪，稍后再试' }); return; }
    voice.stop(this);
    this.setData({ fbBusy: true, fbErr: '' });
    api.fbNote(this.data.fbRid, this.sid, text).then(r => {
      if (!r || !r.ok) {
        this.setData({ fbBusy: false, fbErr: (r && r.msg) || '发送失败，请重试' });
        return;
      }
      const one = {
        id: r.id, rid: this.data.fbRid, sid: this.sid, text,
        createdAt: r.createdAt || Date.now(), handled: false, time: this._fmtTime(r.createdAt || Date.now())
      };
      const mine = [one].concat(this.data.fbMine || []);
      this.setData({
        fbBusy: false, fbText: '',
        fbMine: mine,
        fbNotes: [one].concat(this.data.fbNotes || []),
        fbCard: mine.filter(n => Number(n.rid) === Number(this.data.fbRid))
      });
      wx.showToast({ title: '已送达老师', icon: 'success' });
    });
  },
  // 照片轮播自适应：按真实宽高比算高度（宽度铺满卡片内容区 646rpx），取各图最高者并封顶；
  // 单图失败不影响整体，全失败回落默认 660rpx
  _sizePhotos(urls) {
    const W = 646; // 750 - 左右卡片边距 24*2 - 卡片内边距 28*2
    if (!urls || !urls.length) { this.setData({ pswH: 660 }); return; }
    Promise.all(urls.map(u => new Promise(res => {
      wx.getImageInfo({ src: u, success: r => res({ w: r.width, h: r.height }), fail: () => res(null) });
    }))).then(list => {
      const hs = list.filter(Boolean).map(d => Math.round(W * d.h / d.w));
      const h = hs.length ? Math.min(Math.max.apply(null, hs), 1100) : 660;
      this.setData({ pswH: h });
    });
  },
  // 语音条：替代原生 audio 组件（那会显示"未知歌曲"），播放老师的课堂语音
  toggleAudio(e) {
    const key = e.currentTarget.dataset.key, src = e.currentTarget.dataset.src;
    if (!src) return;
    if (this.data.playing === key) { // 再点一次：停止
      if (this.audio) this.audio.stop();
      this.setData({ playing: '' });
      return;
    }
    if (!this.audio) {
      this.audio = wx.createInnerAudioContext();
      this.audio.onEnded(() => this.setData({ playing: '' }));
      this.audio.onError(() => { this.setData({ playing: '' }); wx.showToast({ title: '播放失败', icon: 'none' }); });
    }
    this.audio.stop();
    this.audio.src = src;
    this.audio.play();
    this.setData({ playing: key });
  },
  stuView(s) {
    return {
      name: s.name, photo: s.photo || '', no: s.no || '',
      meta: (s.clsIds || []).map(db.classes.name).join(' · '),
      parent: s.parent || '', wechat: s.wechat || ''
    };
  },
  pickCls(e) {
    // 切班级后课程集合会变，课程筛选一并回到「全部」
    this.setData({ clsF: e.currentTarget.dataset.k, filt: '全部', expandId: 0 }, () => this.render());
  },
  pickFilter(e) {
    this.setData({ filt: e.currentTarget.dataset.f, expandId: 0 }, () => this.render());
  },
  // 历史条目行内展开/收起（同一时间只展开一条）
  toggleExpand(e) {
    const id = +e.currentTarget.dataset.rid;
    const next = this.data.expandId === id ? 0 : id;
    this.setData({ expandId: next });
    // 展开 = 真的看到了这条记录的内容 → 家长端上报已读（老师端无需上报）
    if (next && this.data.fbOn && db.auth.isParent()) {
      const item = (this.data.history || []).filter(h => h.id === id)[0];
      if (item && item.sent) api.fbView(id, this.sid);
    }
  },
  // 修改已有记录：J-07 以前只把 rid 挂在 URL 上，录入页却完全不读参数，
  // 于是变成空白新建态、还残留上一次的班级/学生（看起来像改到别的同学）。
  // 现在和记录列表页一样先塞完整的 pick，URL 的 rid 由录入页再回库校验一次。
  editRec(e) {
    const r = db.records.get(Number(e.currentTarget.dataset.rid) || 0);
    if (!r) { wx.showToast({ title: '记录不存在', icon: 'none' }); return; }
    if (!db.auth.can('record.update', { record: r })) {
      wx.showToast({ title: db.auth.denyReason('record.update'), icon: 'none' });
      return;
    }
    getApp().globalData.pick = {
      cls: r.cid, sid: r.sid, score: r.score, photos: r.photos || [], videos: r.videos || [], audio: r.audio,
      tag: r.tag || '', note: r.note || '', rid: r.id, course: r.course, sent: !!r.sent
    };
    wx.navigateTo({ url: '/pages/record/record?rid=' + r.id });
  },
  // 删除记录（B0-1）：软删进回收站，数据层与权限早就有，页面一直没入口——
  // 冯老师访谈第 8 段「保存以后就别想删除」的根因。已发布的内容会同步从家长端移除。
  delRec(e) {
    const rid = Number(e.currentTarget.dataset.rid) || 0;
    const r = db.records.get(rid);
    if (!r) { wx.showToast({ title: '记录不存在', icon: 'none' }); return; }
    if (!db.auth.can('record.delete', { record: r })) {
      wx.showToast({ title: db.auth.denyReason('record.delete'), icon: 'none' });
      return;
    }
    wx.showModal({
      title: '删除这条记录？',
      content: r.sent ? '已发布的内容会同步从家长端移除；删除后可在回收站恢复。' : '删除后可在回收站恢复。',
      confirmText: '删除',
      confirmColor: '#C0564A',
      success: res => {
        if (!res.confirm) return;
        const out = db.records.remove(rid);
        if (!out.ok) { wx.showToast({ title: out.msg || '删除失败，请重试', icon: 'none' }); return; }
        guide.markDone('T8');   // 删除过记录：T8（拍坏可删）完成
        wx.showToast({ title: '已删除，可在回收站恢复', icon: 'success' });
        // 单条视图删的就是当前这条：回上一页；列表视图就地刷新
        if (this.rid && this.data.rec) { setTimeout(() => wx.navigateBack(), 700); return; }
        this.render();
      }
    });
  },
  /* ================= 课时账：开账 / 调整 / 转班（D1/D5） ================= */
  // 开课时账：选班 + 总课时 + 初始已用（老机构的手工账要能原样搬进来，V18）
  openAcctSheet() {
    const s = db.students.get(this.sid);
    if (!s) return;
    const opts = (s.clsIds || []).filter(id => {
      if (db.enrollments.of(id, s.id)) return false;   // 已有在读账的班不再开
      const c = db.classes.get(id);
      return c && !c.removed;
    }).map(id => {
      const c = db.classes.get(id);
      return { id, name: c.name + (c.mode === 'term' ? '（学期班·填总课次）' : '') };
    });
    if (!opts.length) { wx.showToast({ title: '学生所在班级都已有课时账', icon: 'none' }); return; }
    this.setData({ acctSheet: { on: true, opts, clsIdx: 0, total: '', used: '', err: '' } });
  },
  pickAcctCls(e) { this.setData({ 'acctSheet.clsIdx': +e.detail.value, 'acctSheet.err': '' }); },
  onAcctInput(e) { this.setData({ ['acctSheet.' + e.currentTarget.dataset.k]: e.detail.value, 'acctSheet.err': '' }); },
  saveAcct() {
    const sh = this.data.acctSheet;
    const opt = sh.opts[sh.clsIdx];
    const total = Math.round(Number(sh.total) || 0);
    const used = Math.round(Number(sh.used) || 0);
    if (!(total > 0)) { this.setData({ 'acctSheet.err': '总课时必须大于 0' }); return; }
    if (used < 0 || used > total) { this.setData({ 'acctSheet.err': '已用次数需在 0 到总课时之间' }); return; }
    const r = db.enrollments.create({
      studentId: this.sid, clsId: opt.id, totalHours: total, usedHours: used,
      ledgerNote: '开课时账：共 ' + total + ' 次，已用 ' + used + ' 次'
    });
    if (!r.ok) { this.setData({ 'acctSheet.err': r.msg || '保存失败，请重试' }); return; }
    this.setData({ acctSheet: { on: false, opts: [], clsIdx: 0, total: '', used: '', err: '' } });
    wx.showToast({ title: '课时账已开', icon: 'success' });
    this.render();
  },
  closeAcct() { this.setData({ 'acctSheet.on': false }); },
  // 调整课时：续费 +N / 送课 +N / 扣课 -N，原因必填（家长对账要看得懂）
  openAdj(e) {
    const a = (this.data.accounts || []).filter(x => x.enId === Number(e.currentTarget.dataset.en))[0];
    if (!a) return;
    this.setData({ adjKbH: 0, adjScrollInto: '', adjSheet: { on: true, enId: a.enId, clsId: a.clsId, clsName: a.clsName, delta: '', note: '', err: '' } });
  },
  onAdjInput(e) { this.setData({ ['adjSheet.' + e.currentTarget.dataset.k]: e.detail.value, 'adjSheet.err': '' }); },
  // 快捷次数：续费/送课/扣课一点即填，不必手打（负号在手机数字键盘上很难输入）
  pickAdjDelta(e) { this.setData({ 'adjSheet.delta': String(e.currentTarget.dataset.v), 'adjSheet.err': '' }); },
  // 键盘高度变化：收窄遮罩到键盘上沿，弹层自身高度不被压缩
  onAdjKb(e) { this.setData({ adjKbH: Number((e.detail || {}).height) || 0 }); },
  // 聚焦输入框时滚到可见位置，避免被裁在滚动区外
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
    this.setData({ adjKbH: 0, adjScrollInto: '', adjSheet: { on: false, enId: 0, clsId: 0, clsName: '', delta: '', note: '', err: '' } });
    wx.showToast({ title: '课时已调整', icon: 'success' });
    this.render();
  },
  closeAdj() { this.setData({ adjKbH: 0, adjScrollInto: '', 'adjSheet.on': false }); },
  // 转班（D5）：剩余课时带入目标班（仅 carry 班可选），旧班默认退出
  openTr(e) {
    const a = (this.data.accounts || []).filter(x => x.enId === Number(e.currentTarget.dataset.en))[0];
    if (!a) return;
    const s = db.students.get(this.sid);
    const cur = s ? (s.clsIds || []) : [];
    const opts = db.classes.list().filter(c => c.mode === 'carry' && cur.indexOf(c.id) < 0)
      .map(c => ({ id: c.id, name: c.name }));
    if (!opts.length) { wx.showToast({ title: '没有可转入的课时结转班', icon: 'none' }); return; }
    this.setData({ trSheet: { on: true, enId: a.enId, clsId: a.clsId, fromName: a.clsName, opts, idx: 0, exitOld: true, err: '' } });
  },
  pickTrCls(e) { this.setData({ 'trSheet.idx': +e.detail.value, 'trSheet.err': '' }); },
  toggleExit() { this.setData({ 'trSheet.exitOld': !this.data.trSheet.exitOld }); },
  saveTr() {
    const sh = this.data.trSheet;
    const to = sh.opts[sh.idx];
    const r = db.terms.transferStudent(this.sid, sh.clsId, to.id, { exitOld: sh.exitOld });
    if (!r.ok) { this.setData({ 'trSheet.err': r.msg || '转班失败，请重试' }); return; }
    this.setData({ trSheet: { on: false, enId: 0, clsId: 0, fromName: '', opts: [], idx: 0, exitOld: true, err: '' } });
    wx.showToast({ title: '已转班，剩余 ' + r.remain + ' 课时带入', icon: 'success' });
    this.render();
  },
  closeTr() { this.setData({ 'trSheet.on': false }); },
  goRecord() {
    const s = db.students.get(this.sid);
    getApp().globalData.pick = {
      cls: (s && s.clsIds && s.clsIds[0]) || null, sid: this.sid,
      score: 85, photos: [], videos: [], audio: null, tag: '', note: '', rid: null, course: ''
    };
    wx.navigateTo({ url: '/pages/record/record' });
  },
  goProfile() { wx.navigateTo({ url: '/pages/profile/profile?id=' + this.sid }); },
  goReport() { wx.navigateTo({ url: '/pages/report/report?sid=' + this.sid }); },
  previewPhoto(e) { wx.previewImage({ urls: this.data.photoUrls, current: this.data.photoUrls[e.currentTarget.dataset.i] }); },
  // 照片/视频加载失败：标进 broken 集，模板里换成占位提示（空白看着像页面坏了）
  onPhotoErr(e) { this.setData({ ['brokenP.' + e.currentTarget.dataset.i]: true }); },
  onVideoErr(e) { this.setData({ ['brokenV.' + e.currentTarget.dataset.i]: true }); },
  // 老师点占位 → 进编辑重传；家长没编辑权限 → 只提示
  fixPhoto(e) {
    const rid = +e.currentTarget.dataset.rid || 0;
    const rec = rid ? db.records.get(rid) : null;
    if (rec && db.auth.can('record.update', { record: rec })) {
      wx.navigateTo({ url: '/pages/record/record?rid=' + rid });
    } else {
      wx.showToast({ title: '照片暂时无法显示', icon: 'none' });
    }
  },
  // —— 照片轮播：按住暂停，松手后多等 2.5 秒再继续（比正常 4 秒间隔多留一点观看时间） ——
  swTouchStart() {
    if (this._swTimer) { clearTimeout(this._swTimer); this._swTimer = null; }
    if (this.data.swAuto) this.setData({ swAuto: false });
  },
  swTouchEnd() {
    if (this._swTimer) clearTimeout(this._swTimer);
    this._swTimer = setTimeout(() => {
      this._swTimer = null;
      if (!this.data.swAuto) this.setData({ swAuto: true });
    }, 2500);
  },
  onUnload() { voice.stop(this); if (this._swTimer) { clearTimeout(this._swTimer); this._swTimer = null; } }
});
