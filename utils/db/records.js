// utils/db/records.js —— 课堂记录
// 依赖：ctx（底座）、students（学生引用与范围校验）、enrollments（结转班消课）。
// 依赖方向：students/enrollments → records（单向），本模块位于领域依赖链顶端。
const { now, org, oc, ocAll, actor, deny, pushSaved, applyEdit, markRemoved, markAlive } = require('./ctx');
const core = require('./core');
const schema = require('./schema');
const perms = require('./permissions');
const students = require('./students');
const enrollments = require('./enrollments');

function recordList() {
  const a = actor();
  return oc('records')
    .filter(r => perms.canSeeRecord(a, r))
    .slice().sort((x, y) => y.id - x.id);
}
function recordOfStudent(sid) {
  const x = Number(sid);
  const a = actor();
  return recordList().filter(r => r.sid === x && perms.canSeeRecord(a, r));
}
function recordOfClass(cid) {
  const x = Number(cid);
  const a = actor();
  if (!perms.canSeeClass(a, x)) return [];
  return recordList().filter(r => r.cid === x);
}
function recordGet(id) {
  const x = Number(id);
  const r = oc('records').find(y => y.id === x);
  return (r && perms.canSeeRecord(actor(), r)) ? r : null;
}
function recordLatest(sid) {
  const list = recordOfStudent(sid);
  return list[0] || null;
}
function canSend(pick) {
  const p = pick || {};
  const hasContent = (p.photos && p.photos.length) || (p.videos && p.videos.length) || p.audio ||
    (p.note && String(p.note).trim());
  return !!(p.sid && hasContent);
}
// 新建或更新一条记录。pick 兼容三处入口的字段名：cls / clsId / course / courseId
function recordSave(pick, send) {
  const p = pick || {};
  const stu = students.studentRaw(p.sid);
  if (!stu) return { ok: false, msg: '请先选择学生' };
  if (send && !canSend(p)) return { ok: false, msg: '内容还没补齐' };

  // 班级字段在这套代码里有三个名字：页面用 cls，数据模型用 cid，历史调用有 clsId。
  // 只认其中两个的话，传 cid 会被静默忽略并回落到「学生的第一个班」——
  // 不报错、不提示，记录直接挂到另一个班上去（和 P1-2 是同一类事故的另一个入口）。
  // 三个都认，代价为零；都没传才回落到第一个班（快速录入的老路径要保留）。
  const rawCid = (p.cls !== undefined && p.cls !== null && p.cls !== '') ? p.cls
    : (p.clsId !== undefined && p.clsId !== null && p.clsId !== '') ? p.clsId
      : p.cid;
  const cid = Number(rawCid) || stu.clsIds[0] || 0;
  const rid = Number(p.rid) || 0;
  if (!cid) return { ok: false, msg: '请先选择班级' };

  // 【记录 ↔ 班级 ↔ 学生 三者必须自洽】
  // 不校验 cid 归属会有两个真问题：① 记录的 cid 指向学生并不在的班，班级统计、
  // 家长可见性（按 cid 判定）都会错；② 结转制班级录课时会按 (cid, sid) 找不到报名
  // 而自动补一条 totalHours:0 的账 —— 账上凭空多一个"欠 1 节课"的孩子。
  const cls = oc('classes').find(c => c.id === cid);
  if (!cls) return { ok: false, msg: '班级不存在' };
  // V13：归档学期只读。学期状态直接读集合原始数据（与 lessons.js 同款，不引入依赖）。
  // 封存后的历史凭证不可改，这是账本公信力的底线。
  const targetTerm = cls.termId ? oc('terms').find(x => x.id === cls.termId) : null;
  if (targetTerm && targetTerm.status === 'archived') return { ok: false, msg: '该学期已归档，记录已封存，不能再改动' };
  const a = actor();

  if (rid) {
    const r0 = oc('records').find(y => y.id === rid);
    if (!r0) return { ok: false, msg: '记录不存在' };
    const err = deny('record.update', { record: r0 });
    if (err) return { ok: false, msg: err };
    // 原班级所在学期同样要过归档闸门：编辑一条已封存学期的记录，改的任何字段都是篡改历史
    const r0Cls = oc('classes').find(c => c.id === r0.cid);
    const r0Term = r0Cls && r0Cls.termId ? oc('terms').find(x => x.id === r0Cls.termId) : null;
    if (r0Term && r0Term.status === 'archived') return { ok: false, msg: '该学期已归档，记录已封存，不能再改动' };
    // 【只校验老对象是不够的】闸门看的是 r0 的归属，通过之后把 sid/cid 换成别人的，
    // 就能把记录搬到看不见的学生/班级上。新的目标同样要过一遍范围校验。
    if (!perms.canSeeStudent(a, stu)) return { ok: false, msg: '该学生不在你的管理范围内' };
    if (!perms.canSeeClass(a, cid)) return { ok: false, msg: '该班级不在你的管理范围内' };
    // 改了班级才要求"学生在这个班里"；班级没变时放行，否则学生转班后连历史记录都改不了
    if (cid !== r0.cid && stu.clsIds.indexOf(cid) < 0) {
      return { ok: false, msg: '这个班级里没有该学生' };
    }
  } else {
    const err = deny('record.create', { clsId: cid });
    if (err) return { ok: false, msg: err };
    if (!perms.canSeeStudent(a, stu)) return { ok: false, msg: '该学生不在你的管理范围内' };
    if (stu.clsIds.indexOf(cid) < 0) return { ok: false, msg: '这个班级里没有该学生' };
  }

  const course = schema.str(p.course).trim();
  // 课程 id 反查：V10 起课程不再带 clsId，先在这个班开设的课里找同名，
  // 找不到再退回全机构同名课程（老师可能录了一门这个班还没绑的课）。
  // 都找不到就留 0——课程名文字仍然是记录的权威内容，指针只是给题库用的关联。
  //
  // 【传进来的 courseId 必须验活】页面可能停在旧数据上：课程刚被合并/删除，
  // 手里还攥着那个 id。直接写下去就得到一条指向空课程的记录——列表看着正常
  // （显示的是 course 文字），但按课程统计、题库关联全都会漏掉它。
  const wantId = Number(p.courseId) || 0;
  const wantOk = wantId && oc('courses').some(c => c.id === wantId);
  const courseId = wantOk ? wantId : (function () {
    if (!course) return 0;
    const bound = oc('class_courses').filter(b => b.clsId === cid).map(b => b.courseId);
    const all = oc('courses').filter(c => c.name === course);
    const inCls = all.find(c => bound.indexOf(c.id) > -1);
    return (inCls || all[0] || {}).id || 0;
  })();

  // 课次：新建时默认归入班级当前课次；补录（隔天补上一课）可显式传更早的课次；
  // 也允许「开新一次课」= 当前课次 + 1（一天连上两节、还没来得及结清的场景），
  // 选中后班级课次同步推进到该值（见下方 pushSaved 后的推进逻辑），不允许跳两格以上——
  // 跳号太远会让「本次录入」的统计和结清发布范围悄悄错位，比直接报错难发现得多。
  //
  // 【个人进度模式】该生课时账 freeMode=1 时课次按学生各自算：只要求正整数（可跳号可回录），
  // 且不推进班级课次计数——计数只属于跟班的学生，两种模式互不干扰。
  const en = enrollments.enrollmentRawOf(cid, stu.id);
  const freeMode = !!(en && en.freeMode === 1);
  let sess = cls.session;
  if (!rid && p.session !== undefined && p.session !== null && p.session !== '') {
    const s = Number(p.session);
    if (freeMode) {
      if (!(s >= 1 && s <= 999)) return { ok: false, msg: '课次需为正整数' };
    } else if (!(s >= 1 && s <= cls.session + 1)) return { ok: false, msg: '归入课次不合法' };
    sess = s;
  }

  // 上课日期（补录自定义）：合法才采用；晚于今天的一律拒绝——没上的课不该提前记，
  // 静默收下会让家长端时间线和课时流水对不上。
  const pd = schema.normDate(p.date);
  if (pd && pd > schema.ymd()) return { ok: false, msg: '上课日期不能晚于今天' };
  // 上课时刻（HH:mm，补录自定义）：页面恒传（含空串），编辑时才能清空；
  // 非法值 normalizeRecord 白名单回落空串 = 按发布时间展示，不会把脏值写进库。

  // 关联课次（lessons）：新建时可选；编辑不改（与 session 同哲学：编辑历史记录不能悄悄挪课）。
  // 0 = 不关联，是合法值（千万别当成"课次不存在"拦掉，否则每条不带课次的记录都存不了）。
  // 非零值校验不静默回落——课程对不上就报错，宁拦不错位。
  let lessonId = 0;
  if (p.lessonId !== undefined && p.lessonId !== null && p.lessonId !== '' && Number(p.lessonId) > 0) {
    const l = oc('lessons').find(x => x.id === Number(p.lessonId) && !x.removed);
    if (!l) return { ok: false, msg: '所选课次不存在' };
    if (l.courseId !== courseId) return { ok: false, msg: '课次与所选课程不一致' };
    lessonId = l.id;
  }

  // 【同课次内容防重】新建时若该生在本班同一课次已有一条「内容完全相同」的记录
  //（课程/评价/评语/分数全同），几乎必然是重复保存（批量录重进恢复草稿再存一遍、
  // 双击保存等）——同样的评语在成长报告里会原样出现两段，比在这里报错难看得多。
  // 内容不同不拦（一个学生一次课录多条不同内容合法）。
  if (!rid) {
    const dupTag = schema.str(p.tag).trim();
    const dupNote = schema.str(p.note);
    const dupScore = schema.num(p.score, 85);
    const dup = oc('records').find(y => !y.removed && y.cid === cid && y.sid === stu.id
      && (y.session || 0) === (sess || 0)
      && String(y.course || '') === course
      && String(y.tag || '') === dupTag
      && String(y.note || '') === dupNote
      && Number(y.score) === dupScore);
    if (dup) return { ok: false, msg: '该生本次课已有相同记录，请勿重复保存；要改内容请编辑原记录' };
  }

  const base = {
    // type 不传则沿用原有类型（编辑时不要把它冲掉），新建时默认 achievement
    type: p.type,
    sid: stu.id, cid, courseId, course,
    score: schema.num(p.score, 85),
    tag: schema.str(p.tag).trim(),
    note: schema.str(p.note),
    photos: p.photos, videos: p.videos, audio: p.audio,
    sent: !!send,
    // 新建盖课次；编辑不带 session（base 多余字段会被 Object.assign 里的 r 覆盖回原值）
    session: sess
  };
  // AI 生成标识：页面传 aiGen=true 时落库（normalizeRecord 白名单里的字段，编辑时不传则保留原值）
  if (p.aiGen === true) base.aiGen = true;
  // 上课时刻：页面每次都传（含空值），编辑时才能清空；非法值由 normalizeRecord 回落空串
  if (p.time !== undefined) base.time = p.time;
  // 成长报告槽位（diag/gain/focus/msg，选填）：页面每次都传（含空值），编辑时才能清空；
  // 未传的调用方（批量入口/老代码）不覆盖原值。normalizeRecord 白名单负责缺省与清洗。
  if (p.diag !== undefined) base.diag = p.diag;
  if (p.gain !== undefined) base.gain = p.gain;
  if (p.focus !== undefined) base.focus = p.focus;
  if (p.msg !== undefined) base.msg = p.msg;

  if (rid) {
    const r = oc('records').find(y => y.id === rid);
    // 没显式传日期时保留原日期：编辑一条上周的记录不能把它改到今天
    const date = pd || r.date;
    // 编辑不改课次：base.session 是"新建默认值"，编辑时必须显式压回原记录的课次，
    // 否则老师改一条历史记录的分数，它就从第 1 课跳到当前课次去了
    const next = schema.normalizeRecord(Object.assign({}, r, base, { date, session: r.session }), org(), now());
    const ev = schema.validate('record', next);
    if (ev) return { ok: false, msg: ev };
    next.id = r.id; next.tid = r.tid || core.meta().me || ''; next.updatedAt = now();
    return core.tx(() => {
      // 落盘失败 → 把内存改回去，不能让界面显示"已保存"而磁盘上没有
      // 注意 applyEdit 会原地改 r，换班判断要在改之前把旧值抄出来
      const prevCid = r.cid, prevSid = r.sid;
      if (!applyEdit('records', r, next)) return { ok: false, msg: core.SAVE_FAIL };
      // V2：换班要搬课时——旧班退回、新班补扣，双向留流水。仅 carry 班之间有账可搬，
      // term 班不消课，unconsume/consume 内部自动跳过。
      if (cid !== prevCid) {
        const back = enrollments.unconsumeHours({ cid: prevCid, sid: prevSid, id: r.id },
          { type: 'remove', note: '记录改判到其他班，退回 1 课时' });
        if (back && back.ok === false) return back;
        const reC = enrollments.consumeHours({ cid: cid, sid: stu.id, id: r.id },
          { type: 'consume', note: '记录改判到本班，补扣 1 课时' });
        if (reC && reC.ok === false) return reC;
      }
      return { ok: true, rid: r.id, record: r };
    });
  }

  const e = schema.normalizeRecord(Object.assign({}, base, {
    tid: core.meta().me || '',
    date: pd || schema.ymd(),
    lessonId
  }), org(), now());
  const ev = schema.validate('record', e);
  if (ev) return { ok: false, msg: ev };
  e.id = core.nextId();
  e.createdAt = now(); e.updatedAt = now();
  if (!pushSaved('records', e)) return { ok: false, msg: core.SAVE_FAIL };
  // 「开新一次课」：记录归入的课次超过班级当前值时，把班级课次推进到它。
  // 推进只改号不发布——发布仍走结清/发布按钮；sessionSettle 那边已放宽为
  // 「发布 ≤ 当前课次的全部未发记录」，跳号不会把前面的课次记录落下。
  // 个人进度模式不推进：该生的课次号只属于他自己。
  if (!freeMode && sess > cls.session) {
    const prevSess = cls.session;
    cls.session = sess; cls.updatedAt = now();
    if (!core.persist('classes')) {
      cls.session = prevSess;   // 落盘失败回滚课次号，记录留在库里但课次不前跳
      return { ok: false, msg: core.SAVE_FAIL };
    }
  }
  // 结转制班级：每录一节 = 消 1 课时（编辑不重复消课）
  const hr = enrollments.consumeHours(e);
  if (hr && hr.ok === false) return { ok: true, rid: e.id, record: e, warn: hr.msg };
  return { ok: true, rid: e.id, record: e };
}
// 结清本次课：把该班当前课次所有「已录入未发布」的记录发布给家长，然后课次 +1。
// 这是「本次录入」的唯一收口动作——不要求全员录完（请假/缺席的学生直接略过，本次没有记录）。
// 权限用 record.create：能往这个班录课的人才能结清它；发布部分仍逐条过 record.send，
// 没有发布权的人结清时只推进课次，不发布（denied 数原样返回给页面提示）。
function sessionSettle(clsId) {
  const cid = Number(clsId);
  const cls = oc('classes').find(c => c.id === cid && !c.removed);
  if (!cls) return { ok: false, msg: '班级不存在' };
  const err = deny('record.create', { clsId: cid });
  if (err) return { ok: false, msg: err };
  // V13：归档学期的班级已封存，课次不能再推进
  const sTerm = cls.termId ? oc('terms').find(x => x.id === cls.termId) : null;
  if (sTerm && sTerm.status === 'archived') return { ok: false, msg: '该学期已归档，班级已封存，课次不能再推进' };
  const cur = Math.max(1, Number(cls.session) || 1);
  // 发布范围是「≤ 当前课次」的全部未发记录，不只是 === cur：
  // 开新一次课（跳号）后，前一次课的记录可能还没发——结清时一并带走，
  // 不然跳过号的课次记录会被永远留在「已录入未发布」里（对账时凭空少一节）。
  const ids = oc('records')
    .filter(r => r.cid === cid && !r.removed && r.session >= 1 && r.session <= cur && !r.sent)
    .map(r => r.id);
  return core.tx(() => {
    const out = recordMarkSent(ids);
    if (out.ok === false) return out;          // 落盘失败，事务里 records 已回滚
    const prev = cls.session;
    cls.session = cur + 1; cls.updatedAt = now();
    if (!core.persist('classes')) {
      cls.session = prev;
      return { ok: false, msg: core.SAVE_FAIL };
    }
    return { ok: true, session: cls.session, sent: out.count, denied: out.denied };
  });
}
// 批量保存（成绩单模式：全班一次落库）。
// 一个事务里逐条跑单条逻辑：权限、校验、课次、消课全部复用 recordSave，不另写一套口径；
// 事务提交时所有脏集合（records + enrollments）一次落盘，45 条也只写一次磁盘。
// 单条业务失败（如学生不在班）只记账不中断：成绩单里一行没填好，不该连累另外四十条白打；
// 落盘级失败（空间不足）由事务整体回滚，不留半批次。
function recordBatchSave(items, send) {
  const arr = Array.isArray(items) ? items : [];
  if (!arr.length) return { ok: false, msg: '没有要保存的记录' };
  return core.tx(() => {
    const results = [];
    let saved = 0, failed = 0;
    arr.forEach(p => {
      const r = recordSave(p, send);
      results.push(r);
      if (r.ok) saved++; else failed++;
    });
    if (!saved) return { ok: false, msg: '没有一条能保存：' + ((results.find(r => !r.ok) || {}).msg || ''), results };
    return { ok: true, saved, failed, results };
  });
}
// 照片上云：把记录里的本地路径替换成云存储 fileID（photocloud 后台传完回调这里）。
// 只动 photos 数组，其余字段一律不碰；幂等（已是 fileID / 无变化直接返回）。
// 本地文件保留当缓存，垃圾清理由「我的·存储空间」按引用扫描处理。
function recordAttachCloud(rid, photos) {
  const id = Number(rid);
  const list = Array.isArray(photos) ? photos.filter(p => p && schema.str(p).trim()) : null;
  if (!list) return { ok: false, msg: '照片列表不合法' };
  return core.tx(() => {
    const r = oc('records').find(y => y.id === id && !y.removed);
    if (!r) return { ok: false, msg: '记录不存在' };
    // 后台补传照片会拿 rid 直接回来改，范围必须在这里再兜一次：
    // 不走 record.update 的 own 规则（否则老师看得到的别人记录永远传不上云），但绝不能跨范围写。
    if (!perms.canSeeRecord(actor(), r)) return { ok: false, msg: '记录不在你的范围内' };
    if (r.photos && r.photos.join('\n') === list.join('\n')) return { ok: true, changed: false };
    r.photos = list; r.updatedAt = now();
    if (!core.persist('records')) return { ok: false, msg: core.SAVE_FAIL };
    return { ok: true, changed: true };
  });
}
// 【移除成员可选拆记录】默认保留（成果归属机构，家长端报告不受影响）；
// 负责人明确选择「同时删除」时才走这里：批量软删该成员在本机构录入的记录，
// 与 recordRemove 完全同一条链路（退课时 + 流水留痕 + 回收站可还原），
// 只是授权换 member.manage（这是管理动作，不是老师删别人的记录）。归档学期跳过。
function recordPurgeByAuthor(userId) {
  const err = deny('member.manage');
  if (err) return { ok: false, msg: err };
  const uid = String(userId || '');
  if (!uid) return { ok: false, msg: '缺少成员标识' };
  const list = oc('records').filter(r => !r.removed && String(r.tid) === uid);
  let n = 0, skippedArchived = 0;
  const out = core.tx(() => {
    for (const r of list) {
      const rCls = oc('classes').find(c => c.id === r.cid);
      const rTerm = rCls && rCls.termId ? oc('terms').find(x => x.id === rCls.termId) : null;
      if (rTerm && rTerm.status === 'archived') { skippedArchived++; continue; }
      if (!applyEdit('records', r, markRemoved({}, now()))) return { ok: false, msg: core.SAVE_FAIL };
      const back = enrollments.unconsumeHours({ cid: r.cid, sid: r.sid, id: r.id },
        { type: 'remove', note: '移除成员批量清理其录入记录，退回 1 课时' });
      if (back && back.ok === false) return back;
      n++;
    }
    return { ok: true };
  });
  if (out.ok === false) return out;
  return { ok: true, count: n, skippedArchived };
}

// 【成果足迹】跨机构只读汇总「我录入过的记录」。
// 数据仍然归属各机构（老师离开后机构侧保留）；这里只按作者身份把历史捞出来回看，
// 无任何写路径。身份匹配优先 openid（跨机构稳定），未认领的本地账号退回本机构 userId。
function recordFootprintLocal() {
  const myOid = String(core.realMeta().openid || '');
  const a = actor();
  const uidByOrg = {};   // orgId -> [userId]（同人在各机构 userId 不同）
  ocAll('members').forEach(m => {
    if (!m || m.removed) return;
    const mine = (myOid && String(m.openid || '') === myOid)
      || (!myOid && a && a.role !== 'parent' && String(m.userId || '') === String(a.userId || '') && String(m.orgId || '') === String(org()));
    if (!mine) return;
    const oidStr = String(m.orgId || '');
    if (!oidStr || !m.userId) return;
    (uidByOrg[oidStr] || (uidByOrg[oidStr] = [])).push(String(m.userId));
  });
  const orgNames = {};
  ocAll('orgs').forEach(o => { if (o && !o.removed) orgNames[String(o.id)] = o.name || ''; });
  const clsNameOf = {}, stuNameOf = {};
  ocAll('classes').forEach(c => { if (c && !c.removed) clsNameOf[c.id] = c.name || ''; });
  ocAll('students').forEach(s => { if (s && !s.removed) stuNameOf[s.id] = s.name || ''; });
  const orgs = Object.keys(uidByOrg).map(oid => {
    const recs = ocAll('records')
      .filter(r => !r.removed && String(r.orgId || '') === oid && uidByOrg[oid].indexOf(String(r.tid || '')) > -1)
      .sort((x, y) => (x.date === y.date ? y.id - x.id : (x.date < y.date ? 1 : -1)))
      .slice(0, 200)
      .map(r => ({
        id: r.id, date: r.date || '', session: r.session || 0, course: r.course || '',
        tag: r.tag || '', score: r.score, note: String(r.note || ''),
        cls: clsNameOf[r.cid] || '', stu: stuNameOf[r.sid] || '', photos: r.photos || []
      }));
    return { orgId: oid, orgName: orgNames[oid] || '该机构', count: recs.length, records: recs };
  });
  return { ok: true, orgs };
}

// 批量标记已发送（单条发送 / 整班统一发送都走这里），返回实际变更条数
function recordMarkSent(ids) {
  const list = (Array.isArray(ids) ? ids : [ids]).map(Number);
  const touched = [];
  let denied = 0; const t = now();
  oc('records').forEach(r => {
    if (r.sent || list.indexOf(r.id) < 0) return;
    if (deny('record.send', { record: r })) { denied++; return; }
    touched.push({ r, prev: r.updatedAt });
    r.sent = true; r.updatedAt = t;
  });
  if (!touched.length) return { count: 0, denied };
  if (!core.persist('records')) {
    touched.forEach(x => { x.r.sent = false; x.r.updatedAt = x.prev; });
    return { count: 0, denied, ok: false, msg: core.SAVE_FAIL };
  }
  return { count: touched.length, denied };
}
function recordRestore(id) {
  const r = ocAll('records').find(y => y.id === Number(id) && y.removed);
  if (!r) return { ok: false, msg: '回收站里没有这条记录' };
  const err = deny('record.create', { record: r });
  if (err) return { ok: false, msg: err };
  // V13：归档学期里的记录不许还原——还原就是往封存的学期里写
  const rCls = oc('classes').find(c => c.id === r.cid);
  const rTerm = rCls && rCls.termId ? oc('terms').find(x => x.id === rCls.termId) : null;
  if (rTerm && rTerm.status === 'archived') return { ok: false, msg: '该学期已归档，记录已封存，不能再改动' };
  return core.tx(() => {
    if (!applyEdit('records', r, markAlive({}, now()))) return { ok: false, msg: core.SAVE_FAIL };
    // V1 的另一半：还原记录 = 课重新算数，补扣 1 课时（同事务 + 流水，与删除对称）
    const reC = enrollments.consumeHours({ cid: r.cid, sid: r.sid, id: r.id },
      { type: 'restore', note: '回收站还原记录，补扣 1 课时' });
    if (reC && reC.ok === false) return reC;
    return { ok: true };
  });
}
function recordRemove(id) {
  const r = oc('records').find(y => y.id === Number(id));
  if (!r) return { ok: false, msg: '记录不存在' };
  const err = deny('record.delete', { record: r });
  if (err) return { ok: false, msg: err };
  // V13：归档学期只读，删除也是改
  const rCls = oc('classes').find(c => c.id === r.cid);
  const rTerm = rCls && rCls.termId ? oc('terms').find(x => x.id === rCls.termId) : null;
  if (rTerm && rTerm.status === 'archived') return { ok: false, msg: '该学期已归档，记录已封存，不能再改动' };
  return core.tx(() => {
    // 软删也走 ctx 的统一标记：removedAt/removedBy 是回收站还原与「谁删的」的唯一依据
    if (!applyEdit('records', r, markRemoved({}, now()))) return { ok: false, msg: core.SAVE_FAIL };
    // V1：删记录 = 退课时。以前只删账不动课时，账面与手工账永远对不上；
    // 现在同事务退课时 + 流水留痕，家长对账时「少的那节去哪了」有凭证可查。
    const back = enrollments.unconsumeHours({ cid: r.cid, sid: r.sid, id: r.id },
      { type: 'remove', note: '删除课堂记录，退回 1 课时' });
    if (back && back.ok === false) return back;
    return { ok: true };
  });
}

// 媒体回写：后台补传照片/语音拿到 fileID 后，把记录里的本地路径整体替换。
// 和 attachCloud 同一条安全线：不走 record.update 的 own 规则（后台补传拿 rid 直接回来改），
// 但绝不能跨范围写；persist('records') 会经写钩子自动标脏 → sync 引擎推云 → 家长端拿到干净数据。
function recordSetMedia(rid, patch) {
  const id = Number(rid);
  const arr = v => (Array.isArray(v) ? v.filter(p => p && schema.str(p).trim()) : null);
  const photos = Object.prototype.hasOwnProperty.call(patch || {}, 'photos') ? arr(patch.photos) : undefined;
  const videos = Object.prototype.hasOwnProperty.call(patch || {}, 'videos') ? arr(patch.videos) : undefined;
  const audio = Object.prototype.hasOwnProperty.call(patch || {}, 'audio')
    ? (patch.audio ? schema.str(patch.audio) : '') : undefined;
  if (photos === null || videos === null) return { ok: false, msg: '媒体列表不合法' };
  if (audio === undefined && photos === undefined && videos === undefined) return { ok: false, msg: '没有要改的媒体字段' };
  return core.tx(() => {
    const r = oc('records').find(y => y.id === id && !y.removed);
    if (!r) return { ok: false, msg: '记录不存在' };
    if (!perms.canSeeRecord(actor(), r)) return { ok: false, msg: '记录不在你的范围内' };
    let changed = false;
    if (photos !== undefined && (!r.photos || r.photos.join('\n') !== photos.join('\n'))) { r.photos = photos; changed = true; }
    if (videos !== undefined && (!r.videos || r.videos.join('\n') !== videos.join('\n'))) { r.videos = videos; changed = true; }
    if (audio !== undefined && (r.audio || '') !== audio) { r.audio = audio; changed = true; }
    if (!changed) return { ok: true, changed: false };
    r.updatedAt = now();
    if (!core.persist('records')) return { ok: false, msg: core.SAVE_FAIL };
    return { ok: true, changed: true };
  });
}

// 个人进度模式的页面取数点：free = 该生此班是否个人进度（看课时账标记）；
// last = 该生在本班已有记录的最大课次（个人模式下默认录 last+1）；
// remain = 课时账剩余次数（无账为 null，页面不显示）。录入页「已上X·剩Y」也从这里取。
function studentProgress(clsId, sid) {
  const c = Number(clsId), s = Number(sid);
  const cls = oc('classes').find(x => x.id === c && !x.removed);
  const en = enrollments.enrollmentRawOf(c, s);
  let last = 0;
  oc('records').forEach(r => {
    if (r.cid === c && r.sid === s && !r.removed && r.session > last) last = r.session;
  });
  return {
    free: !!(en && en.freeMode === 1),
    enId: en ? en.id : 0,
    last: last,
    clsSession: cls ? Math.max(1, cls.session || 1) : 1,
    remain: en ? Math.max(0, (en.totalHours || 0) - (en.usedHours || 0)) : null
  };
}

module.exports = {
  recordList, recordOfStudent, recordOfClass, recordGet, recordLatest,
  canSend, recordSave, recordBatchSave, recordMarkSent, recordAttachCloud, recordSetMedia, recordRemove, recordRestore, sessionSettle,
  recordPurgeByAuthor, recordFootprintLocal,
  studentProgress
};
