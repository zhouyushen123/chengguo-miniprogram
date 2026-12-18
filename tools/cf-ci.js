// tools/cf-ci.js —— 走 miniprogram-ci HTTP API 部署云函数（不依赖开发者工具 CLI）
//
// 背景：开发者工具 CLI 启动要读注册表（reg.exe），在部分安全策略下被拦；
// CI 通道只用代码上传密钥（private.key），完全绕开 IDE。
//
// 前置（一次性，mp.weixin.qq.com → 开发管理 → 开发设置）：
//   1. 生成「小程序代码上传密钥」，保存为根目录 private.key（已在 .gitignore）
//   2. 关闭 IP 白名单
//
// 用法：
//   node tools/cf-ci.js syncv2          部署指定函数（可多个，串行）
//   node tools/cf-ci.js                 部署全部本地云函数
//   node tools/cf-ci.js --env <id>      指定云环境（默认取 utils/api.js 的 CLOUD_ENV）
const ci = require('miniprogram-ci');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const CF_DIR = path.join(ROOT, 'cloudfunctions');

// 云环境：--env 覆盖 > utils/api.js 里的 CLOUD_ENV
const argv = process.argv.slice(2);
let ENV = '';
{
  const src = fs.readFileSync(path.join(ROOT, 'utils/api.js'), 'utf8');
  const m = src.match(/CLOUD_ENV\s*[:=]\s*['"]([^'"]+)['"]/);
  ENV = m ? m[1] : '';
}
const ei = argv.indexOf('--env');
if (ei > -1 && argv[ei + 1]) { ENV = argv[ei + 1]; argv.splice(ei, 2); }

const KEY = path.join(ROOT, 'private.key');
if (!fs.existsSync(KEY)) {
  console.error('✘ 找不到 private.key（仓库根目录）。见 tools/cf-ci.js 头部注释的前置步骤。');
  process.exit(1);
}

function localFns() {
  return fs.readdirSync(CF_DIR)
    .filter(n => fs.existsSync(path.join(CF_DIR, n, 'package.json')) || fs.existsSync(path.join(CF_DIR, n, 'index.js')))
    .sort();
}

const names = argv.length ? argv : localFns();
if (!ENV) { console.error('✘ 未找到云环境 ID（--env 或 utils/api.js 的 CLOUD_ENV）'); process.exit(1); }

const project = new ci.Project({
  appid: require(path.join(ROOT, 'project.config.json')).appid || process.env.MP_APPID,
  type: 'miniProgram',
  projectPath: ROOT,
  privateKeyPath: KEY,
  ignores: ['node_modules/**/*']
});

(async () => {
  console.log('云环境：' + ENV + '；待部署：' + names.join(', '));
  let fail = 0;
  for (let i = 0; i < names.length; i++) {
    const name = names[i];
    const p = path.join(CF_DIR, name);
    if (!fs.existsSync(p)) { console.error(`[${i + 1}/${names.length}] ${name} ✘ 本地无此目录`); fail++; continue; }
    try {
      await ci.cloud.uploadFunction({
        project,
        env: ENV,
        name,
        path: p,
        remoteNpmInstall: true   // 云端装依赖，本地不用 npm
      });
      console.log(`[${i + 1}/${names.length}] ${name} ✔`);
    } catch (e) {
      console.error(`[${i + 1}/${names.length}] ${name} ✘ ${e.message}`);
      fail++;
    }
  }
  if (fail) { console.error(`✘ ${fail} 个失败`); process.exit(1); }
  console.log('✔ 全部部署完成');
})();
