// tests/verify_teacher_card.js —— 老师邀请卡（可反复用的一张卡，点开即加入当老师）回归守卫
//
// 出的场景：邀请老师原来只给 6 位码，对方还得先搜到本小程序再填码，很多人卡在这一步。
// 改成发小程序卡片后，真正的风险不在"能不能发"，而在权限和复用边界：
//   1. 只有负责人/管理员能发——老师也能发就等于能把任意微信提成同事
//   2. 卡片只回机构名 + role，不回业务数据、不回学生信息
//   3. 可反复用：多位老师点同一张卡都能各自加入，卡不被消耗
//   4. 负责人点自己的卡不能被降级成 teacher
//   5. 认领端到哪一步：老师卡文案与家长卡不同，且不走"同一个孩子"归并
const path = require('path');
const fs = require('fs');
const Module = require('module');
const assert = require('assert');
const ROOT = path.join(__dirname, '..');
const read = f => fs.readFileSync(path.join(ROOT, f), 'utf8');

const store = {};
const rowsOf = n => (store[n] || (store[n] = []));
let curOpenid = 'oid-owner';

function match(row, cond) {
  return Object.keys(cond || {}).every(k => {
    const c = cond[k];
    if (c && typeof c === 'object' && '$gt' in c) return Number(row[k] || 0) > c.$gt;
    return row[k] === c;
  });
}
function query(name, cond) {
  return {
    _limit: 100,
    limit(n) { this._limit = n; return this; },
    orderBy() { return this; },
    async get() { return { data: rowsOf(name).filter(r => match(r, cond)).slice(0, this._limit).map(r => JSON.parse(JSON.stringify(r))) }; },
    async count() { return { total: rowsOf(name).filter(r => match(r, cond)).length }; },
    async update({ data }) {
      const hits = rowsOf(name).filter(r => match(r, cond));
      hits.forEach(r => Object.assign(r, data));
      return { stats: { updated: hits.length } };
    }
  };
}
function collection(name) {
  return {
    where: c => query(name, c),
    limit: n => query(name, {}).limit(n),
    orderBy: () => query(name, {}),
    async add({ data }) {
      const rows = rowsOf(name);
      const d = Object.assign({ _id: 'id' + (rows.length + 1) }, data);
      rows.push(d);
      return { _id: d._id };
    },
    doc: id => ({
      async get() { const r = rowsOf(name).find(x => x._id === id); if (!r) throw new Error('not found'); return { data: JSON.parse(JSON.stringify(r)) }; },
      async update({ data }) { const r = rowsOf(name).find(x => x._id === id); if (r) Object.assign(r, data); return { stats: { updated: r ? 1 : 0 } }; },
      async set({ data }) {
        const rows = rowsOf(name); const i = rows.findIndex(x => x._id === id);
        const d = Object.assign({ _id: id }, data);
        if (i > -1) rows[i] = d; else rows.push(d);
        return { _id: id };
      }
    })
  };
}
const fake = {
  DYNAMIC_CURRENT_ENV: 'env', init() {},
  getWXContext: () => ({ OPENID: curOpenid }),
  database: () => ({
    collection,
    command: { gt: v => ({ $gt: v }) },
    serverDate: () => new Date(),
    createCollection: async () => ({})
  })
};
const stub = path.join(__dirname, '..', '.fake-wx-sdk-card.js');
fs.writeFileSync(stub, 'module.exports = global.__WX_SDK_CARD__;');
global.__WX_SDK_CARD__ = fake;
const origResolve = Module._resolveFilename;
Module._resolveFilename = function (req, ...rest) {
  if (req === 'wx-server-sdk') return stub;
  return origResolve.call(this, req, ...rest);
};
const syncv2 = require(path.join(ROOT, 'cloudfunctions', 'syncv2', 'index.js'));

function seed() {
  Object.keys(store).forEach(k => { delete store[k]; });
  rowsOf('users').push({ _id: 'u1', _openid: 'oid-owner', orgId: 'org1', orgIds: ['org1'] });
  rowsOf('users').push({ _id: 'u2', _openid: 'oid-teacher', orgId: 'org1', orgIds: ['org1'] });
  rowsOf('members').push({ _id: 'm1', orgId: 'org1', openid: 'oid-owner', role: 'owner', name: '负责人', clsIds: [], status: 'active' });
  rowsOf('members').push({ _id: 'm2', orgId: 'org1', openid: 'oid-teacher', role: 'teacher', name: '李老师', clsIds: [11], status: 'active' });
  rowsOf('orgs').push({ _id: 'o1', id: 'org1', name: '橙果课堂' });
  curOpenid = 'oid-owner';
}
const call = (action, extra, oid) => {
  curOpenid = oid || 'oid-owner';
  return syncv2.main(Object.assign({ action }, extra || {}));
};
const createTeacherCard = oid => call('cardCreate', { orgId: 'org1', role: 'teacher' }, oid || 'oid-owner');

let pass = 0, fail = 0;
const ok = (name, fn) => Promise.resolve().then(fn).then(() => {
  pass++; console.log('  ✓ ' + name);
}, e => { fail++; console.log('  ✘ ' + name + '\n    ' + (e && e.message)); });

(async () => {
  console.log('\n【A. 发卡：权限与卡面】');

  await ok('负责人能发老师卡：返回 token + role=teacher，30 天有效', async () => {
    seed();
    const r = await createTeacherCard();
    assert.ok(r.ok, JSON.stringify(r));
    assert.strictEqual(r.role, 'teacher');
    assert.ok(/^[a-z0-9]{12,20}$/.test(r.token), 'token 是小卡令牌');
    const card = rowsOf('invite_cards').find(c => c._id === r.token);
    assert.ok(card, '卡片落库');
    assert.strictEqual(card.role, 'teacher');
    assert.ok(card.expiresAt - Date.now() > 25 * 86400000 && card.expiresAt - Date.now() <= 31 * 86400000, '30 天有效期');
  });

  await ok('老师卡不绑学生、不带邀请码、卡面无姓名学号', async () => {
    seed();
    const r = await createTeacherCard();
    const card = rowsOf('invite_cards').find(c => c._id === r.token);
    ['sid', 'stuName', 'stuNo', 'clsId', 'clsName', 'code'].forEach(k => {
      assert.ok(!(k in card), '卡里不该有 ' + k);
    });
  });

  await ok('老师不能发老师卡（防止把任意微信提成同事）', async () => {
    seed();
    const r = await createTeacherCard('oid-teacher');
    assert.strictEqual(r.ok, false);
    assert.strictEqual(r.code, 'FORBIDDEN');
  });

  await ok('未加入机构的人不能发老师卡', async () => {
    seed();
    const r = await createTeacherCard('oid-stranger');
    assert.strictEqual(r.ok, false);
    assert.ok(!r.token);
  });

  await ok('cardInfo 老师卡只回机构名 + role，不回业务字段', async () => {
    seed();
    const c = await createTeacherCard();
    const r = await call('cardInfo', { token: c.token }, 'oid-teacher');
    assert.ok(r.ok, JSON.stringify(r));
    assert.strictEqual(r.role, 'teacher');
    assert.strictEqual(r.orgName, '橙果课堂');
    ['sid', 'stuName', 'code', 'orgId', 'stuNo', 'parentPhone'].forEach(k => {
      assert.ok(!(k in r), 'cardInfo 不该回 ' + k);
    });
  });

  console.log('\n【B. 认领：可复用、建成员、不降级】');

  await ok('第一位老师点卡：以 teacher 身份加入，clsIds 留空待分班', async () => {
    seed();
    const c = await createTeacherCard();
    const r = await call('cardClaim', { token: c.token, name: '王老师' }, 'oid-new1');
    assert.ok(r.ok, JSON.stringify(r));
    const m = rowsOf('members').find(x => x.openid === 'oid-new1' && x.orgId === 'org1');
    assert.ok(m, '建了成员');
    assert.strictEqual(m.role, 'teacher');
    assert.deepStrictEqual(m.clsIds, [], '待负责人分班');
  });

  await ok('可反复用：第二位老师点同一张卡也能加入，卡不被消耗', async () => {
    seed();
    const c = await createTeacherCard();
    const a = await call('cardClaim', { token: c.token, name: '王老师' }, 'oid-new1');
    const b = await call('cardClaim', { token: c.token, name: '赵老师' }, 'oid-new2');
    assert.ok(a.ok && b.ok, JSON.stringify({ a, b }));
    const card = rowsOf('invite_cards').find(x => x._id === c.token);
    assert.strictEqual(card.status, 'unused', '老师卡认领后仍是 unused，可继续发');
    assert.strictEqual(rowsOf('members').filter(x => x.role === 'teacher').length, 3);
  });

  await ok('负责人点自己的老师卡：角色仍是 owner，不降级', async () => {
    seed();
    const c = await createTeacherCard();
    const r = await call('cardClaim', { token: c.token, name: '负责人改名' }, 'oid-owner');
    assert.ok(r.ok, JSON.stringify(r));
    const m = rowsOf('members').find(x => x.openid === 'oid-owner');
    assert.strictEqual(m.role, 'owner');
  });

  await ok('同一微信重复点：成员不重复（就地更新）', async () => {
    seed();
    const c = await createTeacherCard();
    await call('cardClaim', { token: c.token, name: '王老师' }, 'oid-new1');
    await call('cardClaim', { token: c.token, name: '王老师' }, 'oid-new1');
    assert.strictEqual(rowsOf('members').filter(x => x.openid === 'oid-new1').length, 1);
  });

  await ok('过期 / 作废的老师卡被拒', async () => {
    seed();
    const c = await createTeacherCard();
    const card = rowsOf('invite_cards').find(x => x._id === c.token);
    card.expiresAt = Date.now() - 1000;
    const expired = await call('cardInfo', { token: c.token }, 'oid-new1');
    assert.strictEqual(expired.ok, false);
    assert.strictEqual(expired.code, 'EXPIRED');
    seed();
    const c2 = await createTeacherCard();
    await call('cardRevoke', { token: c2.token, orgId: 'org1' });
    const revoked = await call('cardInfo', { token: c2.token }, 'oid-new1');
    assert.strictEqual(revoked.code, 'REVOKED');
  });

  console.log('\n【C. 端点：生成、分享、认领页文案】');

  await ok('sendcard 逻辑集中在 teachercard.js，走 cardCreate role=teacher', async () => {
    const mod = read('utils/teachercard.js');
    assert.ok(/cardCreate\(0,\s*orgId,\s*'teacher',\s*packIds\)/.test(mod), '生成老师卡走 cardCreate(0, orgId, teacher, packIds)');
    assert.ok(/open-type|share/.test(mod), '提供分享入口');
    assert.ok(/syncNow\(\{ force: true \}\)/.test(mod), '发卡前先强推一轮，避免 NO_MEMBER');
  });

  await ok('两处邀请入口复用 teachercard + onShareAppMessage', async () => {
    ['pages/mine/mine.js', 'pages/orgid/orgid.js'].forEach(f => {
      const s = read(f);
      assert.ok(/utils\/teachercard/.test(s), f + ' 应复用 teachercard');
      assert.ok(/onShareAppMessage/.test(s), f + ' 要有分享承载');
      assert.ok(/teachercard\.share\(this\)/.test(s), f + ' 分享走 teachercard.share');
    });
    const sheet = read('utils/invitesheet.js');
    assert.ok(/role === 'teacher'/.test(sheet), '邀请弹层老师项要分流到卡片');
  });

  await ok('认领页识别老师卡：文案不同、不走同一个孩子归并', async () => {
    const js = read('pages/join/join.js');
    const wxml = read('pages/join/join.wxml');
    assert.ok(/r\.role === 'teacher'/.test(js), 'loadCard 识别 teacher');
    assert.ok(/teacherInvite/.test(wxml), 'wxml 按老师卡切换文案');
    assert.ok(/邀请你担任老师/.test(wxml), '老师卡文案');
    assert.ok(/你是 \{\{cardStu\}\} 的家长吗/.test(wxml), '家长卡文案保留');
    assert.ok(/等负责人分配班级/.test(js), '认领后提示等待分班');
  });

  console.log('\n【D. 发卡功能权限包】');

  await ok('发卡可锁定功能包，认领写入 members.perms，云端写闸门按包拦截', async () => {
    seed();
    const c = await call('cardCreate', { orgId: 'org1', role: 'teacher', perms: ['record', 'lesson'] });
    assert.strictEqual(c.ok, true);
    const card = rowsOf('invite_cards').find(x => x._id === c.token);
    assert.deepStrictEqual(card.perms, ['record', 'lesson']);
    const info = await call('cardInfo', { token: c.token }, 'oid-new1');
    assert.deepStrictEqual(info.perms, ['record', 'lesson']);
    const claimed = await call('cardClaim', { token: c.token, name: '王老师' }, 'oid-new1');
    assert.strictEqual(claimed.ok, true);
    assert.deepStrictEqual(claimed.member.perms, ['record', 'lesson']);
    // 新成员只开了 record/lesson：templates 应被 push 拒绝
    const m = rowsOf('members').find(x => x.openid === 'oid-new1');
    m.clsIds = [11]; m.courseIds = [21];
    const push = await call('push', { orgId: 'org1', docs: [
      { c: 'records', d: { id: 91, sid: 101, cid: 11, orgId: 'org1', updatedAt: Date.now() } },
      { c: 'templates', d: { id: 92, name: 'x', orgId: 'org1', updatedAt: Date.now() } }
    ] }, 'oid-new1');
    assert.strictEqual(push.ok, true);
    assert.strictEqual(push.accepted, 1, '只放行已开放的 record，template 应被拒');
    assert.strictEqual(push.denied, 1);
  });

  await ok('权限清单前后端同源，默认全勾且只含老师能力', async () => {
    const p = require(path.join(ROOT, 'utils', 'db', 'permissions'));
    const cloud = read('cloudfunctions/syncv2/index.js');
    assert.deepStrictEqual(p.PACK_IDS, ['record', 'lesson', 'template', 'student', 'ledger', 'parentCard']);
    assert.ok(cloud.indexOf("const TEACHER_PACKS = ['record', 'lesson', 'template', 'student', 'ledger', 'parentCard']") > -1,
      '云端包清单应与前端一致');
    const actor = p.actorOf({ role: 'teacher', perms: ['record'] }, []);
    assert.strictEqual(p.can(actor, 'record.create'), true);
    assert.strictEqual(p.can(actor, 'lesson.write'), false);
    assert.strictEqual(p.can(actor, 'template.write'), false);
    assert.strictEqual(p.can(actor, 'fee.read'), false);
    const legacy = p.actorOf({ role: 'teacher' }, []);
    assert.strictEqual(p.can(legacy, 'template.write'), true, '老数据未设 perms 按全权限兼容');
    const owner = p.actorOf({ role: 'owner', perms: [] }, []);
    assert.strictEqual(p.can(owner, 'class.write'), true, '负责人不受功能包限制');
  });

  await ok('发卡弹层默认全勾、成员编辑可改权限、首页按包隐藏入口', () => {
    const tp = read('utils/teacherperms.js');
    assert.ok(/open\(page\)/.test(tp) && /rows\(perms\.PACK_IDS\)/.test(tp), '发卡弹层默认全勾');
    assert.ok(/至少需要|至少保留一项/.test(tp), '不允许全部取消');
    assert.ok(/teachercard\.create\(page,\s*chosen\)/.test(tp), '确认后把选中包交给发卡');
    ['pages/mine/mine.wxml', 'pages/orgid/orgid.wxml'].forEach(f => {
      assert.ok(read(f).indexOf('permSheet') > -1, f + ' 应挂权限勾选弹层');
    });
    const mgr = read('pages/mgr/mgr.js');
    assert.ok(/userPermChips/.test(mgr) && /perms:\s*permSel/.test(mgr), '成员编辑应保存功能权限');
    const idx = read('pages/index/index.wxml');
    assert.ok(/canPack\.record/.test(idx) && /canPack\.lesson/.test(idx) && /canPack\.template/.test(idx));
  });

  console.log('\nteacher_invite_card: ' + pass + ' passed, ' + fail + ' failed');
  if (fail) process.exit(1);
})();
