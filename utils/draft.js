// utils/draft.js —— 录入草稿保护（批量页 / 单条录入页共用一份基建）
//
// 为什么单独一个文件：页面不许直接碰本地存储（架构守卫会红），
// 而"录到一半退出/来电话"的半成品又不属于任何数据实体，塞进 db 会污染业务模型。
// 草稿按班级分开存，保存成功后由页面显式 clear。
// kind：批量页与单条录入页的草稿结构完全不同，必须分桶。
// sub（仅 rec 桶）：单条录入的草稿再按学生分槽 —— 周老师实测（2026-11-29）：
// 老师逐个学生拍照录入，单槽草稿会让"录 B 时弹恢复 A、丢弃则 A 全丢、恢复则串学生"，
// 分槽后录谁就存谁的槽，互不干扰。批量页沿用默认无 sub。
const KEY = (id, kind, sub) => {
  const n = Number(id);
  const k = kind === 'rec' ? 'rec' : 'batch';
  const s = (sub === undefined || sub === null) ? '' : '_' + (Number(sub) || 0);
  return 'chengguo_draft_v1_' + k + '_' + (isFinite(n) ? n : 0) + s;
};

function get(clsId, kind, sub) {
  try { return wx.getStorageSync(KEY(clsId, kind, sub)) || null; } catch (e) { return null; }
}
function set(clsId, data, kind, sub) {
  try { wx.setStorageSync(KEY(clsId, kind, sub), data); } catch (e) { /* 存不下就算了，草稿丢了不致命 */ }
}
function clear(clsId, kind, sub) {
  try { wx.removeStorageSync(KEY(clsId, kind, sub)); } catch (e) { /* 同上 */ }
}
// 某个班 rec 桶里有哪些学生有草稿（班级页「有草稿」角标的取数点）。
// 存储枚举失败（mock 环境等）返回空数组：宁可角标不显示，也不能把页面卡住。
function recSids(clsId) {
  try {
    const prefix = 'chengguo_draft_v1_rec_' + (Number(clsId) || 0) + '_';
    return (wx.getStorageInfoSync().keys || [])
      .filter(k => k.indexOf(prefix) === 0)
      .map(k => Number(k.slice(prefix.length)) || 0)
      .filter(n => n > 0);
  } catch (e) { return []; }
}

module.exports = { get, set, clear, recSids };
