// tests/verify_layout.js —— 管理页左右对齐基线：所有内容外框统一 24rpx
//
// 真机 2026-11-07 截图：人员页签「全部 / 老师 / 家长」筛选胶囊和下面那行说明文字
// 贴着屏幕左边（0 / 4rpx），而顶部页签、成员卡片、底部双按钮都是 24rpx，
// 看起来像整块内容歪了。这套断言钉死统一基线，并防止以后新增元素再次裸奔。
const fs = require('fs');
const path = require('path');
const assert = require('assert');

const ROOT = path.join(__dirname, '..');
const read = p => fs.readFileSync(path.join(ROOT, p), 'utf8');
let pass = 0;
const ok = (name, fn) => { fn(); pass++; console.log('  ✓ ' + name); };

const WXML = read('pages/mgr/mgr.wxml');
const WXSS = read('pages/mgr/mgr.wxss');
const APP = read('app.wxss');

// 把 wxml 里的 <view> 解析成带父节点的树，用来判断「谁在卡片里、谁贴在页面上」
function viewTree(src) {
  const clean = src.replace(/<!--[\s\S]*?-->/g, '');
  const re = /<(\/?)view\b[^>]*>/g;
  const stack = [], nodes = [];
  let m;
  while ((m = re.exec(clean))) {
    if (m[1] === '/') { stack.pop(); continue; }
    const node = { tag: m[0], parent: stack[stack.length - 1] || null };
    nodes.push(node);
    if (!/\/>$/.test(node.tag)) stack.push(node);
  }
  return nodes;
}
const nodes = viewTree(WXML);
const wrapNodes = nodes.filter(n => /class="wrap/.test(n.tag));
const topOfWrap = nodes.filter(n => wrapNodes.some(w => n.parent === w));
const ancestors = n => { const a = []; for (let p = n.parent; p; p = p.parent) a.push(p); return a; };

console.log('\n【统一基线：页签 / 卡片 / 底部按钮都是 24rpx】');
ok('.pagepad 只设左右 24rpx，不覆盖元素自己的上下间距', () => {
  const m = WXSS.match(/\.pagepad\s*\{([^}]*)\}/);
  assert.ok(m, 'mgr.wxss 里要有 .pagepad 定义');
  assert.ok(/margin-left:\s*24rpx/.test(m[1]));
  assert.ok(/margin-right:\s*24rpx/.test(m[1]));
  assert.ok(!/\bmargin\s*:/.test(m[1]), '不许写 margin 简写（会冲掉元素自己的上下间距）');
});
ok('页签 / 卡片 / 底部固定栏的左右边距都是 24rpx', () => {
  assert.ok(/\.tabs\s*\{[^}]*margin:\s*20rpx 24rpx 24rpx/.test(WXSS));
  assert.ok(/\.card\s*\{[^}]*margin:\s*0 24rpx 24rpx/.test(APP));
  assert.ok(/\.stufab\s*\{[\s\S]{0,160}padding:\s*16rpx 24rpx/.test(WXSS));
  assert.ok(/\.clsfab\s*\{[\s\S]{0,160}padding:\s*16rpx 24rpx/.test(WXSS));
});

console.log('\n【人员页签：筛选按钮与说明文字不再贴边】');
ok('「全部 / 老师 / 家长」筛选胶囊带 pagepad', () => {
  const n = nodes.find(x => /class="gswitch/.test(x.tag) && /pagepad/.test(x.tag));
  assert.ok(n, '筛选胶囊要用 .pagepad');
  assert.ok(wrapNodes.some(w => n.parent === w), '它确实直接挂在页面容器上（不是卡片里）');
});
ok('说明文字带 pagepad，且不再用 4rpx 的贴边 margin', () => {
  assert.ok(/老师只能看到并录入自己负责班级的成果/.test(WXML));
  const line = WXML.split('\n').find(l => /老师只能看到并录入自己负责班级的成果/.test(l));
  assert.ok(/class="mi pagepad"/.test(line));
  assert.ok(/style="margin-top:16rpx"/.test(line), '只写 margin-top，别用 margin 简写把左右冲掉');
  assert.ok(!/margin:\s*16rpx 4rpx 0/.test(WXML), '旧的 4rpx 贴边写法不许回来');
});
ok('机构页保存按钮也按同一基线对齐（只留上下间距）', () => {
  const line = WXML.split('\n').find(l => /保存机构资料/.test(l));
  assert.ok(/class="btn orgsave pagepad"/.test(line));
  assert.ok(/\.orgsave\s*\{[^}]*margin-top:\s*28rpx[^}]*margin-bottom:\s*44rpx/.test(WXSS));
});

console.log('\n【守卫：以后新增元素不许再裸奔】');
ok('五个页签的顶层元素，要么自带内边距，要么必须带 pagepad', () => {
  assert.strictEqual(wrapNodes.length, 5, '机构 / 班级 / 课程 / 学生 / 人员');
  const selfPadded = /class="[^"]*(card|empty|stufilter|mask|sheet)/;
  const bare = topOfWrap.filter(n => !selfPadded.test(n.tag) && !/pagepad/.test(n.tag));
  assert.strictEqual(bare.length, 0, '贴边元素：' + bare.map(n => n.tag.slice(0, 80)).join(' | '));
});
ok('选择班级的多选 chips 都在卡片 / 弹层里，与上方标题共用内边距', () => {
  const keys = ['courseClsChips', 'crsBind.chips', 'userClsChips'];
  for (const k of keys) {
    const n = nodes.find(x => x.tag.indexOf(k) > -1);
    assert.ok(n, '要能找到 ' + k + ' 的 chips');
    const chain = [n].concat(ancestors(n)).map(x => x.tag).join(' ');
    assert.ok(/class="card|class="sheet/.test(chain), k + ' 必须落在 .card / .sheet 内：' + chain.slice(0, 120));
  }
});

console.log('\n【学生筛选行：入学 / 男·女 / 搜索框同一条水平线】');
// 真机 14:09：搜索框比左边两个胶囊矮，文字基线也不齐；麦克风圆钮还顶出输入框上下边。
const block = (label, re) => {
  const m = WXSS.match(re);
  assert.ok(m, '要有 ' + label + ' 的样式规则');
  return m[1];
};
const heightOf = b => {
  const m = b.match(/height:\s*(\d+)rpx/);
  assert.ok(m, '规则里要显式写 height（不能靠默认行高碰运气）');
  return +m[1];
};
const box = block('.sfrow2 .pkbox', /\.sfrow2 \.pkbox\s*\{([^}]*)\}/);
const seg = block('.sfrow2 .gswitch', /\.sfrow2 \.gswitch\s*\{([^}]*)\}/);
const inp = block('.sfrow2 .sfin', /\.sfrow2 \.sfin\s*\{([^}]*)\}/);
// 麦克风沿用 app.wxss 的全站 .vin .vmic 规格（68rpx 热区），筛选行不许另写一套缩小它
const mic = (() => {
  const m = APP.match(/\.vin \.vmic\s*\{([^}]*)\}/);
  assert.ok(m, '要能找到全站麦克风尺寸规则');
  return m[1];
})();
ok('三个控件显式等高，且不低于 64rpx', () => {
  const hs = [heightOf(box), heightOf(seg), heightOf(inp)];
  assert.strictEqual(hs[0], hs[1]);
  assert.strictEqual(hs[1], hs[2]);
  assert.ok(hs[0] >= 64, '太矮会跟左边胶囊错开：' + hs[0] + 'rpx');
});
ok('内容垂直居中：上下 padding 归零，input 的 line-height 扣掉边框', () => {
  for (const b of [box, seg, inp]) {
    assert.ok(/padding-top:\s*0/.test(b) && /padding-bottom:\s*0/.test(b));
  }
  const lh = inp.match(/line-height:\s*(\d+)rpx/);
  assert.ok(lh && +lh[1] === heightOf(inp) - 4, 'line-height 要等于内容区高度');
  assert.ok(/align-items:\s*center/.test(box));
  assert.ok(/align-items:\s*stretch/.test(seg), '男 / 女 两段要撑满胶囊，选中底色才不变矮');
  const opt = block('.sfrow2 .gswitch .gopt', /\.sfrow2 \.gswitch \.gopt\s*\{([^}]*)\}/);
  assert.ok(/display:\s*flex/.test(opt) && /align-items:\s*center/.test(opt));
});
ok('麦克风保持全站 68rpx 热区，输入框长到与它等高、不再顶出上下边', () => {
  const pad = mic.match(/padding:\s*(\d+)rpx/);
  assert.ok(pad, '要有 padding 撑触摸区');
  const total = heightOf(mic) + 2 * (+pad[1]);
  assert.strictEqual(total, 68, '全站麦克风触摸区是 68rpx，别在筛选行偷偷缩小');
  assert.strictEqual(total, heightOf(inp), '圆钮与输入框等高才在同一条水平线上');
  const mt = mic.match(/margin-top:\s*-(\d+)rpx/);
  assert.ok(mt && +mt[1] === total / 2, 'top:50% 时 margin-top 要是圆钮半高才居中');
  assert.ok(!/\.sfsearch \.vmic\s*\{/.test(WXSS), '筛选行不许另写一套尺寸覆盖麦克风');
  assert.ok(/\.sfrow2 \.vin \.vmic\s*\{[^}]*right:\s*0/.test(WXSS), '筛选行语音钮贴右边缘，不留空白');
  const home = fs.readFileSync(path.join(ROOT, 'pages/index/index.wxss'), 'utf8');
  assert.ok(/\.hgc\.searchcell \.smic:last-child\s*\{[^}]*margin-right:\s*-28rpx/.test(home),
    '首页搜索框语音钮贴右边缘，不留空白');
  assert.ok(/\.crsdesc\s*\{[^}]*box-sizing:\s*border-box/.test(WXSS),
    '课程介绍框要 border-box，否则 padding 会把右边缘挤出抽屉');
  assert.ok(/\.sheet \.vin \.vmic\s*\{[^}]*right:\s*20rpx/.test(WXSS),
    '抽屉内语音钮留出右内边距，不贴输入框圆角');
});

ok('批量录入课次行按内容分配宽度，课次选项不折行', () => {
  const bw = fs.readFileSync(path.join(ROOT, 'pkg-low/batch/batch.wxss'), 'utf8');
  assert.ok(/\.bkcell-sess\s*\{[^}]*flex:\s*1\.5/.test(bw), '归入课次要更宽');
  assert.ok(/\.bkcell-time\s*\{[^}]*flex:\s*0\.7/.test(bw), '上课时刻可收窄');
  assert.ok(/\.bkpick\s*\{[^}]*white-space:\s*nowrap/.test(bw), '课次/日期/时刻一律单行');
});

console.log('\n【全站输入控件两档标准：表单 88rpx / 行内 68rpx】');
ok('app.wxss 只留一处表单基准与一处行内基准', () => {
  const form = APP.match(/\.input,\s*\.pickerbox\s*\{([^}]*)\}/);
  assert.ok(form, 'app.wxss 要有 .input, .pickerbox 基准');
  for (const re of [/box-sizing:\s*border-box/, /height:\s*88rpx/, /line-height:\s*84rpx/, /padding:\s*0 26rpx/]) {
    assert.ok(re.test(form[1]), '表单基准缺 ' + re);
  }
  const row = APP.match(/\.rowin,\s*\.rowpk\s*\{([^}]*)\}/);
  assert.ok(row && /height:\s*68rpx/.test(row[1]) && /line-height:\s*64rpx/.test(row[1]),
    'app.wxss 要有 .rowin, .rowpk 的 68rpx 行内基准');
});
ok('全站页面不私设表单/行内控件的高度，一律走 88 / 68 两档', () => {
  const formSel = /(?:^|,|\s)\.(?:input|pickerbox|inp|acct-in|fmode|sessedit)\b/;
  const rowSel = /(?:^|,|\s)\.(?:pkbox|sfin|stusearch|noteinput|clsexp-input|hgc\.searchcell)\b/;
  const exempt = /codein|sess-in|crstext|crsdesc|noteta|fbin|lsnta|notearea|vmic|smic|xico|field-err/;
  const files = [];
  (function walk(d) {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) { if (e.name !== 'miniprogram_npm') walk(p); }
      else if (e.name.endsWith('.wxss')) files.push(p);
    }
  })(ROOT);
  for (const f of files) {
    const s = fs.readFileSync(f, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
    const re = /([^{}]+)\{([^{}]*)\}/g;
    let m;
    while ((m = re.exec(s))) {
      const sel = m[1].trim().replace(/\s+/g, ' ');
      const body = m[2];
      const h = body.match(/(?:^|;)\s*(?:min-|max-)?height:\s*(\d+)rpx/);
      if (!h || exempt.test(sel)) continue;
      const rel = path.relative(ROOT, f).replace(/\\/g, '/');
      if (formSel.test(sel)) {
        assert.strictEqual(+h[1], 88, rel + ' ' + sel + ' 表单行应为 88rpx，实际 ' + h[1] + 'rpx');
      } else if (rowSel.test(sel)) {
        assert.strictEqual(+h[1], 68, rel + ' ' + sel + ' 行内筛选应为 68rpx，实际 ' + h[1] + 'rpx');
      }
    }
  }
});
ok('豁免项有据可查：邀请码大字框 110rpx、课次下划线数字框、多行 textarea', () => {
  const join = fs.readFileSync(path.join(ROOT, 'pages/join/join.wxss'), 'utf8');
  assert.ok(/\.codein\s*\{[^}]*height:\s*110rpx/.test(join), '邀请码大字框单独保留 110rpx');
  assert.ok(/\.sess-in\s*\{[^}]*border-bottom/.test(fs.readFileSync(path.join(ROOT, 'pages/record/record.wxss'), 'utf8')),
    '课次下划线数字框不纳入两档');
});

console.log('\n【底部抽屉键盘避让：输入框不被键盘遮挡】');
ok('管理页所有底部抽屉遮罩随键盘高度收窄到键盘上沿', () => {
  const masks = WXML.match(/class="mask[^"]*"[^>]*>/g) || [];
  assert.ok(masks.length >= 7, '管理页应有 7 个底部抽屉');
  for (const m of masks) {
    assert.ok(/style="bottom:\{\{sheetKbH\}\}px;"/.test(m), '遮罩要绑定键盘高度：' + m.slice(0, 80));
  }
  const js = fs.readFileSync(path.join(ROOT, 'pages/mgr/mgr.js'), 'utf8');
  assert.ok(/sheetKbH:\s*0/.test(js), 'mgr.js 要有 sheetKbH 初值');
  assert.ok(/onSheetKb\(e\)\s*\{[^\n]*e\.detail[^\n]*height/.test(js), 'mgr.js 要从键盘高度事件取 height');
  assert.ok(/\.mask\.kb-on \.sheet\s*\{[^}]*max-height:\s*100%/.test(WXSS),
    '键盘弹起时抽屉高度不得超过剩余视口');
});
ok('抽屉内输入框禁用微信默认推挤，统一走键盘高度事件', () => {
  const keys = ['{{stuForm.name}}', '{{userForm.name}}', '{{userStuQ}}', '{{newCls}}', '{{newCourse}}', '{{crsDetail.intro}}'];
  const tags = WXML.match(/<(?:input|textarea)\b[^>]*>/g) || [];
  for (const k of keys) {
    const t = tags.find(x => x.includes(k));
    assert.ok(t, '要能找到输入框 ' + k);
    assert.ok(/adjust-position="\{\{false\}\}"/.test(t), k + ' 禁用默认推挤，避免双重推挤/滚动残留');
    assert.ok(/cursor-spacing="40"/.test(t), k + ' 光标与键盘留出间距');
    assert.ok(/bindkeyboardheightchange="onSheetKb"/.test(t), k + ' 绑定键盘高度');
  }
});

console.log('\n全部 ' + pass + ' 项布局对齐断言通过');
