// tests/run.js —— 回归总入口：node tests/run.js
//
// 多套断言各管一层，缺一不可：
//   verify_db      数据层：迁移、字段约束、软删除、重启后数据是否还在
//   verify_perm    权限：角色×范围、fail-closed、跨机构隔离
//   verify_term    学期与课时：结转、报名账本、消课
//   verify_p0      P0 止血：关键回归点
//   verify_pages   页面级：把真实页面模块加载起来跑，能抓到"数据层没问题但页面会崩"的情况
//   verify_arch    架构守卫：依赖无环且严格下行、页面不绕过数据层、API 面完整、文件规模
//
// 退出码非 0 表示有套件失败，可直接用于 CI 卡点。
const { spawnSync } = require('child_process');
const path = require('path');

const SUITES = [
  ['verify_db.js', '数据层'],
  ['verify_perm.js', '权限'],
  ['verify_term.js', '学期与课时'],
  ['verify_ledger.js', '课时账本'],
  ['verify_p0.js', 'P0 止血'],
  ['verify_pages.js', '页面级'],
  ['verify_ai_guide.js', 'AI 评价引导'],
  ['verify_phone.js', '手机号'],
  ['verify_session.js', '课次结清'],
  ['verify_datetime.js', '上课时间与课次自定义'],
  ['verify_lesson.js', '课次（lessons）'],
  ['verify_batch.js', '批量录入成绩单'],
  ['verify_photo_batch.js', '统一上传图片与照片分拣'],
  ['verify_sec.js', '安全与触达'],
  ['verify_photocloud.js', '照片上云'],
  ['verify_orient.js', '照片方向拍平'],
  ['verify_sync.js', '记录上云'],
  ['verify_autopush.js', '自动上云（不用手动推）'],
  ['verify_schema_doc.js', '数据字典完整性'],
  ['verify_pull.js', '云端拉取分页'],
  ['verify_invite.js', '邀请码加入'],
  ['verify_invite_card.js', '家长免码邀请卡'],
  ['verify_teacher_card.js', '老师邀请卡（可反复用）'],
  ['verify_multi_org.js', '多机构与跨机构看孩子'],
  ['verify_mine_simple.js', '我的页简化（首屏 5 块）'],
  ['verify_home_nav.js', '首页任务导航（教学/管理双块 + 主次偏重）'],
  ['verify_owner_naming.js', '负责人命名链路'],
  ['verify_server_guard.js', '服务端权限闸门（push 白名单 / pull 家长收窄 / 前后端规则一致）'],
  ['verify_tpl_flex.js', '评价模板灵活性（维度增删改 / 老师可改 / 种子只留示例）'],
  ['verify_family_feedback.js', '家长已读回执与留言'],
  ['verify_admin.js', '电脑端后台'],
  ['verify_platform.js', '平台控制台'],
  ['verify_platform_deep.js', '平台控制台深度测试'],
  ['verify_ava.js', '头像统一'],
  ['verify_import.js', '批量导入'],
  ['verify_onboard.js', '新手引导'],
  ['verify_guide.js', '引导流水线引擎'],
  ['verify_voice.js', '语音输入'],
  ['verify_course.js', '课程与多班开设'],
  ['verify_layout.js', '页面左右对齐'],
  ['verify_ai.js', 'AI 评超时重试'],
  ['verify_student_form.js', '学生表单 F-04 / F-08'],
  ['verify_feedback_round.js', '真机反馈 G/H 五项'],
  ['verify_edit_round.js', '真机反馈 I/J 四项'],
  ['verify_demo.js', '演示隔离'],
  ['verify_hardening.js', '加固'],
  ['verify_backup.js', '备份与恢复'],
  ['verify_cloudbackup.js', '云端每日备份'],
  ['verify_protect.js', '数据保护机制'],
  ['verify_review.js', '审查机制'],
  ['verify_datamodel.js', '数据模型'],
  ['verify_integrity.js', '地基体检'],
  ['verify_arch.js', '架构守卫'],
  ['verify_manual.js', '手册与用例'],
  ['verify_journey.js', '用户旅程'],
  ['verify_teacher.js', '老师角色旅程'],
  ['verify_owner.js', '负责人角色旅程'],
  ['verify_parent.js', '家长角色旅程'],
];

let failed = 0;
const rows = [];

SUITES.forEach(([file, name]) => {
  const r = spawnSync(process.execPath, [path.join(__dirname, file)], { encoding: 'utf8', timeout: 120000 });
  const out = ((r.stdout || '') + (r.stderr || '')).trim();
  const ok = r.status === 0;
  if (!ok) failed++;
  const lines = out ? out.split('\n') : [];
  // 各脚本最后都会打印「全部 N 项…通过」，取它作为摘要（不能用最后一行：
  // 降级路径会打印 warn 日志，可能落在末尾）
  const summary = (lines.filter(l => /全部.*通过|有 \d+ 项失败/.test(l)).pop() || lines[lines.length - 1] || '').trim();
  rows.push({ name, ok, summary, out });
});

console.log('');
rows.forEach(row => {
  console.log((row.ok ? '✔' : '✘') + '  ' + row.name + '  ' + row.summary);
  if (!row.ok) {
    console.log('--- 失败详情 ---');
    console.log(row.out.split('\n').slice(-30).join('\n'));
    console.log('---------------');
  }
});
console.log('');
console.log(failed ? '有 ' + failed + ' 个套件失败' : '全部套件通过');
process.exit(failed ? 1 : 0);
