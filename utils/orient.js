// utils/orient.js —— 照片方向拍平（上传前把 EXIF 方向烧进像素）
//
// 【为什么必须有这层】
// 手机竖着拍的照片，文件里是横躺的像素 + 一个「旋转 90°」的 EXIF 标记。
// 本地 <image> 会按标记摆正，所以老师拍的时候看着是正的；但传到云存储后，
// 家长端用 cloud:// fileID 渲染时这个标记丢了，照片就整张横躺着显示。
// 修法：上传前用离屏 canvas 按方向重绘一次，导出的新图是「物理摆正」的像素，
// 再不带方向标记，任何设备显示都正。
//
// 【绝不阻塞上传】
// 这一步是增强，不是必经：getImageInfo / canvas / 导出 任何一环失败，
// 一律返回原路径继续上传——最坏结果只是照片仍横躺，绝不会少照片或传不上去。
//
// 【依赖可注入】io 参数供 Node 守卫测试用；生产直接用 wx 的离屏 canvas。

// EXIF orientation → { deg: 顺时针旋转角度, mirror: 是否水平镜像 }
// key 用 wx.getImageInfo 返回的字符串值（与 EXIF 数字一一对应）
const ORIENT_MAP = {
  up: { deg: 0, mirror: false },                    // 1
  'up-mirrored': { deg: 0, mirror: true },          // 2
  down: { deg: 180, mirror: false },                // 3
  'down-mirrored': { deg: 180, mirror: true },      // 4
  'left-mirrored': { deg: 90, mirror: true },       // 5
  right: { deg: 90, mirror: false },                // 6  竖拍横躺的常见值
  'right-mirrored': { deg: 270, mirror: true },     // 7
  left: { deg: 270, mirror: false }                 // 8
};

const needsFix = o => {
  const m = ORIENT_MAP[String(o || '').toLowerCase()];
  return !!(m && (m.deg || m.mirror));
};

// 生产 io：wx.getImageInfo + 离屏 2d canvas
const liveIo = {
  info: p => new Promise((resolve, reject) => {
    wx.getImageInfo({ src: p, success: resolve, fail: reject });
  }),
  canvas: (w, h) => wx.createOffscreenCanvas({ type: '2d', width: w, height: h }),
  export: c => new Promise((resolve, reject) => {
    wx.canvasToTempFilePath({ canvas: c, fileType: 'jpg', quality: 0.9, success: r => resolve(r.tempFilePath), fail: reject });
  })
};

// 把一张图按方向重绘到离屏 canvas，导出新的临时路径
function redraw(src, info, io) {
  const m = ORIENT_MAP[String(info.orientation || '').toLowerCase()];
  const w = Number(info.width) || 0, h = Number(info.height) || 0;
  if (!m || !w || !h) return Promise.resolve('');
  const swap = m.deg === 90 || m.deg === 270;
  const cw = swap ? h : w, ch = swap ? w : h;
  return Promise.resolve().then(() => io.canvas(cw, ch)).then(c => {
    const ctx = c.getContext('2d');
    const img = c.createImage();
    if (!ctx || !img) return '';
    return new Promise((resolve, reject) => {
      img.onload = () => resolve(img);
      img.onerror = () => reject(new Error('img load fail'));
      img.src = src;
    }).then(image => {
      ctx.save();
      ctx.translate(cw / 2, ch / 2);
      ctx.rotate(m.deg * Math.PI / 180);
      if (m.mirror) ctx.scale(-1, 1);
      ctx.drawImage(image, -w / 2, -h / 2, w, h);
      ctx.restore();
      return io.export(c);
    });
  });
}

// 入口：返回 Promise<路径>。成功返回摆正后的新路径，任何失败返回原路径。
function flatten(src, io) {
  const dep = io || liveIo;
  const s = String(src || '');
  if (!s || typeof wx === 'undefined' || !wx.getImageInfo || !wx.createOffscreenCanvas) return Promise.resolve(src);
  return Promise.resolve()
    .then(() => dep.info(s))
    .then(info => {
      if (!info || !needsFix(info.orientation)) return '';
      return redraw(s, info, dep).catch(() => '');
    })
    .catch(() => '')
    .then(out => out || src);
}

// 老师手动旋转：把图按 deg 顺时针重绘导出新图（90/180/270）。
// 同样「只增强不阻断」：任何失败返回原路径，最坏是没转成，绝不会丢照片。
function rotate(src, deg, io) {
  const dep = io || liveIo;
  const s = String(src || '');
  const d = Number(deg) || 0;
  const norm = ((d % 360) + 360) % 360;
  if (!s || [90, 180, 270].indexOf(norm) < 0) return Promise.resolve(src);
  if (!io && (typeof wx === 'undefined' || !wx.createOffscreenCanvas)) return Promise.resolve(src);
  return Promise.resolve()
    .then(() => dep.info(s))
    .then(info => {
      const w = Number(info && info.width) || 0, h = Number(info && info.height) || 0;
      if (!w || !h) return '';
      const swap = norm === 90 || norm === 270;
      const cw = swap ? h : w, ch = swap ? w : h;
      return Promise.resolve(dep.canvas(cw, ch)).then(c => {
        const ctx = c.getContext('2d');
        const img = c.createImage();
        if (!ctx || !img) return '';
        return new Promise((resolve, reject) => {
          img.onload = () => resolve(img);
          img.onerror = () => reject(new Error('img load fail'));
          img.src = s;
        }).then(image => {
          ctx.save();
          ctx.translate(cw / 2, ch / 2);
          ctx.rotate(norm * Math.PI / 180);
          ctx.drawImage(image, -w / 2, -h / 2, w, h);
          ctx.restore();
          return dep.export(c);
        });
      }).catch(() => '');
    })
    .catch(() => '')
    .then(out => out || s);
}

module.exports = { flatten, needsFix, redraw, rotate, ORIENT_MAP };
