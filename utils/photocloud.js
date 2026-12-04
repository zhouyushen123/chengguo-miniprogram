// utils/photocloud.js —— 照片云端备份的编排层
//
// 【为什么要有这层】照片之前只存手机本地：清缓存/换手机就没了，家长端也看不到。
// 现在保存记录后把照片异步直传云存储（wx.cloud.uploadFile，不经过云函数），
// 传成功后把记录里的本地路径替换成 cloud:// fileID——<image> 标签原生支持 fileID，
// 任何装了这个小程序、初始化过同一云环境的设备都能直接显示。
//
// 【设计要点】
// - 全程后台：上传慢不能阻塞保存，失败/离线就保留本地路径（下次 migrateAll 再试）
// - 每张照片过内容安全（secImage）：违规图从记录里剔除（fail-open：检查挂了不误删）
// - 只处理照片，视频/语音体积大（几十 MB），云存储免费额度有限，先不动（handoff 有记录）
// - 依赖可注入（io 参数），逻辑可在 Node 测试里验证
// - 【批量录入】prepare / flushBatch：一节课的照片池先去重上传一次，再把 fileID 回填到
//   全班每条记录。若沿用 flushRecord 逐条补传，同一张合影会被传 45 次（云存储 + 内容
//   安全都按次计费），而且 45 条记录里存的是 45 个不同 fileID，白白吃掉容量。

const db = require('./db');
const api = require('./api');

const isCloud = p => String(p || '').indexOf('cloud://') === 0;
const isRemote = p => /^https?:/i.test(String(p || ''));

// 本地文件是否还存在（运行时才有 wx fs；本地临时路径跨会话会失效，文件已不存在）
function fsExists(p) {
  try { wx.getFileSystemManager().accessSync(p); return true; } catch (e) { return false; }
}

// 这个路径在其他设备上能不能直接显示？
// cloud:// 原生可用；真 https 地址可用；本地临时路径（wxfile:// / http://tmp / 127.0.0.1）
// 只在拍摄者本机当次会话有效——同步给家长就是死引用。家长端渲染前用它过滤。
function liveMedia(p) {
  const s = String(p || '');
  if (isCloud(s)) return true;
  if (/^https?:/i.test(s) && !/\/(tmp\/|\/tmp$)|127\.0\.0\.1|localhost/i.test(s)) return true;
  return false;
}

// 把一条记录里的本地照片全部传云端；顺手把语音也传了（体积小，费用可忽略）。
// io = { upload, uploadAudio, check, exists } 仅供测试注入。
// 返回 { ok, uploaded, dropped, kept, gone, audioOk, total }
// （kept = 上传失败暂留本地的张数，gone = 本地文件已失效被剔除的张数）
function flushRecord(rid, io) {
  const dep = io || { upload: api.uploadPhoto, uploadAudio: p => api.uploadFile(p, 'audio'), check: api.secImage,
    exists: (typeof wx !== 'undefined' && wx.getFileSystemManager) ? fsExists : null };
  const r = db.records.get(rid);
  if (!r) return Promise.resolve({ ok: false, uploaded: 0, dropped: 0, kept: 0, gone: 0, total: 0 });
  const photos = r.photos || [];
  // 视频：本地且文件还在 → 逐条传云端换 fileID（<video> 原生支持 cloud://）；
  // 失效 → 清死引用；上传失败 → 留本地下次再试。视频不过内容安全（异步审核成本高，fail-open）。
  const fixVideos = () => {
    const vids = (r.videos || []).filter(Boolean);
    if (!vids.length) return Promise.resolve([]);
    const out2 = [];
    return vids.reduce((acc, v) => acc.then(() => {
      if (isCloud(v) || isRemote(v)) { out2.push(v); return null; }
      if (dep.exists && !dep.exists(v)) { gone++; return null; }
      const up = dep.uploadVideo ? dep.uploadVideo(v) : dep.upload(v);
      return Promise.resolve(up).then(fid => {
        if (!fid) { out2.push(v); kept++; return null; }
        out2.push(fid); uploaded++; return null;
      }).catch(() => { out2.push(v); kept++; return null; });
    }), Promise.resolve()).then(() => out2.filter(Boolean));
  };
  // 语音：本地且文件还在 → 传云端换 fileID；失效 → 清掉死引用（语音小，费用可忽略）
  const fixAudio = () => {
    const a = r.audio;
    if (!a || isCloud(a)) return Promise.resolve(false);
    if (dep.exists && !dep.exists(a)) return db.records.setMedia(rid, { audio: '' }).then(() => true);
    return Promise.resolve(dep.uploadAudio ? dep.uploadAudio(a) : dep.upload(a))
      .then(fid => (fid ? db.records.setMedia(rid, { audio: fid }).then(() => true) : false))
      .catch(() => false);
  };
  if (!photos.length && !(r.videos || []).length) return fixAudio().then(audioOk => ({ ok: true, uploaded: 0, dropped: 0, kept: 0, gone: 0, audioOk, total: 0 }));
  const out = [];
  let uploaded = 0, dropped = 0, kept = 0, gone = 0;
  const chain = photos.reduce((acc, p) => acc.then(() => {
    if (!p || isCloud(p) || isRemote(p)) { out.push(p); return null; }   // 已是云端/网络地址/空槽原样保留
    if (dep.exists && !dep.exists(p)) { gone++; return null; }           // 本地文件已失效：剔除死引用
    return dep.upload(p).then(fid => {
      if (!fid) { out.push(p); kept++; return null; }          // 上传失败：留本地，下次再试
      // 内容检查挂在文件已传成功之后：fail-open 保留 fileID（照片已在云端，别误删）
      return dep.check(fid).then(sec =>
        (sec && sec.ok === false && sec.hit)
          ? (dropped++, null)                                   // 内容违规：从记录里剔除
          : (out.push(fid), uploaded++, null)
      ).catch(() => (out.push(fid), uploaded++, null));
    }).catch(() => { out.push(p); kept++; return null; });      // 上传链路异常：留本地
  }), Promise.resolve());
  return chain.then(() => {
    const next = out.filter(p => p);
    const photoChanged = next.join('|') !== photos.join('|');
    return Promise.all([fixAudio(), fixVideos()]).then(([audioOk, videos2]) => {
      const vChanged = (r.videos || []).join('|') !== videos2.join('|');
      if (photoChanged && !vChanged) db.records.attachCloud(rid, next);
      else if (photoChanged || vChanged) db.records.setMedia(rid, Object.assign(vChanged ? { videos: videos2 } : {}, photoChanged ? { photos: next } : {}));
      return { ok: true, uploaded, dropped, kept, gone, audioOk, total: next.length + videos2.length };
    });
  });
}

/* ---------- 批量录入：照片池一次上传，全班共用 ---------- */
// prepare(paths)：把一组本地路径换成云 fileID，同一路径只传一次、只过一次内容安全。
// 返回 { list, map, uploaded, dropped, kept, total }；map[原路径] = 最终可用路径
// （上传失败仍是原路径，违规图为 '' 表示要从记录里剔除）。
// 云未通 / 上传失败一律降级保留本地路径：记录先落库，首页 migrateAll 后台再补，不阻塞老师。
function prepare(paths, io) {
  const list = (Array.isArray(paths) ? paths : []).filter(p => p && String(p).trim());
  const dep = io || { upload: api.uploadPhoto, check: api.secImage };
  const on = io ? true : api.enabled();
  const pool = [];
  list.forEach(p => { if (pool.indexOf(p) < 0) pool.push(p); });
  const map = {};
  let uploaded = 0, dropped = 0, kept = 0;
  const chain = pool.reduce((acc, p) => acc.then(() => {
    if (isCloud(p)) { map[p] = p; return null; }          // 已是 fileID，原样复用
    if (!on) { map[p] = p; kept++; return null; }          // 云未通：留本地路径
    return Promise.resolve(dep.upload(p)).then(fid => {
      if (!fid) { map[p] = p; kept++; return null; }
      // 内容检查挂在上传成功之后：接口挂了 fail-open（照片已在云端，别误删）
      const check = dep.check ? dep.check(fid) : Promise.resolve(null);
      return Promise.resolve(check).then(sec =>
        (sec && sec.ok === false && sec.hit)
          ? (map[p] = '', dropped++, null)
          : (map[p] = fid, uploaded++, null)
      ).catch(() => { map[p] = fid; uploaded++; return null; });
    }).catch(() => { map[p] = p; kept++; return null; });
  }), Promise.resolve());
  return chain.then(() => ({
    ok: true,
    list: list.map(p => map[p] || '').filter(Boolean),
    map, uploaded, dropped, kept, total: pool.length
  }));
}

// flushBatch(records)：records = [{ rid, photos }]，来自 db.records.batch 的结果。
// 保存主流程不等它（老师点保存立刻返回），后台把公共照片池上传一次后逐条回填。
function flushBatch(records, io) {
  const arr = (Array.isArray(records) ? records : []).filter(x => x && x.rid && (x.photos || []).length);
  if (!arr.length) return Promise.resolve({ ok: true, uploaded: 0, dropped: 0, changed: 0 });
  const pool = [];
  arr.forEach(x => (x.photos || []).forEach(p => { if (p && pool.indexOf(p) < 0) pool.push(p); }));
  return prepare(pool, io).then(prep => {
    let changed = 0;
    arr.forEach(x => {
      const next = (x.photos || []).map(p => (p in prep.map ? prep.map[p] : p)).filter(Boolean);
      if (next.join('|') === (x.photos || []).join('|')) return;   // 全留本地，无需写库
      if (db.records.attachCloud(x.rid, next).ok) changed++;
    });
    return { ok: true, uploaded: prep.uploaded, dropped: prep.dropped, kept: prep.kept, changed };
  }).catch(() => ({ ok: false, uploaded: 0, dropped: 0, changed: 0 }));
}

let running = false;   // 防重入：onShow 可能连发，别排队传两遍
// 全库迁移：把所有还挂着本地照片的老记录逐条补传（后台静默，失败留下次）。
// 首次开启上云时把历史照片也搬上去；传完的记录不再进队列，天然幂等。
// io 注入时视为云在线（供测试；生产恒用 api.enabled() 判断）。
function migrateAll(io) {
  const on = io ? true : api.enabled();
  // 家长端只拉不传：家长本地库里的记录来自云端，本地路径必然是别的设备的死引用，
  // 上传注定失败，还可能把「剔除死引用」的结果当本地改动推回云端污染数据——整段跳过
  if (running || !on || (!io && db.auth.isParent())) return Promise.resolve({ ok: false, skipped: true });
  const todo = db.records.list()
    .filter(r => !r.removed && ((r.photos || []).some(p => p && !isCloud(p))
      || (r.videos || []).some(p => p && !isCloud(p))
      || (r.audio && !isCloud(r.audio))))
    .map(r => r.id);
  if (!todo.length) return Promise.resolve({ ok: true, uploaded: 0, records: 0 });
  running = true;
  let uploaded = 0, records = 0;
  return todo.reduce((acc, rid) => acc.then(res => {
    if (res && res.uploaded) { uploaded += res.uploaded; records++; }
    return flushRecord(rid, io);
  }), Promise.resolve(null))
    .then(res => {
      if (res && res.uploaded) { uploaded += res.uploaded; records++; }
      running = false;
      return { ok: true, uploaded, records };
    })
    .catch(() => { running = false; return { ok: false, uploaded, records }; });
}

/* ---------- 存量修复：把老师手机上已传云端的媒体「转写」回云端数据库 ---------- */
// 事故背景（2026-12-04）：记录保存时照片还是本地路径就推了云，后台补传换成 cloud:// 后
// 只写了本地库（attachCloud 走写钩子推云是后来才有的保证）——云端记录里的照片字段
// 永远是老师设备的死路径，家长端全部渲染成空白。
// 修复策略（老师/管理员端打开首页时自动跑一次，家长无感知）：
//   1. 首跑（本机无修复标记）：把所有带 cloud:// 照片的记录整体重推一遍（标脏 → sync 推云），
//      覆盖云端死路径；
//   2. 本地路径的媒体：文件还在 → 现场补传后回写；文件已失效 → 剔除死引用（不可恢复的才丢）；
//   3. 语音同理。
// 完成后打标记，之后交给 migrateAll 的常规增量即可。
function repairMedia(io) {
  if (!io && !api.syncOn()) return Promise.resolve({ ok: false, skipped: true });
  if (typeof wx === 'undefined') return Promise.resolve({ ok: false, skipped: true });
  const FLAG = 'pc_repair_v1';
  const firstRun = !wx.getStorageSync(FLAG);
  const recs = db.records.list().filter(r => !r.removed);
  const targets = recs.filter(r => {
    const hasLocal = (r.photos || []).some(p => p && !isCloud(p))
      || (r.videos || []).some(p => p && !isCloud(p))
      || (r.audio && !isCloud(r.audio));
    const hasCloudPhoto = (r.photos || []).some(isCloud);
    return hasLocal || (firstRun && hasCloudPhoto);
  });
  if (!targets.length) {
    if (firstRun) wx.setStorageSync(FLAG, 1);
    return Promise.resolve({ ok: true, healed: 0, gone: 0, repushed: firstRun ? recs.length : 0 });
  }
  const dep = io || { upload: api.uploadPhoto, uploadAudio: p => api.uploadFile(p, 'audio'),
    uploadVideo: p => api.uploadFile(p, 'video'), check: api.secImage, exists: fsExists };
  let healed = 0, goneN = 0, uploadedN = 0;
  return targets.reduce((acc, r) => acc.then(() => {
    const jobs = (r.photos || []).map(p => {
      if (!p || isCloud(p)) return Promise.resolve(p);
      if (dep.exists && !dep.exists(p)) { goneN++; return Promise.resolve(''); }   // 源文件没了：死引用剔除
      return Promise.resolve(dep.upload(p))
        .then(fid => { if (!fid) return p; uploadedN++; return dep.check(fid).then(sec =>
          (sec && sec.ok === false && sec.hit) ? (goneN++, '') : (healed++, fid)).catch(() => (healed++, fid)); })
        .catch(() => p);   // 链路异常：保留原路径，下次再试
    });
    const audioJob = r.audio && !isCloud(r.audio)
      ? Promise.resolve(dep.exists && !dep.exists(r.audio) ? '' : (dep.uploadAudio ? dep.uploadAudio(r.audio) : dep.upload(r.audio)))
        .then(fid => { if (fid) healed++; return fid || ''; }).catch(() => r.audio)
      : Promise.resolve(undefined);
    // 视频：本地且文件还在 → 补传回写；失效 → 剔除死引用（源文件在用户目录，历史视频基本都在）
    const videoJobs = (r.videos || []).map(v => {
      if (!v || isCloud(v)) return Promise.resolve(v);
      if (dep.exists && !dep.exists(v)) { goneN++; return Promise.resolve(''); }
      const up = dep.uploadVideo ? dep.uploadVideo(v) : dep.upload(v);
      return Promise.resolve(up).then(fid => { if (fid) healed++; return fid || v; }).catch(() => v);
    });
    return Promise.all(jobs).then(photos2 => Promise.all(videoJobs).then(videos2 =>
      audioJob.then(audio2 => {
        const patch = {};
        if (photos2.join('|') !== (r.photos || []).join('|')) patch.photos = photos2.filter(Boolean);
        if (videos2.join('|') !== (r.videos || []).join('|')) patch.videos = videos2.filter(Boolean);
        if (audio2 !== undefined && audio2 !== r.audio) patch.audio = audio2;
        if (Object.keys(patch).length) db.records.setMedia(r.id, patch);   // 落盘即标脏 → sync 自动推云
      })));
  }), Promise.resolve()).then(() => {
    if (firstRun) {
      // 首跑整体把 records 集合标脏推一遍：云端库里凡是还挂着死路径的记录（哪怕本机早已换成
      // cloud://、无本地改动）也被覆盖成干净数据。snapshot 按集合整体打包，代价是文本小文档，可接受。
      db.sync.markDirty('records');
      wx.setStorageSync(FLAG, 1);
    }
    return { ok: true, healed, gone: goneN, uploaded: uploadedN, repushed: firstRun ? recs.length : 0 };
  }).catch(() => ({ ok: false, healed, gone: goneN }));
}

module.exports = { flushRecord, prepare, flushBatch, migrateAll, repairMedia, isCloud, liveMedia };
