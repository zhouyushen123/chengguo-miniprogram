// utils/quota.js —— 云存储用量台账（本地估算）
//
// 【为什么存在】照片/语音全量上云后，空间是要花钱的资源（基础套餐 2GB，超出按量计费）。
// 小程序端拿不到云开发官方的精确配额数字（那要管理员密钥走腾讯云 API），所以做
// 「本地台账估算 + 分级提醒」：每次上传成功把文件大小记入台账，用量逼近套餐上限时
// 提前提醒负责人扩容，避免存储满了照片传不上去、家长端又见空白。
//
// 【精度说明】台账记在本机（多老师机构各自记自己传的部分，合并偏低估）；
// 已删记录的云端文件不扣减（偏高估）。两个方向都有误差，但对"该不该扩容"的判断够用——
// 宁可提前提醒，不要等满了才发现。扩容套餐后改 CAP 即可。
//
// 用量分级：≥75% 黄条提示；≥90% 弹窗提醒 + 上传预检拦截（新文件留本地，
// 空间恢复后 migrateAll 自动补传；本轮会话内的照片不会丢）。

const KEY = 'cg_quota_ledger_v1';
const DAY_KEY = 'cg_quota_warn_day_v1';
// 基础套餐容量 2GB（存储+数据库共用，此处只管存储侧）。扩容后改这一个数。
const CAP = 2 * 1024 * 1024 * 1024;
const WARN = 0.75;
const DANGER = 0.9;

function ledger() {
  try { return wx.getStorageSync(KEY) || {}; } catch (e) { return {}; }
}
function saveLedger(l) {
  try { wx.setStorageSync(KEY, l); } catch (e) { /* 记不了账就算了，提醒缺一笔无碍 */ }
}

// 记一笔（fileID → 字节数，同 fileID 覆盖，天然去重）
function account(fileID, bytes) {
  if (!fileID || !bytes) return;
  const l = ledger();
  l[fileID] = bytes;
  saveLedger(l);
}

// 本地文件字节数（statSync 返回 Stats 对象或直接数值，兼容两种）
function fileSize(p) {
  try {
    const st = wx.getFileSystemManager().statSync(p);
    return (st && st.stats ? st.stats.size : st.size) || 0;
  } catch (e) { return 0; }
}

// 包一层上传：等 fileID 回来后按本地文件大小落账。
// 上传方只需把原来的 upload(filePath) 换成 accountUpload(filePath, upload(filePath))。
function accountUpload(filePath, uploadPromise) {
  const size = fileSize(filePath);
  return Promise.resolve(uploadPromise).then(fid => {
    if (fid) account(fid, size);
    return fid;
  });
}

function used() {
  const l = ledger();
  let n = 0;
  for (const k in l) n += l[k] || 0;
  return n;
}
function ratio() { return used() / CAP; }
// 0=正常 1=警示(≥75%) 2=告急(≥90%)
function level() {
  const r = ratio();
  return r >= DANGER ? 2 : (r >= WARN ? 1 : 0);
}
function status() {
  return { used: used(), cap: CAP, ratio: ratio(), level: level() };
}
// 人话用量：约 1.2GB / 2GB（≥512MB 就用 GB，避免出现 1940MB 这种数字）
function text() {
  const u = used();
  const GB = 1024 * 1024 * 1024;
  const fmt = n => (n >= 512 * 1024 * 1024 ? (n / GB).toFixed(1) + 'GB'
    : n >= 1024 * 1024 ? Math.round(n / (1024 * 1024)) + 'MB' : Math.round(n / 1024) + 'KB');
  return '云端已用约 ' + fmt(u) + ' / ' + (CAP / GB) + 'GB';
}

// 上传预检：≥90% 时停止接收新上传（返回 false），文件留本地等扩容后自动补传
function canUpload() { return level() < 2; }

// ≥90% 弹窗：每天最多弹一次，不反复打扰
function maybeAlert() {
  if (level() < 2) return;
  try {
    const d = new Date();
    const day = d.getFullYear() + '-' + (d.getMonth() + 1) + '-' + d.getDate();
    if (wx.getStorageSync(DAY_KEY) === day) return;
    wx.setStorageSync(DAY_KEY, day);
  } catch (e) { return; }
  wx.showModal({
    title: '云存储即将用满',
    content: '云端空间已用到 90% 以上，新照片会先存在手机本地、暂不上云。请尽快在云开发控制台扩容套餐，扩容后打开小程序会自动补传。',
    showCancel: false,
    confirmText: '知道了'
  });
}

module.exports = { CAP, WARN, DANGER, account, accountUpload, fileSize, used, ratio, level, status, text, canUpload, maybeAlert };
