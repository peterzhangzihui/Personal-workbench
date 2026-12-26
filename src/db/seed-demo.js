'use strict';
/**
 * 合成演示数据（B0 用）。仅非生产环境可执行；全部为虚构数据，称呼已脱敏。
 * 幂等：settings.demo_seeded = 1 时直接跳过。
 * 运行：npm run seed:demo
 */
require('../core/env').loadEnv();
const db = require('./connection');

function isoAt(dayOffset, hour = 9, minute = 0) {
  const d = new Date();
  d.setHours(hour, minute, 0, 0);
  d.setDate(d.getDate() + dayOffset);
  return d.toISOString();
}

function ymd(iso) {
  return iso.slice(0, 10).replace(/-/g, '');
}

function demoSeeded() {
  const row = db.get("SELECT value FROM settings WHERE key = 'demo_seeded'");
  return row && row.value === '1';
}

function seedDemo() {
  if (process.env.NODE_ENV === 'production') {
    throw new Error('演示数据仅限非生产环境写入（NODE_ENV=production 时拒绝执行）');
  }
  if (demoSeeded()) {
    console.log('[seed:demo] already seeded, skip');
    return;
  }
  const now = new Date().toISOString();
  const user = (email) => db.get('SELECT * FROM users WHERE lower(email) = ?', email);
  const owner = db.get('SELECT * FROM users WHERE is_owner = 1');
  if (!owner) throw new Error('请先执行 npm run seed 创建主理人账号');
  const demoUser = (email) => (process.env.SKIP_DEMO_ACCOUNTS === '1' ? null : user(email));
  const ops = demoUser('ops@example.com');
  const editor = demoUser('editor@example.com');
  const clientUser = demoUser('client@example.com');
  const studentUser = demoUser('student@example.com');

  // 渠道
  const ch1 = db.run(
    'INSERT INTO channels(name, type, commission_rate, contact_name, contact_phone, note) VALUES (?, ?, ?, ?, ?, ?)',
    '华南某培训机构', 'agency', 0.2, '李老师', '13700001111', '合作渠道（演示）'
  ).lastInsertRowid;
  const ch2 = db.run(
    'INSERT INTO channels(name, type, commission_rate, contact_name, note) VALUES (?, ?, ?, ?, ?)',
    '直接客户', 'direct', 0, '—', '主理人直签'
  ).lastInsertRowid;

  // 客户与联系人（合成、脱敏称呼）
  const c1 = db.run(
    'INSERT INTO clients(name, short_name, industry, region, size_tag, level_tag, source, owner_id, tags_json, notes, created_by) VALUES (?,?,?,?,?,?,?,?,?,?,?)',
    '某头部券商', '券商A', '金融', '深圳', '5000 人+', '重点客户', 'agency', owner.id,
    JSON.stringify(['金融', '中层管理', '高管']), '渠道推荐；关注 AI 在投研、风控与团队管理中的落地。', owner.id
  ).lastInsertRowid;
  const c2 = db.run(
    'INSERT INTO clients(name, short_name, industry, region, size_tag, level_tag, source, owner_id, tags_json, notes, created_by) VALUES (?,?,?,?,?,?,?,?,?,?,?)',
    '某制造集团', '制造B', '先进制造', '苏州', '10000 人+', '成长客户', 'portal', owner.id,
    JSON.stringify(['制造', '一线班组长']), '门户留资转入；一线班组长培训需求明确。', owner.id
  ).lastInsertRowid;

  db.run(
    'INSERT INTO contacts(client_id, name, title, phone, email, wechat, is_primary) VALUES (?,?,?,?,?,?,1)',
    c1, '陈女士', '培训经理', '13800001234', 'chen@example.com', 'chen-demo'
  );
  db.run(
    'INSERT INTO contacts(client_id, name, title, phone, email, wechat, is_primary) VALUES (?,?,?,?,?,?,1)',
    c2, '王先生', '人力资源总监', '13900005678', 'wang@example.com', 'wang-demo'
  );

  // 线索
  const l1 = db.run(
    'INSERT INTO leads(code, title, client_id, contact_name, contact_phone, contact_email, source, stage, expected_amount, owner_id, channel_id, channel_commission_rate, need_note, next_action_at, created_by) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
    'L-2026-0001', '某头部券商 · 中层管理 AI 赋能工作坊', c1, '陈女士', '13800001234', 'chen@example.com',
    'agency', 'proposal', 68000, owner.id, ch1, 0.2, '46 人中层，半天工作坊 + 实操演练', isoAt(3, 10), owner.id
  ).lastInsertRowid;
  db.run(
    'INSERT INTO leads(code, title, client_id, contact_name, contact_phone, contact_email, source, stage, expected_amount, owner_id, need_note, next_action_at, created_by) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)',
    'L-2026-0002', '某制造集团 · 一线班组长 AI 提效课', c2, '王先生', '13900005678', 'wang@example.com',
    'portal', 'qualified', 45000, owner.id, '门户留资；60 人一线班组长，1 天', isoAt(5, 15), owner.id
  );
  db.run(
    'INSERT INTO leads(code, title, contact_name, contact_phone, contact_email, source, stage, expected_amount, owner_id, need_note, created_by) VALUES (?,?,?,?,?,?,?,?,?,?,?)',
    'L-2026-0003', '某快消企业 · 高管 AI 战略工作坊', '张总', '13600009876', 'zhang@example.com',
    'referral', 'new', 120000, owner.id, '转介绍；先约一次 30 分钟需求沟通', owner.id
  );

  db.run(
    'INSERT INTO interactions(target_type, target_id, type, content, occurred_at, created_by) VALUES (?,?,?,?,?,?)',
    'lead', l1, 'meeting', '电话沟通 30 分钟：确认 46 人中层，关注管理场景与课后落地；下周提交方案初稿。', isoAt(-2, 15), owner.id
  );
  db.run(
    'INSERT INTO interactions(target_type, target_id, type, content, occurred_at, created_by) VALUES (?,?,?,?,?,?)',
    'client', c1, 'wechat', '发送课程简介与过往案例，对方反馈希望增加实操演练时长。', isoAt(-5, 11), owner.id
  );

  // 资产
  const a1 = db.run(
    'INSERT INTO assets(name, type, size_bytes, mime, tags_json, publish_state, owner_id, created_by) VALUES (?,?,?,?,?,?,?,?)',
    'AI 办公提效实战-课件-v3.pptx', 'ppt', 5242880, 'application/vnd.ms-powerpoint', JSON.stringify(['课件', '一线']), 'internal', owner.id, owner.id
  ).lastInsertRowid;
  const a2 = db.run(
    'INSERT INTO assets(name, type, size_bytes, mime, tags_json, publish_state, owner_id, created_by) VALUES (?,?,?,?,?,?,?,?)',
    'AI 赋能团队管理-课纲.docx', 'doc', 184320, 'application/msword', JSON.stringify(['课纲', '中层']), 'public', owner.id, owner.id
  ).lastInsertRowid;
  const a3 = db.run(
    'INSERT INTO assets(name, type, size_bytes, mime, tags_json, publish_state, owner_id, created_by) VALUES (?,?,?,?,?,?,?,?)',
    '工作坊现场照片-01.jpg', 'img', 2097152, 'image/jpeg', JSON.stringify(['现场', '案例']), 'public', owner.id, owner.id
  ).lastInsertRowid;
  db.run(
    'INSERT INTO assets(name, type, external_url, tags_json, publish_state, owner_id, created_by) VALUES (?,?,?,?,?,?,?)',
    '高管 AI 战略工作坊-介绍链接', 'link', 'https://example.com/strategy-workshop', JSON.stringify(['战略', '高层']), 'draft', owner.id, owner.id
  );

  // 课程与课纲版本
  const k1 = db.run(
    'INSERT INTO courses(code, slug, title, subtitle, summary, target_levels_json, duration_min, deliverables, price_min, price_max, show_price, cover_asset_id, tags_json, status, publish_state, sort_order, created_by) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
    'C-OFF-01', 'ai-office-efficiency', 'AI 办公提效实战', '一线员工的 AI 助手工作法',
    '面向一线员工：把写作、汇总、会议纪要这些高频事务，用 AI 助手做出稳定产出，带走可直接复用的模板与提示词。',
    JSON.stringify(['frontline']), 360, '模板包、提示词清单、实操手册', 28000, 38000, 1, a1,
    JSON.stringify(['办公提效', '一线']), 'active', 'public', 1, owner.id
  ).lastInsertRowid;
  const k2 = db.run(
    'INSERT INTO courses(code, slug, title, subtitle, summary, target_levels_json, duration_min, deliverables, price_min, price_max, show_price, tags_json, status, publish_state, sort_order, created_by) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
    'C-MGT-01', 'ai-team-management', 'AI 赋能团队管理', '中层管理者的提效抓手与团队落地方法',
    '面向中层管理者：用 AI 做团队任务拆解、过程管理与复盘，找到 3 个当周就能落地的管理场景。',
    JSON.stringify(['middle']), 360, '管理看板模板、复盘工作坊手册、场景清单', 38000, 48000, 1,
    JSON.stringify(['团队管理', '中层']), 'active', 'public', 2, owner.id
  ).lastInsertRowid;
  const k3 = db.run(
    'INSERT INTO courses(code, slug, title, subtitle, summary, target_levels_json, duration_min, deliverables, price_min, price_max, show_price, tags_json, status, publish_state, sort_order, created_by) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
    'C-EXE-01', 'ai-strategy-exec', '高管 AI 战略工作坊', '把 AI 变成经营决策与组织升级的抓手',
    '面向高层管理者：看清行业 AI 趋势、识别高价值场景、排出 90 天落地路线图。',
    JSON.stringify(['exec']), 240, '战略画布、场景优先级矩阵、90 天落地路线图模板', 50000, 80000, 0,
    JSON.stringify(['战略', '高层']), 'active', 'internal', 3, owner.id
  ).lastInsertRowid;

  const v1 = db.run(
    'INSERT INTO course_versions(course_id, version_no, outline_md, highlights, change_note, publish_state, is_current, created_by) VALUES (?,?,?,?,?,?,1,?)',
    k1, 'v1.2',
    '一、为什么是现在：一线岗位的 AI 机会图\n二、三个高频场景实操：写材料 / 汇总数据 / 会议纪要\n三、提示词四步法：角色、上下文、样例、校验\n四、把好做法变成团队模板\n五、课后 7 天行动计划',
    '每人都能带走 3 个可复用的工作模板', '补充实操演练素材', 'public', owner.id
  ).lastInsertRowid;
  const v2 = db.run(
    'INSERT INTO course_versions(course_id, version_no, outline_md, highlights, change_note, publish_state, is_current, created_by) VALUES (?,?,?,?,?,?,1,?)',
    k2, 'v1.0',
    '一、中层管理者的三类 AI 抓手\n二、从任务派发到过程跟踪的 AI 工作流\n三、用数据说话：团队周报与复盘自动化\n四、团队落地：选场景、定标准、做辅导\n五、工作坊：带回一份团队 AI 落地清单',
    '每个小组产出一份团队落地清单', '首次定稿', 'public', owner.id
  ).lastInsertRowid;
  db.run(
    'INSERT INTO course_versions(course_id, version_no, outline_md, highlights, change_note, publish_state, is_current, created_by) VALUES (?,?,?,?,?,?,1,?)',
    k3, 'v0.9',
    '一、行业 AI 趋势与经营影响\n二、高价值场景识别与优先级排序\n三、数据、组织与风险三件配套\n四、90 天落地路线图工作坊',
    '带走一份 90 天路线图', '内部评审稿', 'internal', owner.id
  );

  // 案例（脱敏）
  db.run(
    'INSERT INTO cases(title, slug, client_display_name, industry, target_levels_json, challenge_md, approach_md, result_metrics_json, related_course_ids_json, publish_state, sort_order, created_by) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)',
    '头部券商：中层管理者 AI 赋能工作坊', 'broker-ai-workshop', '某头部券商', '金融', JSON.stringify(['middle']),
    '46 位中层管理者普遍听过 AI，但不知道从哪个管理动作下手；担心用不好、不敢在团队推。',
    '半天工作坊：从团队管理场景出发，现场做出 3 个可用的 AI 工作流，并带回一份团队落地清单。',
    JSON.stringify([{ label: '覆盖学员', value: '46', unit: '人' }, { label: '课后周活跃使用率', value: '82', unit: '%' }, { label: '满意度', value: '4.8', unit: '/5' }]),
    JSON.stringify([k2]), 'public', 1, owner.id
  );
  db.run(
    'INSERT INTO cases(title, slug, client_display_name, industry, target_levels_json, challenge_md, approach_md, result_metrics_json, related_course_ids_json, publish_state, sort_order, created_by) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)',
    '制造集团：一线班组长的 AI 办公提效训练营', 'manufacturing-frontline', '某制造集团', '先进制造', JSON.stringify(['frontline']),
    '一线班组长每天要处理排班、报表与汇报，重复事务多，AI 工具买了却用不起来。',
    '围绕写材料、汇总数据、会议纪要三个高频场景做演练，每人带走直接可用的模板。',
    JSON.stringify([{ label: '覆盖学员', value: '60', unit: '人' }, { label: '现场完成实操任务', value: '93', unit: '%' }, { label: '满意度', value: '4.6', unit: '/5' }]),
    JSON.stringify([k1]), 'public', 2, owner.id
  );

  db.run('INSERT INTO asset_links(asset_id, resource_type, resource_id) VALUES (?,?,?)', a1, 'course', k1);
  db.run('INSERT INTO asset_links(asset_id, resource_type, resource_id) VALUES (?,?,?)', a2, 'course', k2);
  db.run('INSERT INTO asset_links(asset_id, resource_type, resource_id) VALUES (?,?,?)', a3, 'course', k1);

  // 场次
  const d1Start = isoAt(-20, 9);
  const d1 = db.run(
    'INSERT INTO deliveries(code, title, client_id, course_id, course_version_id, start_at, end_at, city, venue, mode, audience_level, headcount, lead_trainer_id, assistant_id, status, fee_amount, notes, review_summary_md, review_improve_md, publish_report, created_by) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
    'D-' + ymd(d1Start) + '-01', '某头部券商 · 中层管理 AI 赋能工作坊', c1, k2, v2,
    d1Start, isoAt(-20, 16), '深圳', '福田区某培训中心 3 楼', 'offline', 'middle', 46, owner.id, ops ? ops.id : null,
    'reviewed', 68000, '客户提供投影与翻页笔；需要提前 1 小时到场调试。',
    '整体满意度 4.8 / 5；实操演练环节最受认可，课后周活跃使用率 82%。',
    '课前调研再提前 3 天收集学员的岗位场景，练习案例会更贴切。', 1, owner.id
  ).lastInsertRowid;

  const d2Start = isoAt(12, 9);
  const d2 = db.run(
    'INSERT INTO deliveries(code, title, client_id, course_id, course_version_id, start_at, end_at, city, venue, mode, audience_level, headcount, lead_trainer_id, assistant_id, status, fee_amount, notes, created_by) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
    'D-' + ymd(d2Start) + '-01', '某制造集团 · 一线班组长 AI 提效课', c2, k1, v1,
    d2Start, isoAt(12, 16), '苏州', '某制造集团培训中心', 'offline', 'frontline', 60, owner.id, ops ? ops.id : null,
    'confirmed', 45000, '需提前确认现场网络与电源；学员自带电脑。', owner.id
  ).lastInsertRowid;

  const taskItems = ['课前调研', '课纲确认', '物料打印', '签到表', '设备检查', '反馈问卷'];
  taskItems.forEach((item, idx) => {
    db.run(
      'INSERT INTO delivery_tasks(delivery_id, item, due_at, status, assignee_id, sort_order, done_at) VALUES (?,?,?,?,?,?,?)',
      d1, item, isoAt(-24 + idx, 18), 'done', ops ? ops.id : owner.id, idx + 1, isoAt(-22 + idx, 18)
    );
  });
  const d2Due = [-7, -5, -2, 4, 8, 10];
  taskItems.forEach((item, idx) => {
    const due = isoAt(d2Due[idx] + 10, 18);
    const done = idx < 2;
    db.run(
      'INSERT INTO delivery_tasks(delivery_id, item, due_at, status, assignee_id, sort_order, done_at) VALUES (?,?,?,?,?,?,?)',
      d2, item, due, done ? 'done' : 'pending', ops ? ops.id : owner.id, idx + 1, done ? isoAt(-3, 12) : null
    );
  });

  db.run('INSERT INTO delivery_students(delivery_id, user_id, name, company, title, email) VALUES (?,?,?,?,?,?)',
    d1, studentUser ? studentUser.id : null, studentUser ? studentUser.name : '学员-演示', '某头部券商', '参训学员', studentUser ? studentUser.email : 'student@example.com');
  db.run('INSERT INTO delivery_students(delivery_id, name, company, title, email) VALUES (?,?,?,?,?)', d1, '学员甲', '某头部券商', '部门经理', 'stu-a@example.com');
  db.run('INSERT INTO delivery_students(delivery_id, name, company, title, email) VALUES (?,?,?,?,?)', d1, '学员乙', '某头部券商', '团队主管', 'stu-b@example.com');
  db.run('INSERT INTO delivery_students(delivery_id, name, company, title, email) VALUES (?,?,?,?,?)', d2, '学员丙', '某制造集团', '班组长', 'stu-c@example.com');
  db.run('INSERT INTO delivery_students(delivery_id, name, company, title, email) VALUES (?,?,?,?,?)', d2, '学员丁', '某制造集团', '班组长', 'stu-d@example.com');

  if (ops) {
    db.run('INSERT OR IGNORE INTO delivery_staff(delivery_id, user_id, role_in_delivery) VALUES (?,?,?)', d1, ops.id, 'assistant');
    db.run('INSERT OR IGNORE INTO delivery_staff(delivery_id, user_id, role_in_delivery) VALUES (?,?,?)', d2, ops.id, 'assistant');
    db.run('INSERT OR IGNORE INTO delivery_staff(delivery_id, user_id, role_in_delivery) VALUES (?,?,?)', d1, owner.id, 'lead');
  }

  // 问卷与得分
  const s1 = db.run(
    'INSERT INTO surveys(delivery_id, title, source, external_id, question_count, submitted_count, imported_at, created_by) VALUES (?,?,?,?,?,?,?,?)',
    d1, '中层管理 AI 赋能工作坊 · 课后反馈', 'tencent_survey', 'demo-survey-0001', 4, 46, isoAt(-19, 10), owner.id
  ).lastInsertRowid;
  [
    [1, '整体满意度', 1, '整体满意度'],
    [2, '课程内容实用性', 0, '内容实用'],
    [3, '讲师授课', 0, '讲师'],
    [4, '会务组织', 0, '会务'],
  ].forEach(([qno, title, isOverall, dim]) => {
    db.run('INSERT INTO survey_questions(survey_id, qno, title, type, max_score, is_overall, dimension) VALUES (?,?,?,?,?,?,?)', s1, qno, title, 'score', 5, isOverall, dim);
  });
  const dist = (n5, n4, n3, n2, n1) => JSON.stringify({ '5': n5, '4': n4, '3': n3, '2': n2, '1': n1 });
  [
    ['整体满意度', 4.8, dist(37, 8, 1, 0, 0)],
    ['内容实用', 4.7, dist(34, 10, 2, 0, 0)],
    ['讲师', 4.9, dist(41, 5, 0, 0, 0)],
    ['会务', 4.5, dist(27, 15, 4, 0, 0)],
  ].forEach(([dim, avg, distribution]) => {
    db.run('INSERT INTO survey_scores(survey_id, dimension, avg_score, sample_n, distribution_json, updated_at) VALUES (?,?,?,?,?,?)', s1, dim, avg, 46, distribution, now);
  });
  db.run('INSERT INTO feedback_highlights(delivery_id, survey_id, text, direction, is_public, sort_order, created_by) VALUES (?,?,?,?,1,1,?)',
    d1, s1, 'AI 实操演示最开脑洞，回到岗位就能用，尤其是周报和汇报材料的做法。', 'pos', owner.id);
  db.run('INSERT INTO feedback_highlights(delivery_id, survey_id, text, direction, is_public, sort_order, created_by) VALUES (?,?,?,?,1,2,?)',
    d1, s1, '小组演练节奏很好，每个组都能当场做出一份能用的管理清单。', 'pos', owner.id);
  db.run('INSERT INTO feedback_highlights(delivery_id, survey_id, text, direction, is_public, sort_order, created_by) VALUES (?,?,?,?,0,3,?)',
    d1, s1, '希望课前多收集一些我们自己的业务场景，练习会更贴切。', 'improve', owner.id);

  // 合同 / 回款 / 成本
  const ct1 = db.run(
    'INSERT INTO contracts(no, client_id, title, amount, tax_rate, sign_date, status, note, created_by) VALUES (?,?,?,?,?,?,?,?,?)',
    'HT-2026-001', c1, '中层管理 AI 赋能工作坊培训合同', 68000, 0.06, isoAt(-30).slice(0, 10), 'settled', '两笔回款，已结清（演示）', owner.id
  ).lastInsertRowid;
  db.run('INSERT INTO contract_deliveries(contract_id, delivery_id) VALUES (?,?)', ct1, d1);
  db.run('INSERT INTO payments(contract_id, amount, due_date, paid_at, invoice_no, status, note) VALUES (?,?,?,?,?,?,?)',
    ct1, 34000, isoAt(-28).slice(0, 10), isoAt(-27, 14), 'FP-2026-0001', 'paid', '首款 50%');
  db.run('INSERT INTO payments(contract_id, amount, due_date, paid_at, invoice_no, status, note) VALUES (?,?,?,?,?,?,?)',
    ct1, 34000, isoAt(-15).slice(0, 10), isoAt(-14, 14), 'FP-2026-0002', 'paid', '尾款 50%');
  db.run('INSERT INTO costs(delivery_id, contract_id, category, amount, occurred_at, note, created_by) VALUES (?,?,?,?,?,?,?)',
    d1, ct1, 'travel', 1800, isoAt(-20).slice(0, 10), '往返交通与市内打车（演示）', owner.id);
  db.run('INSERT INTO costs(delivery_id, contract_id, category, amount, occurred_at, note, created_by) VALUES (?,?,?,?,?,?,?)',
    d1, ct1, 'material', 600, isoAt(-21).slice(0, 10), '学员手册与物料打印', owner.id);

  // 内容营销
  db.run('INSERT INTO content_items(title, type, platform, status, publish_at, tags_json, created_by) VALUES (?,?,?,?,?,?,?)',
    '为什么一线员工用 AI，先学这 3 件事', 'article', '公众号', 'published', isoAt(-10, 20), JSON.stringify(['一线', '办公提效']), owner.id);
  db.run('INSERT INTO content_items(title, type, platform, status, tags_json, note, created_by) VALUES (?,?,?,?,?,?,?)',
    '用 AI 做会议纪要的 5 个坑', 'article', '小红书', 'draft', JSON.stringify(['会议纪要']), '待补 2 个真实示例', owner.id);
  db.run('INSERT INTO content_items(title, type, platform, status, tags_json, note, created_by) VALUES (?,?,?,?,?,?,?)',
    '高管谈 AI 落地，先问这 4 个问题', 'video', '视频号', 'idea', JSON.stringify(['高管', '战略']), '选题会排期', owner.id);

  // 门户段落（合成、占位；讲师简介由主理人本人补充）
  [
    ['hero', '让 AI 在企业里真正落地', '面向一线员工、中层管理者与高层管理者的 AI 实战培训：讲得清、练得会、用得上。', 1],
    ['stats', '', '40+|服务企业客户\n120+|交付场次\n4.8|平均满意度（5 分制）\n3000+|覆盖学员', 2],
    ['about', '关于讲师', '对外简介占位：由主理人本人按对外口径补充（此处不代写个人履历）。', 3],
    ['contact', '联系与预约', '欢迎预约一次需求沟通：填写表单后通常在 1 个工作日内回复；也可先浏览课程、案例与学员评价。', 4],
    ['footer', '', '© 个人工作台 · 对外门户（演示数据，仅用于内部预览）', 5],
  ].forEach(([key, title, content, order]) => {
    db.run('INSERT INTO portal_sections(key, title, content_md, publish_state, sort_order, updated_at) VALUES (?,?,?,?,?,?)',
      key, title, content, 'public', order, now);
  });

  // 知识库
  const notes = [
    ['AI 培训需求访谈 8 问', '需求访谈', '1. 学员是谁（一线 / 中层 / 高层）？\n2. 当前最耗时的 3 件事？\n3. 已经用过哪些 AI 工具？\n4. 课后希望看到什么行为变化？\n5. 有没有不能碰的数据与合规要求？\n6. 能否提供 2–3 个真实业务样例？\n7. 场地网络与设备条件？\n8. 决策人会不会到场？'],
    ['工作坊 90 分钟节奏模板', '交付方法', '0–10 分钟：痛点共鸣与目标对齐\n10–35 分钟：演示 + 拆解\n35–65 分钟：分组实操\n65–80 分钟：成果展示与点评\n80–90 分钟：行动计划与答疑'],
    ['学员高频问题：提示词怎么写', '常见问题', '先给角色与目标，再给背景与样例，最后写清输出格式与校验标准。一次只让 AI 做一件事，复杂任务分步做。'],
    ['复盘：某头部券商中层管理场', '场次复盘', '做得好：实操演练占比 50%，每组产出可带回的管理清单。\n可改进：课前调研再提前 3 天，收集学员岗位场景。'],
    ['案例素材脱敏清单', '合规', '对外一律不出现客户全称、联系人姓名与联系方式；称呼统一为「某头部券商」「某制造集团」等；成果数字需经客户同意后公开。'],
    ['课纲评审 checklist', '交付方法', '是否按学员层级区分目标？\n是否有可带走的交付物？\n是否有 3 个以上真实业务案例？\n时长分配是否合理？\n是否留出足够的演练时间？'],
  ];
  for (const [title, category, body] of notes) {
    db.run('INSERT INTO notes(title, body_md, category, tags_json, visibility, created_by, updated_at) VALUES (?,?,?,?,?,?,?)',
      title, body, category, JSON.stringify([category]), 'internal', owner.id, now);
  }

  // 通知（给主理人）
  db.run('INSERT INTO notifications(user_id, type, title, body, link) VALUES (?,?,?,?,?)',
    owner.id, 'inquiry', '门户新增一条留资：某快消企业 · 张总', '高管 AI 战略工作坊，期望先约 30 分钟需求沟通。', '/app/crm/leads');
  db.run('INSERT INTO notifications(user_id, type, title, body, link) VALUES (?,?,?,?,?)',
    owner.id, 'delivery', '场次「某制造集团 · 一线班组长 AI 提效课」已确认排期', '开始时间：' + d2Start.slice(0, 10) + '，苏州。', '/app/delivery');

  // 指派与绑定（供权限预览：ops / editor / client / student 登录看差异）
  if (ops) {
    for (const [type, id] of [['client', c1], ['delivery', d1], ['delivery', d2], ['asset', a1], ['asset', a2]]) {
      db.run('INSERT OR IGNORE INTO assignments(user_id, resource_type, resource_id, created_by) VALUES (?,?,?,?)', ops.id, type, id, owner.id);
    }
  }
  if (editor) {
    for (const [type, id] of [['course', k1], ['course', k2], ['asset', a1], ['asset', a2]]) {
      db.run('INSERT OR IGNORE INTO assignments(user_id, resource_type, resource_id, created_by) VALUES (?,?,?,?)', editor.id, type, id, owner.id);
    }
  }
  if (clientUser) {
    db.run('INSERT OR IGNORE INTO client_bindings(user_id, client_id) VALUES (?,?)', clientUser.id, c1);
  }

  db.run(
    "INSERT INTO settings(key, value, updated_at) VALUES ('demo_seeded', '1', ?) ON CONFLICT(key) DO UPDATE SET value = '1', updated_at = excluded.updated_at",
    now
  );
}

if (require.main === module) {
  try {
    db.tx(() => seedDemo());
    console.log('[seed:demo] done');
  } finally {
    db.close();
  }
}

module.exports = { seedDemo };
