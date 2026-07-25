/**
 * initFn - 数据库初始化云函数
 * 职责：创建集合、建立索引、预置初始数据（收纳点、帮扶地区、知识库、管理员）
 * 部署后通过微信开发者工具云开发面板手动调用一次即可
 * 调用方式：wx.cloud.callFunction({ name: 'initFn', data: { action: 'initAll' } })
 */
const cloud = require('wx-server-sdk')
cloud.init({ env: cloud.DYNAMIC_CURRENT_ENV })
const db = cloud.database()
const _ = db.command

/**
 * 统一响应封装
 * code=0 成功，code!=0 失败
 */
function ok(data, message = '操作成功') {
  return { code: 0, message, data }
}
function fail(message, code = -1) {
  return { code, message, data: null }
}

/**
 * 需要初始化的集合清单（与数据库设计文档一致）
 */
const COLLECTIONS = [
  'users', 'products', 'orders', 'donations', 'certificates',
  'material_flows', 'fund_flows', 'collection_points', 'logistics',
  'help_areas', 'reviews', 'messages', 'knowledge_base', 'chat_history'
]

/**
 * 创建集合（若已存在则跳过）
 * 微信云数据库集合通过写入第一条数据自动创建
 */
async function ensureCollections() {
  const results = []
  for (const name of COLLECTIONS) {
    try {
      // 写入一条临时数据再删除，用以创建集合
      const res = await db.collection(name).add({ data: { _init: true, createTime: new Date() } })
      await db.collection(name).doc(res._id).remove()
      results.push({ collection: name, status: 'created' })
    } catch (e) {
      // 集合已存在或权限不足，标记为 existed
      results.push({ collection: name, status: 'existed', msg: e.errMsg })
    }
  }
  return results
}

/**
 * 安全清理：删除集合中匹配 where 的数据
 * 容错处理：清理旧数据是辅助操作，任何错误都不应中断初始化流程
 * 首次初始化时集合可能尚未创建，remove() 会抛 -502005 DATABASE_COLLECTION_NOT_EXIST
 * 微信云数据库错误码可能嵌套在 errMsg 字符串中，errCode 字段不固定，故采用全量捕获
 */
async function safeRemove(collectionName, whereQuery) {
  try {
    const res = await db.collection(collectionName).where(whereQuery).remove()
    return { ok: true, removed: res.stats ? res.stats.removed : 0 }
  } catch (e) {
    // 任何错误都跳过（集合不存在/权限不足/网络异常等），保证初始化主流程继续
    // 返回 skipped 标记便于日志追踪
    return { ok: true, removed: 0, skipped: true, msg: e.errMsg || String(e) }
  }
}

/**
 * 预置收纳点数据
 */
async function seedCollectionPoints() {
  const points = [
    {
      name: '学生宿舍A区大厅',
      address: 'A区1栋一楼',
      location: '宿舍A区1栋',
      openTime: '每日9:00-21:00',
      capacity: 200,
      currentLoad: 0,
      manager: '宿管张老师',
      longitude: 114.05,
      latitude: 22.60,
      status: 'active',
      createTime: new Date(),
      updateTime: new Date()
    },
    {
      name: '学生宿舍B区大厅',
      address: 'B区2栋一楼',
      location: '宿舍B区2栋',
      openTime: '每日9:00-21:00',
      capacity: 200,
      currentLoad: 0,
      manager: '宿管李老师',
      longitude: 114.06,
      latitude: 22.61,
      status: 'active',
      createTime: new Date(),
      updateTime: new Date()
    },
    {
      name: '学生事务中心',
      address: '行政楼一楼',
      location: '行政楼',
      openTime: '工作日9:00-17:00',
      capacity: 300,
      currentLoad: 0,
      manager: '事务中心王老师',
      longitude: 114.07,
      latitude: 22.62,
      status: 'active',
      createTime: new Date(),
      updateTime: new Date()
    }
  ]
  // 先清理旧的预置数据（避免重复初始化）；首次初始化集合可能不存在，用 safeRemove 容错
  await safeRemove('collection_points', { _seed: _.eq(true) })
  const tasks = points.map(p => db.collection('collection_points').add({ data: { ...p, _seed: true } }))
  const res = await Promise.all(tasks)
  return res.length
}

/**
 * 预置帮扶地区数据（溯源大屏地图点位用）
 */
async function seedHelpAreas() {
  const areas = [
    {
      province: '云南', city: '怒江', county: '福贡县',
      school: '福贡县第一中学', studentCount: 800,
      longitude: 98.85, latitude: 26.90,
      totalReceived: 0, batchCount: 0,
      description: '怒江峡谷深处，物资运输需翻越高黎贡山',
      createTime: new Date()
    },
    {
      province: '贵州', city: '毕节', county: '大方县',
      school: '大方县实验高级中学', studentCount: 1200,
      longitude: 105.61, latitude: 27.15,
      totalReceived: 0, batchCount: 0,
      description: '乌蒙山区，冬寒物资需求量大',
      createTime: new Date()
    },
    {
      province: '甘肃', city: '定西', county: '通渭县',
      school: '通渭县第一中学', studentCount: 1500,
      longitude: 105.24, latitude: 35.21,
      totalReceived: 0, batchCount: 0,
      description: '黄土高原沟壑区，教材读物紧缺',
      createTime: new Date()
    }
  ]
  await safeRemove('help_areas', { _seed: _.eq(true) })
  const tasks = areas.map(a => db.collection('help_areas').add({ data: { ...a, _seed: true } }))
  const res = await Promise.all(tasks)
  return res.length
}

/**
 * 预置RAG知识库初始数据（物品分类、价格台账、公益政策、物流标准）
 * 第5步接入AI能力时会向量检索这些知识
 */
async function seedKnowledgeBase() {
  const now = new Date()
  const knowledge = [
    // ===== 物品分类知识 =====
    {
      domain: 'category',
      title: '被褥床品分类说明',
      content: '被褥床品包括：棉被、床垫、枕头、床单、被套等。毕业季是最主要的捐赠物资类型，建议八成新以上方可捐赠。床垫类物资体积较大，需折叠后收纳。',
      keywords: ['被褥', '床垫', '枕头', '床品', '捐赠', '分类'],
      meta: { itemType: 'bedding' },
      updateTime: now
    },
    {
      domain: 'category',
      title: '教材书籍分类说明',
      content: '教材书籍包括：课本、参考书、笔记、工具书等。理工科教材更新快，建议捐赠近3年版本。书籍需保持完整无缺页，笔记类需字迹清晰。',
      keywords: ['教材', '书籍', '课本', '笔记', '捐赠', '分类'],
      meta: { itemType: 'book' },
      updateTime: now
    },
    {
      domain: 'category',
      title: '衣物分类说明',
      content: '衣物包括：外套、上衣、裤子、鞋帽等。要求清洗干净、无破损。贴身衣物不接受捐赠。冬装需求量大，夏装次之。',
      keywords: ['衣物', '外套', '衣服', '捐赠', '分类'],
      meta: { itemType: 'clothes' },
      updateTime: now
    },
    // ===== 价格台账知识（AI估价参考） =====
    {
      domain: 'price',
      title: '被褥床品价格参考',
      content: '九成新棉被：30-80元；九成新床垫：40-100元；枕头：5-20元；床单被套：10-30元。价格受品牌、尺寸、新旧影响。毕业季量大可适当下调。',
      keywords: ['被褥', '床垫', '价格', '估价', '二手'],
      meta: { itemType: 'bedding', priceRange: '5-100' },
      updateTime: now
    },
    {
      domain: 'price',
      title: '教材书籍价格参考',
      content: '教材类：原价2-3折，单本5-15元；参考书：原价3-4折；笔记：免费或1-5元。整套教材可打包出售，价格更优。',
      keywords: ['教材', '书籍', '价格', '估价', '二手'],
      meta: { itemType: 'book', priceRange: '1-30' },
      updateTime: now
    },
    {
      domain: 'price',
      title: '电子产品价格参考',
      content: '台灯：10-40元；小风扇：8-25元；充电宝：20-60元；耳机：视品牌而定。电子产品需确认可正常使用，附充电线更佳。',
      keywords: ['电子', '台灯', '风扇', '价格', '估价'],
      meta: { itemType: 'electronic', priceRange: '5-100' },
      updateTime: now
    },
    {
      domain: 'price',
      title: '自行车价格参考',
      content: '普通自行车：50-150元；山地车：100-300元；折叠车：80-200元。价格受品牌、成色、配件影响，建议附车锁和钥匙。',
      keywords: ['自行车', '单车', '价格', '估价', '二手'],
      meta: { itemType: 'bike', priceRange: '50-300' },
      updateTime: now
    },
    // ===== 公益政策知识 =====
    {
      domain: 'policy',
      title: '公益手续费使用说明',
      content: '闲益互通平台每笔二手交易收取1%手续费（最低0.1元），该费用全部纳入公益资金池，专款专用于捐赠物资的物流运输成本，不挪作他用。资金流水可在溯源大屏公开查询。',
      keywords: ['手续费', '公益', '资金', '物流', '政策'],
      meta: { feeRate: 0.01, minFee: 0.1 },
      updateTime: now
    },
    {
      domain: 'policy',
      title: '捐赠流程说明',
      content: '捐赠流程：1.选择物资类型；2.填写物资信息并上传照片；3.预约校内收纳点；4.送达收纳点由工作人员确认；5.物资归批运输；6.到达帮扶地区；7.发放给受助人并颁发电子证书。全程可在我的捐赠中查看溯源进度。',
      keywords: ['捐赠', '流程', '收纳点', '证书', '溯源'],
      meta: {},
      updateTime: now
    },
    {
      domain: 'policy',
      title: '电子公益证书说明',
      content: '当捐赠物资发放给受助人后，系统自动颁发电子公益证书，证书编号唯一，记录捐赠者姓名、物资类型、数量、重量及受助方。证书可在我的捐赠中查看，是公益贡献的永久凭证。',
      keywords: ['证书', '公益', '凭证', '捐赠'],
      meta: {},
      updateTime: now
    },
    // ===== 物流标准知识 =====
    {
      domain: 'logistics',
      title: '物流运输批次规则',
      content: '捐赠物资按批次运输，每批次累计重量达到30kg或满7天即发车。运输目的地根据帮扶地区需求匹配。物流轨迹实时回传至物资流转表，支持全程溯源。',
      keywords: ['物流', '批次', '运输', '重量', '溯源'],
      meta: { batchWeight: 30, batchDays: 7 },
      updateTime: now
    },
    // ===== 业务流程知识（第5步RAG补充） =====
    {
      domain: 'process',
      title: '发布闲置流程',
      content: '发布闲置流程：1.进入「二手市集」点击右下角发布按钮；2.上传1-9张商品图片；3.填写标题、分类、新旧程度、描述；4.选择自提地点；5.AI智能估价给出建议价；6.确认售价并发布。发布后可在「我的-我的闲置」管理上下架。',
      keywords: ['发布', '闲置', '上架', '流程', '卖东西'],
      meta: {},
      updateTime: now
    },
    {
      domain: 'process',
      title: '二手交易流程',
      content: '二手交易流程：买家下单→选择自提地点和时间→线下当面付款→卖家确认收款→买家确认收货→交易完成。手续费按交易金额1%收取（最低0.1元），自动纳入公益资金池。交易为校园闭环，仅限本校师生参与。',
      keywords: ['交易', '订单', '流程', '自提', '手续费'],
      meta: {},
      updateTime: now
    },
    {
      domain: 'process',
      title: '溯源查询说明',
      content: '溯源大屏展示两类数据：1.资金流（每笔手续费收入与物流支出明细）；2.物资流（每个批次从收纳到发放的5节点时间线）和帮扶地区地图。所有数据公开透明，可点击批次查看物流单号详情。',
      keywords: ['溯源', '大屏', '资金流', '物资流', '透明'],
      meta: {},
      updateTime: now
    },
    {
      domain: 'process',
      title: 'AI智能估价说明',
      content: 'AI智能估价基于三大数据源：1.校园历史成交价统计；2.知识库价格台账；3.物品图片视觉识别（新旧程度）。综合给出建议价、价格区间和分析说明。用户可采纳建议价或自行调整。',
      keywords: ['估价', 'AI', '智能', '价格', '建议'],
      meta: {},
      updateTime: now
    }
  ]
  await safeRemove('knowledge_base', { _seed: _.eq(true) })
  const tasks = knowledge.map(k => db.collection('knowledge_base').add({ data: { ...k, _seed: true } }))
  const res = await Promise.all(tasks)
  return res.length
}

/**
 * 创建管理员账号（需手动修改 studentId/name 为实际管理员信息）
 */
async function seedAdmin() {
  const adminOpenid = 'admin_placeholder_openid' // 部署后由管理员首次登录自动覆盖
  const existAdmin = await db.collection('users').where({ role: 'admin' }).get()
  if (existAdmin.data.length > 0) {
    return { status: 'existed', msg: '管理员账号已存在，跳过' }
  }
  await db.collection('users').add({
    data: {
      _openid: adminOpenid,
      studentId: 'admin',
      name: '平台管理员',
      college: '信息学院',
      grade: '管理员',
      phone: '',
      avatar: '',
      creditScore: 100,
      role: 'admin',
      status: 'active',
      createTime: new Date(),
      updateTime: new Date(),
      _seed: true
    }
  })
  return { status: 'created' }
}

/**
 * 预置测试学号（演示用，部署后可直接用这些学号登录）
 * 预置用户 _openid 为空，首次登录时会校验姓名并自动绑定当前微信 openid
 */
async function seedTestUsers() {
  const now = new Date()
  const testUsers = [
    { studentId: '2023000001', name: '张三', college: '软件学院', grade: '2023级' },
    { studentId: '2023000002', name: '李四', college: '软件学院', grade: '2023级' },
    { studentId: '2023000003', name: '王五', college: '信息学院', grade: '2023级' },
    { studentId: '2023000004', name: '赵六', college: '信息学院', grade: '2023级' },
    { studentId: '2023000005', name: '陈七', college: '管理学院', grade: '2023级' },
    { studentId: '2022001001', name: '林同学', college: '软件学院', grade: '2022级' },
    { studentId: '2022001002', name: '黄同学', college: '信息学院', grade: '2022级' },
    { studentId: '2021002001', name: '刘学长', college: '软件学院', grade: '2021级' },
    { studentId: '2021002002', name: '周学姐', college: '管理学院', grade: '2021级' },
    { studentId: '2020003001', name: '吴毕业生', college: '信息学院', grade: '2020级' }
  ]

  // 清理旧的预置测试用户（保留已绑定真实 openid 的用户）；首次初始化容错
  await safeRemove('users', {
    _seed: _.eq(true),
    role: _.neq('admin'),
    _openid: _.or([_.eq(''), _.exists(false)])
  })

  let inserted = 0
  for (const u of testUsers) {
    // 避免重复插入：学号已存在则跳过
    const exist = await db.collection('users').where({ studentId: u.studentId }).get()
    if (exist.data.length > 0) continue
    await db.collection('users').add({
      data: {
        _openid: '', // 空 openid，等待首次登录时绑定
        studentId: u.studentId,
        name: u.name,
        college: u.college,
        grade: u.grade,
        phone: '',
        avatar: '',
        creditScore: 100,
        role: 'student',
        status: 'active',
        createTime: now,
        updateTime: now,
        _seed: true
      }
    })
    inserted++
  }
  return { total: testUsers.length, inserted, skipped: testUsers.length - inserted }
}

// ========== 主入口：根据 action 路由 ==========
exports.main = async (event, context) => {
  const { action } = event

  try {
    switch (action) {
      case 'ensureCollections': {
        const data = await ensureCollections()
        return ok(data, '集合初始化完成')
      }
      case 'seedCollectionPoints': {
        const count = await seedCollectionPoints()
        return ok({ count }, `预置${count}个收纳点`)
      }
      case 'seedHelpAreas': {
        const count = await seedHelpAreas()
        return ok({ count }, `预置${count}个帮扶地区`)
      }
      case 'seedKnowledgeBase': {
        const count = await seedKnowledgeBase()
        return ok({ count }, `预置${count}条知识库数据`)
      }
      case 'seedAdmin': {
        const data = await seedAdmin()
        return ok(data, '管理员账号初始化完成')
      }
      case 'seedTestUsers': {
        const data = await seedTestUsers()
        return ok(data, `预置测试学号完成（新增${data.inserted}个，跳过${data.skipped}个）`)
      }
      case 'initAll': {
        // 一键全量初始化（每个步骤独立容错，单个失败不中断整体流程）
        const summary = {
          collections: null,
          collectionPointsCount: 0,
          helpAreasCount: 0,
          knowledgeCount: 0,
          admin: null,
          testUsers: null,
          errors: []
        }

        // 步骤1：创建集合
        try {
          summary.collections = await ensureCollections()
        } catch (e) {
          summary.errors.push({ step: 'ensureCollections', msg: e.errMsg || String(e) })
        }

        // 步骤2：预置收纳点
        try {
          summary.collectionPointsCount = await seedCollectionPoints()
        } catch (e) {
          summary.errors.push({ step: 'seedCollectionPoints', msg: e.errMsg || String(e) })
        }

        // 步骤3：预置帮扶地区
        try {
          summary.helpAreasCount = await seedHelpAreas()
        } catch (e) {
          summary.errors.push({ step: 'seedHelpAreas', msg: e.errMsg || String(e) })
        }

        // 步骤4：预置知识库
        try {
          summary.knowledgeCount = await seedKnowledgeBase()
        } catch (e) {
          summary.errors.push({ step: 'seedKnowledgeBase', msg: e.errMsg || String(e) })
        }

        // 步骤5：预置管理员
        try {
          summary.admin = await seedAdmin()
        } catch (e) {
          summary.errors.push({ step: 'seedAdmin', msg: e.errMsg || String(e) })
        }

        // 步骤6：预置测试学号
        try {
          summary.testUsers = await seedTestUsers()
        } catch (e) {
          summary.errors.push({ step: 'seedTestUsers', msg: e.errMsg || String(e) })
        }

        const msg = summary.errors.length === 0
          ? '全量初始化完成'
          : `初始化完成（${summary.errors.length}个步骤失败，详情见errors字段）`
        return ok(summary, msg)
      }
      default:
        return fail(`未知action: ${action}`)
    }
  } catch (err) {
    console.error('[initFn] error:', err)
    return fail(err.errMsg || err.message || '初始化失败')
  }
}
