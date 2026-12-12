// verify_orient.js —— 照片方向拍平守卫
//   1. orientation 映射：up 不处理；right/left 等 90° 翻转宽高互换
//   2. flatten 成功：方向被烧进像素，返回新导出的路径
//   3. 任何一环失败（info / canvas / export）= 回原路径，绝不阻塞上传
//   4. 上传链路确实接了拍平（api.uploadPhoto 源码断言）
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const ROOT = path.join(__dirname, '..');
// orient 在真机靠 wx.getImageInfo/createOffscreenCanvas 判定可用性；测试注入 io 时用最小桩通过门槛
global.wx = global.wx || { getImageInfo() {}, createOffscreenCanvas() {} };
const orient = require('../utils/orient');

const tests = [];
const t = (name, fn) => tests.push([name, fn]);

// 假 canvas：记录 drawImage 时的变换与尺寸
function fakeIo(orientation, opts) {
  const o = opts || {};
  const calls = { canvas: [], draw: null, rotate: null };
  return {
    calls,
    info: () => o.infoFail ? Promise.reject(new Error('info fail')) : Promise.resolve({ width: 4032, height: 3024, orientation }),
    canvas: (w, h) => {
      calls.canvas.push([w, h]);
      if (o.canvasFail) throw new Error('canvas fail');
      return {
        getContext: () => ({
          save() {}, translate() {}, scale() {}, restore() {},
          rotate(r) { calls.rotate = r; },
          drawImage(img, x, y, dw, dh) { calls.draw = { x, y, dw, dh }; }
        }),
        createImage: () => ({
          set src(v) { this._src = v; setTimeout(() => this.onload && this.onload(), 0); },
          get src() { return this._src; }
        })
      };
    },
    export: () => o.exportFail ? Promise.reject(new Error('export fail')) : Promise.resolve('/tmp/flat.jpg')
  };
}

t('ORIENT_MAP：up=0°，right=90°，left=270°，镜像单独标记', () => {
  assert.deepStrictEqual(orient.ORIENT_MAP.up, { deg: 0, mirror: false });
  assert.deepStrictEqual(orient.ORIENT_MAP.right, { deg: 90, mirror: false });
  assert.deepStrictEqual(orient.ORIENT_MAP.left, { deg: 270, mirror: false });
  assert.deepStrictEqual(orient.ORIENT_MAP['left-mirrored'], { deg: 90, mirror: true });
  assert.strictEqual(orient.needsFix('up'), false);
  assert.strictEqual(orient.needsFix('right'), true);
  assert.strictEqual(orient.needsFix(''), false);
});

t('flatten：up 方向不重绘，直接返回原路径', async () => {
  const io = fakeIo('up');
  const out = await orient.flatten('wxfile://a.jpg', io);
  assert.strictEqual(out, 'wxfile://a.jpg');
  assert.strictEqual(io.calls.canvas.length, 0);
});

t('flatten：right(90°) 成功重绘，宽高互换，返回新路径', async () => {
  const io = fakeIo('right');
  const out = await orient.flatten('wxfile://a.jpg', io);
  assert.strictEqual(out, '/tmp/flat.jpg');
  assert.deepStrictEqual(io.calls.canvas[0], [3024, 4032], '90° 旋转后宽高应互换');
  assert.ok(Math.abs(io.calls.rotate - Math.PI / 2) < 1e-9, '应顺时针转 90°');
  assert.deepStrictEqual(io.calls.draw, { x: -2016, y: -1512, dw: 4032, dh: 3024 });
});

t('flatten：left(270°) 同样宽高互换', async () => {
  const io = fakeIo('left');
  await orient.flatten('wxfile://a.jpg', io);
  assert.deepStrictEqual(io.calls.canvas[0], [3024, 4032]);
});

t('flatten：getImageInfo 失败 → 回原路径（不阻塞）', async () => {
  const out = await orient.flatten('wxfile://a.jpg', fakeIo('right', { infoFail: true }));
  assert.strictEqual(out, 'wxfile://a.jpg');
});

t('flatten：canvas 创建失败 → 回原路径', async () => {
  const out = await orient.flatten('wxfile://a.jpg', fakeIo('right', { canvasFail: true }));
  assert.strictEqual(out, 'wxfile://a.jpg');
});

t('flatten：canvas 导出失败 → 回原路径', async () => {
  const out = await orient.flatten('wxfile://a.jpg', fakeIo('right', { exportFail: true }));
  assert.strictEqual(out, 'wxfile://a.jpg');
});

t('flatten：未知 orientation 不处理（fail-open）', async () => {
  const io = fakeIo('weird-value');
  const out = await orient.flatten('wxfile://a.jpg', io);
  assert.strictEqual(out, 'wxfile://a.jpg');
  assert.strictEqual(io.calls.canvas.length, 0);
});

t('上传链路：api.uploadPhoto 必须在上传前调用 orient.flatten', () => {
  const src = fs.readFileSync(path.join(ROOT, 'utils/api.js'), 'utf8');
  assert.ok(/require\(['"]\.\/orient['"]\)/.test(src), 'api.js 必须引入 orient');
  const fn = src.slice(src.indexOf('function uploadPhoto'));
  const body = fn.slice(0, fn.indexOf('\nfunction '));
  assert.ok(body.indexOf('orient.flatten') > -1, 'uploadPhoto 必须先拍平再上传');
  assert.ok(body.indexOf('filePath: flat') > -1, '上传必须用拍平后的路径');
});

(async () => {
  let fail = 0;
  for (const [name, fn] of tests) {
    try { await fn(); console.log('  ✔ ' + name); }
    catch (e) { fail++; console.log('  ✘ ' + name + ': ' + e.message); }
  }
  console.log(fail ? ('有 ' + fail + ' 项失败') : ('全部 ' + tests.length + ' 项通过'));
  process.exit(fail ? 1 : 0);
})();
