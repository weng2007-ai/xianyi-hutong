/**
 * agentFn - AI智能体云函数（第5步核心）
 *
 * 六大AI能力实现：
 * 1. RAG本地知识库检索（基于 knowledge_base 集合，关键词召回+加权重排序）
 * 2. Function Calling函数调用（工具：估价/查订单/查捐赠/查溯源/发布引导）
 * 3. AI智能估价（独立接口，结合历史成交价 + 知识库价格台账）
 * 4. AI公益问答助手（chat 主入口，融合RAG+工具调用+CoT）
 * 5. Agent思维链拆解（prompt约束模型输出 <cot>思考过程</cot> 块）
 * 6. 多模态交互（图片识别物资类型 → 联合估价；语音转文字）
 *
 * 调用约定：event = { action, data }，返回 { code, message, data }
 */
const cloud = require('wx-server-sdk')
cloud.init({ env: cloud.DYNAMIC_CURRENT_ENV })
const db = cloud.database()
const _ = db.command

// ========== 工具函数 ==========
function ok(data, message = '操作成功') {
  return { code: 0, message, data }
}
function fail(message, code = -1) {
  return { code, message, data: null }
}

async function getUserByOpenid(openid) {
  const res = await db.collection('users').where({ _openid: openid }).get()
  return res.data[0] || null
}

// ========== 配置读取（实际部署应改为环境变量） ==========
// 智谱GLM-4-Flash：完全免费、无调用限制、支持图片识别
// 注册地址：https://bigmodel.cn → 控制台 → API管理 → 添加API Key
const AI_CONFIG = {
  modelApiUrl: 'https://open.bigmodel.cn/api/paas/v4/chat/completions',
  modelApiKey: process.env.MODEL_API_KEY || 'YOUR_ZHIPU_API_KEY',
  modelName: 'glm-4-flash',           // 文本模型（免费）
  visionModelName: 'glm-4v-flash',    // 视觉模型（免费，支持图片识别）
  ragTopK: 3
}

/**
 * 调用大模型（智谱GLM OpenAI兼容协议，使用 https 模块避免依赖）
 * @param {Object} params { messages, model, tools, temperature, vision }
 * @returns {Object} 模型返回结果 { content, tool_calls }
 */
function callModel(params) {
  return new Promise((resolve, reject) => {
    const https = require('https')
    const url = new URL(AI_CONFIG.modelApiUrl)
    // 是否为视觉请求（通过model名判断，或显式传vision:true）
    const isVision = params.vision === true || params.model === AI_CONFIG.visionModelName
    const model = params.model || (isVision ? AI_CONFIG.visionModelName : AI_CONFIG.modelName)
    const body = JSON.stringify({
      model,
      messages: params.messages,
      tools: params.tools || undefined,
      tool_choice: params.tools ? 'auto' : undefined,
      temperature: params.temperature || 0.7,
      max_tokens: params.maxTokens || (isVision ? 1000 : 1500)
    })

    const options = {
      hostname: url.hostname,
      path: url.pathname,
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${AI_CONFIG.modelApiKey}`,
        'Content-Length': Buffer.byteLength(body)
      }
    }

    const req = https.request(options, (res) => {
      let data = ''
      res.on('data', (chunk) => { data += chunk })
      res.on('end', () => {
        try {
          const json = JSON.parse(data)
          if (json.error) return reject(new Error(json.error.message || '模型调用失败'))
          resolve(json.choices[0].message)
        } catch (e) {
          reject(new Error('解析模型响应失败: ' + data.substring(0, 200)))
        }
      })
    })
    req.on('error', reject)
    // 视觉模型处理图片需要更长时间，给40秒；文本模型20秒
    req.setTimeout(isVision ? 40000 : 20000, () => { req.destroy(); reject(new Error('模型调用超时')) })
    req.write(body)
    req.end()
  })
}

// ============================================================
// 能力1：RAG本地知识库检索
// ============================================================
/**
 * 关键词召回 + 简易加权重排序
 * 实际生产可引入向量索引（如云数据库向量检索），此处采用关键词匹配简化实现
 * @param {string} query 用户问题
 * @param {string} domain 可选过滤：category/price/policy/process
 * @returns {Array} 命中的知识条目
 */
async function ragRetrieve(query, domain) {
  if (!query) return []
  // 中文分词简化：按2-3字滑窗提取关键词
  const keywords = extractKeywords(query)
  if (keywords.length === 0) return []

  // 构造查询：title/content/keywords 任一字段命中
  const orConds = []
  for (const kw of keywords) {
    orConds.push({ title: db.RegExp({ regexp: kw, options: 'i' }) })
    orConds.push({ content: db.RegExp({ regexp: kw, options: 'i' }) })
    orConds.push({ keywords: kw })
  }
  let where = _.or(orConds)
  if (domain) where = _.and([where, _.eq({ domain })])

  const res = await db.collection('knowledge_base')
    .where(where)
    .limit(20)
    .get()

  // 加权评分：title命中权重3，content命中权重1，keywords命中权重2
  const scored = res.data.map(item => {
    let score = 0
    for (const kw of keywords) {
      if (item.title && item.title.includes(kw)) score += 3
      if (item.content && item.content.includes(kw)) score += 1
      if (item.keywords && Array.isArray(item.keywords) && item.keywords.includes(kw)) score += 2
    }
    return { ...item, _score: score }
  }).filter(item => item._score > 0)
    .sort((a, b) => b._score - a._score)
    .slice(0, AI_CONFIG.ragTopK)

  return scored
}

/**
 * 中文关键词提取（简化版2-3字滑窗）
 */
function extractKeywords(text) {
  if (!text) return []
  const cleaned = text.replace(/[，。？！、\s]/g, '')
  const keywords = new Set()
  // 2字滑窗
  for (let i = 0; i < cleaned.length - 1; i++) {
    keywords.add(cleaned.substring(i, i + 2))
  }
  // 3字滑窗（更精准）
  for (let i = 0; i < cleaned.length - 2; i++) {
    keywords.add(cleaned.substring(i, i + 3))
  }
  return Array.from(keywords).slice(0, 10)
}

// ============================================================
// 能力2：Function Calling 工具定义
// ============================================================
const TOOLS = [
  {
    type: 'function',
    function: {
      name: 'estimate_price',
      description: '智能估价：根据物品细分品类、成色、使用时长计算二手建议售价。当用户问"XX能卖多少钱""帮我估价XX"时必须调用此工具，不要自己猜价格。',
      parameters: {
        type: 'object',
        properties: {
          category: {
            type: 'string',
            description: '物品细分品类，必须是以下之一：bedding_quilt(被子)、bedding_pad(床垫)、bedding_sheet(床单)、bedding_pillow(枕头)、book_textbook(教材)、book_novel(小说)、book_exam(考试资料)、bike_bicycle(自行车)、bike_ebike(电瓶车)、bike_skateboard(滑板)、elec_mouse(鼠标)、elec_keyboard(键盘)、elec_earphone(耳机)、elec_upan(U盘/硬盘)、elec_powerbank(充电宝)、elec_charger(充电器/数据线)、elec_lamp(台灯)、elec_fan(风扇)、elec_shaver(剃须刀)、elec_toothbrush(电动牙刷)、elec_calculator(计算器)、elec_hairdryer(吹风机)、elec_extension(插线板)、elec_phone(手机)、elec_tablet(平板)、elec_laptop(笔记本电脑)、elec_monitor(显示器)、daily_hualushui(花露水)、daily_washing(洗衣液)、daily_hanger(衣架)、daily_kettle(水壶)、daily_mirror(镜子)、daily_storage(收纳用品)、daily_umbrella(雨伞)、daily_cup(水杯/保温杯)、daily_bowl(饭盒/餐具)、daily_slippers(拖鞋)、daily_basket(脸盆/水桶)、cloth_bag(书包/背包)、cloth_clothes(衣服)、cloth_shoes(鞋子)、cloth_hat(帽子)、sport_racket(球拍)、sport_ball(球类)、sport_yoga(瑜伽垫/健身器材)、stationery_pen(笔/笔袋)、stationery_notebook(笔记本/本子)、stationery_desk(书架/桌面收纳)、game_cards(扑克牌/卡牌/桌游)、game_puzzle(拼图/积木/益智玩具)、food_snack(零食/食品)、food_drink(饮料/饮品)、other(其他)',
            enum: ['bedding_quilt','bedding_pad','bedding_sheet','bedding_pillow','book_textbook','book_novel','book_exam','bike_bicycle','bike_ebike','bike_skateboard','elec_mouse','elec_keyboard','elec_earphone','elec_upan','elec_powerbank','elec_charger','elec_lamp','elec_fan','elec_shaver','elec_toothbrush','elec_calculator','elec_hairdryer','elec_extension','elec_phone','elec_tablet','elec_laptop','elec_monitor','daily_hualushui','daily_washing','daily_hanger','daily_kettle','daily_mirror','daily_storage','daily_umbrella','daily_cup','daily_bowl','daily_slippers','daily_basket','cloth_bag','cloth_clothes','cloth_shoes','cloth_hat','sport_racket','sport_ball','sport_yoga','stationery_pen','stationery_notebook','stationery_desk','game_cards','game_puzzle','food_snack','food_drink','other']
          },
          condition: { type: 'string', description: '成色：new(全新未拆封)/nine(九成新，轻微使用)/old(有明显使用痕迹)', enum: ['new','nine','old'] },
          monthsUsed: { type: 'number', description: '使用时长（月），不知道填0' },
          description: { type: 'string', description: '物品描述，包括品牌、是否有瑕疵等' }
        },
        required: ['category', 'condition']
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'query_my_orders',
      description: '查询当前用户的订单列表（买家和卖家视角）',
      parameters: {
        type: 'object',
        properties: {
          role: { type: 'string', description: '视角：buyer-买家 / seller-卖家' },
          status: { type: 'string', description: '订单状态：pending/paid/received/cancelled' }
        }
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'query_my_donations',
      description: '查询当前用户的捐赠记录及证书',
      parameters: {
        type: 'object',
        properties: {
          status: { type: 'string', description: '捐赠状态：pending/shipped/arrived/distributed' }
        }
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'query_trace_summary',
      description: '查询公益溯源汇总数据：累计物资重量、帮扶地区、资金结余',
      parameters: { type: 'object', properties: {} }
    }
  },
  {
    type: 'function',
    function: {
      name: 'query_collection_points',
      description: '查询当前可用的公益物资收纳点列表',
      parameters: { type: 'object', properties: {} }
    }
  }
]

/**
 * 工具执行分发器
 * 根据工具名调用对应业务函数，返回结构化结果给模型
 */
async function executeTool(toolName, args, openid) {
  switch (toolName) {
    case 'estimate_price': return await toolEstimatePrice(args)
    case 'query_my_orders': return await toolQueryOrders(args, openid)
    case 'query_my_donations': return await toolQueryDonations(args, openid)
    case 'query_trace_summary': return await toolQueryTrace()
    case 'query_collection_points': return await toolQueryPoints()
    default: return { error: `未知工具: ${toolName}` }
  }
}

/**
 * 工具1：精确估价（与发布页共用同一套核心算法）
 * 根据细分品类、成色、使用时长、描述瑕疵计算建议价
 */
async function toolEstimatePrice(args) {
  const { category, condition, monthsUsed = 0, description = '' } = args
  const cond = ['new','nine','old'].includes(condition) ? condition : 'nine'
  const catInfo = CATEGORY_NEW_PRICE[category] || CATEGORY_NEW_PRICE.other

  // 1. 联网搜索新品价
  // 搜索关键词优化：other分类用description搜索，避免"其他"污染搜索结果
  const searchKeyword = category === 'other'
    ? (description || catInfo.label)
    : catInfo.label + (description ? ' ' + description.substring(0, 20) : '')
  const searchResult = await searchNewProductPrice(searchKeyword)
  let newPrice
  if (searchResult) {
    newPrice = { avg: searchResult.avg, min: searchResult.min, max: searchResult.max, source: searchResult.source }
  } else {
    newPrice = { avg: catInfo.avg, min: catInfo.min, max: catInfo.max, source: `${catInfo.label}参考价` }
  }

  // 2. 折旧计算
  const dep = calcDepreciation(cond, monthsUsed, description)
  let suggestPrice = Number((newPrice.avg * dep.midRate).toFixed(2))
  let lowPrice = Number((newPrice.avg * dep.lowRate).toFixed(2))
  let highPrice = Number((newPrice.avg * dep.highRate).toFixed(2))

  // 3. 历史成交校准
  let historyCount = 0, histAvg = 0
  try {
    const parentCat = getParentCategory(category)
    const childCats = CATEGORY_COMPAT[parentCat] || [category]
    const productsRes = await db.collection('products')
      .where({ category: db.command.in(childCats.concat([category, parentCat])), status: 'sold' })
      .field({ price: true, condition: true })
      .limit(50)
      .get()
    const sameCondPrices = productsRes.data
      .filter(p => p.condition === cond)
      .map(p => p.price)
      .filter(p => p != null)
    historyCount = productsRes.data.length
    if (sameCondPrices.length >= 3) {
      histAvg = sameCondPrices.reduce((s, p) => s + p, 0) / sameCondPrices.length
      suggestPrice = Number((suggestPrice * 0.7 + histAvg * 0.3).toFixed(2))
      lowPrice = Number((lowPrice * 0.7 + histAvg * 0.9 * 0.3).toFixed(2))
      highPrice = Number((highPrice * 0.7 + histAvg * 1.1 * 0.3).toFixed(2))
    }
  } catch (e) {}

  const condText = { new: '全新', nine: '九成新', old: '有使用痕迹' }[cond]
  return {
    itemName: catInfo.label,
    condition: condText,
    newPriceAvg: newPrice.avg,
    newPriceSource: newPrice.source,
    suggestPrice,
    lowPrice,
    highPrice,
    depRate: dep.midRate,
    depReasons: dep.reasons,
    historyCount,
    historyAvg: histAvg > 0 ? Number(histAvg.toFixed(2)) : null
  }
}

/**
 * 工具2：查询我的订单
 */
async function toolQueryOrders(args, openid) {
  if (!openid) return { error: '未登录' }
  const user = await getUserByOpenid(openid)
  if (!user) return { error: '用户不存在' }
  const where = {}
  if (args.role === 'buyer') where.buyerId = user.studentId
  else if (args.role === 'seller') where.sellerId = user.studentId
  else {
    where[_.or] = [{ buyerId: user.studentId }, { sellerId: user.studentId }]
  }
  if (args.status) where.status = args.status
  const res = await db.collection('orders').where(where).limit(10).get()
  return {
    total: res.data.length,
    list: res.data.map(o => ({
      orderNo: o.orderNo,
      productTitle: o.productTitle,
      amount: o.amount,
      status: o.status,
      role: o.buyerId === user.studentId ? '买家' : '卖家'
    }))
  }
}

/**
 * 工具3：查询我的捐赠
 */
async function toolQueryDonations(args, openid) {
  if (!openid) return { error: '未登录' }
  const user = await getUserByOpenid(openid)
  if (!user) return { error: '用户不存在' }
  const where = { donorId: user.studentId }
  if (args.status) where.status = args.status
  const res = await db.collection('donations').where(where).limit(10).get()
  const list = res.data.map(d => ({
    itemType: d.itemTypeText,
    quantity: d.quantity,
    weight: d.weight,
    status: d.status,
    pointName: d.pointName
  }))
  const totalWeight = res.data.reduce((s, d) => s + (d.weight || 0), 0)
  return { count: res.data.length, totalWeight, list }
}

/**
 * 工具4：查询溯源汇总
 */
async function toolQueryTrace() {
  const donationsRes = await db.collection('donations').get()
  const totalWeight = donationsRes.data.reduce((s, d) => s + (d.weight || 0), 0)
  const flowsRes = await db.collection('material_flows').where({ status: 'completed' }).get()
  const provinces = [...new Set(flowsRes.data.map(f => f.destProvince).filter(Boolean))]
  const fundIncomeRes = await db.collection('fund_flows').where({ type: 'income', source: 'trade_fee' }).get()
  const fundExpenseRes = await db.collection('fund_flows').where({ type: 'expense', source: 'logistics_cost' }).get()
  const totalIncome = fundIncomeRes.data.reduce((s, f) => s + (f.amount || 0), 0)
  const totalExpense = fundExpenseRes.data.reduce((s, f) => s + (f.amount || 0), 0)
  return {
    totalDonationWeight: totalWeight.toFixed(1),
    donationCount: donationsRes.data.length,
    helpAreaCount: provinces.length,
    fundIncome: totalIncome.toFixed(2),
    fundExpense: totalExpense.toFixed(2),
    fundBalance: (totalIncome - totalExpense).toFixed(2)
  }
}

/**
 * 工具5：查询收纳点
 */
async function toolQueryPoints() {
  const res = await db.collection('collection_points').where({ status: 'active' }).get()
  return {
    count: res.data.length,
    list: res.data.map(p => ({
      name: p.name,
      location: p.location,
      currentLoad: p.currentLoad,
      capacity: p.capacity,
      remaining: p.capacity - p.currentLoad
    }))
  }
}

// ============================================================
// 能力3+4+5：AI对话主入口（RAG + Function Calling + CoT）
// ============================================================
/**
 * chat 主入口
 * data: { sessionId, message, messageType, imageFileId, history }
 * 流程：
 *   1. RAG检索相关知识
 *   2. 构造prompt（含系统角色 + RAG知识 + 思维链约束）
 *   3. 调用模型（带Function Calling工具列表）
 *   4. 若模型触发工具调用 → 执行工具 → 二次调用模型生成最终回复
 *   5. 解析回复中的 <cot>...</cot> 块
 *   6. 返回 { content, cotSteps, toolCalled }
 */
async function chat(data, openid) {
  const { message, messageType = 'text', imageFileId, history = [] } = data
  if (!message && !imageFileId) return fail('消息内容不能为空')

  // 1. RAG 检索相关知识
  const ragResults = await ragRetrieve(message || '', null)
  const ragContext = ragResults.length > 0
    ? ragResults.map((k, i) => `【知识${i + 1}】${k.title}\n${k.content}`).join('\n\n')
    : ''

  // 2. 构造系统prompt
  const systemPrompt = buildSystemPrompt(ragContext, openid ? '已登录用户' : '游客')

  // 3. 构造消息列表（含历史上下文）
  const messages = [{ role: 'system', content: systemPrompt }]

  // 加入历史上下文（最多保留N轮）
  const recentHistory = history.slice(-AI_CONFIG.ragTopK * 3)
  for (const h of recentHistory) {
    messages.push({ role: h.role, content: h.content })
  }

  // 4. 处理图片消息：先视觉识别 → 再精确估价
  if (messageType === 'image' && imageFileId) {
    return await chatImageValuation(data, openid, messages, ragResults)
  } else {
    messages.push({ role: 'user', content: message })
  }

  try {
    // 5. 第一次调用模型（可能触发工具调用）
    let modelRes = await callModel({
      messages,
      tools: TOOLS,
      temperature: 0.5
    })

    const toolCalled = []
    // 6. 若模型触发工具调用，执行工具并二次生成
    if (modelRes.tool_calls && modelRes.tool_calls.length > 0) {
      messages.push(modelRes)

      for (const call of modelRes.tool_calls) {
        const toolName = call.function.name
        let args = {}
        try { args = JSON.parse(call.function.arguments || '{}') } catch (e) { args = {} }
        const toolResult = await executeTool(toolName, args, openid)
        toolCalled.push({ name: toolName, args, result: toolResult })
        messages.push({
          role: 'tool',
          tool_call_id: call.id,
          content: JSON.stringify(toolResult)
        })
      }

      // 估价工具返回后，追加指令让回复更自然，不提工具、不提技术术语
      messages.push({
        role: 'user',
        content: '请根据以上工具返回的数据，用自然友好的口语化中文回复用户。要求：1)不要提"工具""调用"等词，直接给结果；2)估价类问题直接说建议售价和区间，不要提"折旧率""新品参考价倍数"等技术术语，简单说明依据即可；3)语气亲切；4)长度适中。'
      })

      modelRes = await callModel({
        messages,
        temperature: 0.7
      })
    }

    const { content, cotSteps } = parseCoT(modelRes.content || '')

    return ok({
      content,
      cotSteps,
      toolCalled,
      ragUsed: ragResults.length > 0,
      ragSources: ragResults.map(k => k.title)
    })
  } catch (err) {
    console.error('[agentFn.chat] 模型调用失败：', err)
    return ok({
      content: buildFallbackReply(message, ragResults),
      cotSteps: ['模型调用失败', '启用RAG规则化兜底回复'],
      toolCalled: [],
      ragUsed: ragResults.length > 0,
      ragSources: ragResults.map(k => k.title),
      fallback: true
    })
  }
}

/**
 * 图片估价专用流程：视觉识别 → 精确估价 → AI生成自然语言回复
 * 不依赖视觉模型直接输出价格，而是：
 * 1. 视觉模型识别物品类型+成色
 * 2. 匹配到细分品类，调用 valuate 的核心逻辑算价格
 * 3. 让文本模型基于结构化结果生成自然回复
 */
async function chatImageValuation(data, openid, baseMessages, ragResults) {
  const { imageFileId } = data
  const toolCalled = []
  const cotSteps = []
  let imageBase64Url = ''
  try {
    // 下载云存储图片并转base64（比URL方式更可靠，不受图片大小和下载超时影响）
    const downloadRes = await cloud.downloadFile({ fileID: imageFileId })
    const imageBuffer = downloadRes.fileContent
    // base64编码，并加上data URL前缀
    const base64 = imageBuffer.toString('base64')
    // 根据文件头判断图片类型
    let mimeType = 'image/jpeg'
    if (imageBuffer[0] === 0x89 && imageBuffer[1] === 0x50) mimeType = 'image/png'
    else if (imageBuffer[0] === 0x47 && imageBuffer[1] === 0x49) mimeType = 'image/gif'
    else if (imageBuffer[0] === 0x42 && imageBuffer[1] === 0x4D) mimeType = 'image/bmp'
    else if (imageBuffer[0] === 0x52 && imageBuffer[1] === 0x49) mimeType = 'image/webp'
    imageBase64Url = `data:${mimeType};base64,${base64}`
    cotSteps.push(`图片已加载（${(imageBuffer.length / 1024).toFixed(0)}KB）`)
  } catch (e) {
    console.warn('下载图片失败：', e)
    return ok({ content: '图片加载失败，请重新上传。', cotSteps: [], toolCalled: [], fallback: true })
  }

  try {
    // Step1: 视觉模型识别物品（只识别，不估价）
    cotSteps.push('视觉模型识别图片中物品')
    const visionRes = await callModel({
      model: AI_CONFIG.visionModelName,
      messages: [{
        role: 'user',
        content: [
          {
            type: 'text',
            text: `请仔细观察这张图片，识别图中的物品。这是校园二手交易场景，请重点识别学生常用物品。

严格按照以下JSON格式回复（只输出JSON，不要输出其他任何文字、解释或markdown标记）：
{
  "itemType": "必须从下面的枚举列表中选一个最匹配的，只填key不要填中文名：
bedding_quilt(被子)、bedding_pad(床垫)、bedding_sheet(床单)、bedding_pillow(枕头)
book_textbook(教材/课本)、book_novel(小说/课外书)、book_exam(考研/四六级/考试资料)
bike_bicycle(自行车)、bike_ebike(电瓶车/电动车)、bike_skateboard(滑板/滑板车)
elec_mouse(鼠标)、elec_keyboard(键盘)、elec_earphone(耳机/耳麦)、elec_upan(U盘/移动硬盘)、elec_powerbank(充电宝)、elec_charger(充电器/数据线)、elec_lamp(台灯)、elec_fan(小风扇)、elec_shaver(剃须刀)、elec_toothbrush(电动牙刷)、elec_calculator(计算器)、elec_hairdryer(吹风机)、elec_extension(插线板/排插)
elec_phone(手机)、elec_tablet(平板)、elec_laptop(笔记本电脑)、elec_monitor(显示器)
daily_hualushui(花露水)、daily_washing(洗衣液/洗衣粉)、daily_hanger(衣架)、daily_kettle(水壶/热水壶)、daily_mirror(镜子)、daily_storage(收纳盒/收纳箱)、daily_umbrella(雨伞/遮阳伞)、daily_cup(水杯/保温杯/杯子)、daily_bowl(饭盒/餐具/碗)、daily_slippers(拖鞋)、daily_basket(脸盆/水桶/盆)
cloth_bag(书包/背包/双肩包)、cloth_clothes(衣服/T恤/外套)、cloth_shoes(鞋子/运动鞋)、cloth_hat(帽子)
sport_racket(羽毛球拍/网球拍)、sport_ball(篮球/足球/排球)、sport_yoga(瑜伽垫/健身器材)
stationery_pen(笔/笔袋/文具盒)、stationery_notebook(笔记本/本子/便签)、stationery_desk(书架/桌面收纳/文具)
game_cards(扑克牌/卡牌/桌游/棋类)、game_puzzle(拼图/积木/益智玩具)
food_snack(零食/食品/小吃)、food_drink(饮料/饮品/奶茶/咖啡)
other(其他)",
  "itemName": "物品的具体中文名称（如：扑克牌、乐事薯片、罗技无线鼠标、天堂折叠雨伞）",
  "condition": "新旧程度（只能填new/nine/old之一）：new=全新未拆封/未使用，nine=九成新/轻微使用痕迹/功能完好，old=明显使用痕迹/旧/有瑕疵",
  "brand": "品牌（能识别就填具体品牌如乐事/罗技/小米，看不出填未知）",
  "description": "外观详细描述：颜色、规格、是否有破损/划痕/污渍、包装是否完整、新旧程度的具体判断依据"
}`
          },
          { type: 'image_url', image_url: { url: imageBase64Url } }
        ]
      }],
      temperature: 0.1,
      maxTokens: 800
    })

    const visionText = visionRes.content || '{}'
    cotSteps.push(`视觉识别原始输出：${visionText.substring(0, 300)}`)

    // 解析视觉模型返回的JSON
    let recognized = {}
    try {
      const jsonMatch = visionText.match(/\{[\s\S]*\}/)
      if (jsonMatch) recognized = JSON.parse(jsonMatch[0])
    } catch (e) {
      console.warn('解析视觉模型JSON失败：', e.message, '原始：', visionText)
    }

    // 识别结果容错 + 关键词映射（防止模型返回中文名或选错分类）
    let category = 'other'
    if (recognized.itemType && CATEGORY_NEW_PRICE[recognized.itemType]) {
      category = recognized.itemType
    } else {
      // 如果模型没返回正确的key，尝试用itemName+description做关键词匹配
      const matchText = (recognized.itemName || '') + ' ' + (recognized.description || '')
      const keywordMap = [
        [/伞|umbrella/i, 'daily_umbrella'],
        [/杯|保温杯|水杯|cup|bottle/i, 'daily_cup'],
        [/鼠标|mouse/i, 'elec_mouse'],
        [/键盘|keyboard/i, 'elec_keyboard'],
        [/耳机|earphone|headset/i, 'elec_earphone'],
        [/充电宝|powerbank/i, 'elec_powerbank'],
        [/充电器|数据线|charger|cable/i, 'elec_charger'],
        [/台灯|lamp/i, 'elec_lamp'],
        [/风扇|fan/i, 'elec_fan'],
        [/手机|phone/i, 'elec_phone'],
        [/平板|tablet/i, 'elec_tablet'],
        [/笔记本|电脑|laptop/i, 'elec_laptop'],
        [/显示器|monitor/i, 'elec_monitor'],
        [/U[Pp]盘|硬盘|hard.?disk/i, 'elec_upan'],
        [/剃须刀|shaver/i, 'elec_shaver'],
        [/电动牙刷|toothbrush/i, 'elec_toothbrush'],
        [/计算器|calculator/i, 'elec_calculator'],
        [/吹风机|hairdryer|hair.?dryer/i, 'elec_hairdryer'],
        [/插线板|排插|插排|extension/i, 'elec_extension'],
        [/花露水/i, 'daily_hualushui'],
        [/洗衣|washing/i, 'daily_washing'],
        [/衣架|hanger/i, 'daily_hanger'],
        [/壶|kettle/i, 'daily_kettle'],
        [/镜子|mirror/i, 'daily_mirror'],
        [/收纳|storage/i, 'daily_storage'],
        [/饭盒|碗|餐具|bowl/i, 'daily_bowl'],
        [/拖鞋|slipper/i, 'daily_slippers'],
        [/盆|桶|basket/i, 'daily_basket'],
        [/书包|背包|bag|backpack/i, 'cloth_bag'],
        [/衣服|T恤|外套|cloth|shirt|jacket/i, 'cloth_clothes'],
        [/鞋|shoe/i, 'cloth_shoes'],
        [/帽|hat/i, 'cloth_hat'],
        [/球拍|racket/i, 'sport_racket'],
        [/篮球|足球|排球|ball/i, 'sport_ball'],
        [/瑜伽|健身|yoga/i, 'sport_yoga'],
        [/被子|quilt|comforter/i, 'bedding_quilt'],
        [/床垫|pad|mattress/i, 'bedding_pad'],
        [/床单|sheet/i, 'bedding_sheet'],
        [/枕头|pillow/i, 'bedding_pillow'],
        [/教材|课本|textbook/i, 'book_textbook'],
        [/小说|novel/i, 'book_novel'],
        [/考研|四六级|考试|exam/i, 'book_exam'],
        [/自行车|bicycle|bike/i, 'bike_bicycle'],
        [/电瓶车|电动车|ebike|e-bike/i, 'bike_ebike'],
        [/滑板|skateboard/i, 'bike_skateboard'],
        // 文具类
        [/笔袋|笔盒|文具盒|pen.?case/i, 'stationery_pen'],
        [/钢笔|圆珠笔|中性笔|签字笔|\bpen\b/i, 'stationery_pen'],
        [/笔记本|本子|便签|notebook|notepad/i, 'stationery_notebook'],
        [/书架|桌面收纳|文具|stationery|desk.?organ/i, 'stationery_desk'],
        // 娱乐类
        [/扑克|卡牌|桌游|棋|poker|card|chess/i, 'game_cards'],
        [/拼图|积木|魔方|puzzle|rubik/i, 'game_puzzle'],
        // 食品类
        [/零食|薯片|饼干|巧克力|糖果|食品|snack|food/i, 'food_snack'],
        [/饮料|奶茶|咖啡|可乐|矿泉水|饮品|drink|beverage|coffee|tea/i, 'food_drink']
      ]
      for (const [regex, cat] of keywordMap) {
        if (regex.test(matchText)) {
          category = cat
          break
        }
      }
    }
    const cond = ['new', 'nine', 'old'].includes(recognized.condition) ? recognized.condition : 'nine'
    const itemName = recognized.itemName || CATEGORY_NEW_PRICE[category]?.label || '物品'
    const description = recognized.description || ''
    const brand = recognized.brand || '未知'

    // Step2: 调用精确估价算法（与发布页相同的核心逻辑）
    cotSteps.push(`精确估价：品类=${category}, 成色=${cond}`)
    const catInfo = CATEGORY_NEW_PRICE[category] || CATEGORY_NEW_PRICE.other
    // 搜索关键词优化：other分类只用itemName搜索，避免"其他"污染搜索结果
    const searchKeyword = category === 'other' ? itemName : `${itemName} ${catInfo.label}`
    const searchResult = await searchNewProductPrice(searchKeyword)

    let newPrice
    if (searchResult) {
      newPrice = { avg: searchResult.avg, min: searchResult.min, max: searchResult.max, source: searchResult.source }
    } else {
      newPrice = { avg: catInfo.avg, min: catInfo.min, max: catInfo.max, source: `${catInfo.label}参考价` }
    }

    const months = extractUsageMonths(description)
    const dep = calcDepreciation(cond, months, description)
    let suggestPrice = Number((newPrice.avg * dep.midRate).toFixed(2))
    let lowPrice = Number((newPrice.avg * dep.lowRate).toFixed(2))
    let highPrice = Number((newPrice.avg * dep.highRate).toFixed(2))

    // 查询历史成交价校准
    let historyCount = 0
    let historyInfo = ''
    try {
      const parentCat = getParentCategory(category)
      const childCats = CATEGORY_COMPAT[parentCat] || [category]
      const productsRes = await db.collection('products')
        .where({ category: db.command.in(childCats.concat([category, parentCat])), status: 'sold' })
        .field({ price: true, condition: true })
        .limit(50)
        .get()
      const sameCondPrices = productsRes.data
        .filter(p => p.condition === cond)
        .map(p => p.price)
        .filter(p => p != null)
      historyCount = productsRes.data.length
      if (sameCondPrices.length >= 3) {
        const histAvg = sameCondPrices.reduce((s, p) => s + p, 0) / sameCondPrices.length
        suggestPrice = Number((suggestPrice * 0.7 + histAvg * 0.3).toFixed(2))
        lowPrice = Number((lowPrice * 0.7 + histAvg * 0.9 * 0.3).toFixed(2))
        highPrice = Number((highPrice * 0.7 + histAvg * 1.1 * 0.3).toFixed(2))
        historyInfo = `（参考了${sameCondPrices.length}笔同成色历史成交均价¥${histAvg.toFixed(2)}校准）`
      }
    } catch (e) {
      console.warn('[chatImageValuation] 历史成交查询失败：', e.message)
    }

    toolCalled.push({ name: 'visual_recognize', args: { category, cond }, result: { itemName, brand } })
    toolCalled.push({ name: 'price_calc', args: { category }, result: { suggestPrice, lowPrice, highPrice } })
    cotSteps.push(`估价结果：建议¥${suggestPrice}，区间¥${lowPrice}-¥${highPrice}`)

    // Step3: 用文本模型生成自然回复（把结构化估价数据给它）
    const condText = { new: '全新', nine: '九成新', old: '有使用痕迹' }[cond] || cond
    const valuationData = `【物品识别】
- 物品名称：${itemName}
- 品牌：${brand}
- 成色判断：${condText}
- 外观描述：${description || '无明显瑕疵'}

【估价数据】
- 新品市场价：约¥${newPrice.avg}（${newPrice.source}）
- 建议售价：¥${suggestPrice}
- 合理价格区间：¥${lowPrice} ~ ¥${highPrice}
- 定价说明：${condText}物品参考二手市场行情${dep.reasons.length > 0 ? '，' + dep.reasons.join('，') : ''}
${historyInfo}`

    const replyMessages = [
      ...baseMessages,
      { role: 'user', content: `用户上传了一张图片，以下是物品识别和估价结果，请用自然、友好、口语化的语言回复用户。

${valuationData}

要求：
1. 开头说明识别到什么物品、成色如何
2. 直接给出建议售价和价格区间，不要说"折旧系数""折旧率"等技术术语
3. 简单说明定价依据（参考新品价、当前成色、二手行情）
4. 给出1-2句定价小建议（如急于出手可定低点，不急可挂区间上限）
5. 不要使用<cot>标签，不要提工具调用
6. 语气亲切，长度适中（100字左右）` }
    ]

    const finalRes = await callModel({
      messages: replyMessages,
      temperature: 0.6,
      maxTokens: 600
    })

    const replyContent = finalRes.content || `📦 识别结果：${itemName}（${condText}）\n💰 建议售价：¥${suggestPrice}\n📊 价格区间：¥${lowPrice} ~ ¥${highPrice}\n新品参考价约¥${newPrice.avg}，按${condText}折旧计算。${historyInfo}`

    return ok({
      content: replyContent,
      cotSteps,
      toolCalled,
      ragUsed: ragResults.length > 0,
      ragSources: ragResults.map(k => k.title)
    })
  } catch (err) {
    console.error('[chatImageValuation] 图片估价失败：', err)
    cotSteps.push('图片估价流程异常：' + err.message)
    // 失败兜底：不直接说失败，尝试用规则给出大致参考
    return ok({
      content: '图片识别遇到问题，请您描述一下物品类型和新旧程度，我帮您估价。例如"九成新的无线鼠标能卖多少钱"。',
      cotSteps,
      toolCalled,
      ragUsed: ragResults.length > 0,
      ragSources: ragResults.map(k => k.title),
      fallback: true
    })
  }
}

/**
 * 构造系统prompt（含RAG知识 + 思维链约束 + Function Calling提示）
 */
function buildSystemPrompt(ragContext, userStatus) {
  let prompt = `你是"闲益互通"校园闲置流转&公益捐赠溯源小程序的AI助手。

【你的核心能力】
1. 解答校园二手交易、公益捐赠、物资溯源相关问题
2. **智能估价（最重要）**：当用户问"XX能卖多少钱""帮我估价""XX值多少"时，你必须调用 estimate_price 工具，绝不能自己编造价格。需要先判断物品属于哪个细分品类（如鼠标是elec_mouse、键盘是elec_keyboard、手机是elec_phone），判断成色（九成新选nine、全新选new、有明显痕迹选old），然后调用工具获取准确估价。
3. 通过工具查询用户的订单、捐赠、溯源数据
4. 引导用户发布闲置、参与捐赠

【估价品类对照表（必须严格使用这些key，不要自创）】
- 床品：bedding_quilt(被子)、bedding_pad(床垫)、bedding_sheet(床单)、bedding_pillow(枕头)
- 书籍：book_textbook(教材)、book_novel(小说)、book_exam(考试资料)
- 代步：bike_bicycle(自行车)、bike_ebike(电瓶车)、bike_skateboard(滑板)
- 小电子：elec_mouse(鼠标)、elec_keyboard(键盘)、elec_earphone(耳机)、elec_upan(U盘/硬盘)、elec_powerbank(充电宝)、elec_charger(充电器/数据线)、elec_lamp(台灯)、elec_fan(风扇)、elec_shaver(剃须刀)、elec_toothbrush(电动牙刷)、elec_calculator(计算器)、elec_hairdryer(吹风机)、elec_extension(插线板)
- 大电子：elec_phone(手机)、elec_tablet(平板)、elec_laptop(笔记本电脑)、elec_monitor(显示器)
- 日用品：daily_hualushui(花露水)、daily_washing(洗衣液)、daily_hanger(衣架)、daily_kettle(水壶)、daily_mirror(镜子)、daily_storage(收纳用品)、daily_umbrella(雨伞)、daily_cup(水杯/保温杯)、daily_bowl(饭盒/餐具)、daily_slippers(拖鞋)、daily_basket(脸盆/水桶)
- 服饰包：cloth_bag(书包/背包)、cloth_clothes(衣服)、cloth_shoes(鞋子)、cloth_hat(帽子)
- 运动：sport_racket(球拍)、sport_ball(球类)、sport_yoga(瑜伽垫/健身器材)
- 文具：stationery_pen(笔/笔袋)、stationery_notebook(笔记本/本子)、stationery_desk(书架/桌面收纳)
- 娱乐：game_cards(扑克牌/卡牌/桌游)、game_puzzle(拼图/积木/益智玩具)
- 食品：food_snack(零食/食品)、food_drink(饮料/饮品)
- 其他：other(其他)

【成色判断标准】
- new：全新未拆封，或仅拆封未使用
- nine：九成新，轻微使用痕迹，功能完好，外观接近新
- old：有明显使用痕迹、磨损、划痕、掉漆，或使用超过1年

【思维链要求】
在回答用户问题前，必须先用 <cot></cot> 标签包裹你的思考过程，包括：识别用户意图、决定是否调用工具、组织回答逻辑。然后再输出给用户看的最终回复。示例：
<cot>
1. 识别意图：用户想估价一个九成新鼠标
2. 决策：调用 estimate_price 工具，category=elec_mouse, condition=nine
3. 组织回复：基于工具返回结果给出建议价和区间
</cot>
根据估价结果，这个九成新鼠标的建议售价约XX元...（最终回复内容）

【约束】
- 回复简洁实用，避免冗长
- 涉及价格时**必须**调用 estimate_price 工具，绝对不要自己估价格！
- 涉及具体订单/捐赠数据时必须调用对应工具查询，不要编造
- 用户未登录时不要调用需要身份的工具（query_my_orders/query_my_donations）
- 估价回复必须包含：建议售价、价格区间、新品参考价、折旧说明
- 当前用户状态：${userStatus}`

  if (ragContext) {
    prompt += `\n\n【RAG知识库参考】\n以下是检索到的相关知识，请优先参考：\n${ragContext}`
  }

  return prompt
}

/**
 * 解析思维链
 * 提取 <cot>...</cot> 块作为思考步骤，剩余作为最终回复
 */
function parseCoT(text) {
  const cotMatch = text.match(/<cot>([\s\S]*?)<\/cot>/)
  let cotSteps = []
  let content = text

  if (cotMatch) {
    const cotText = cotMatch[1].trim()
    // 按行/数字序号拆分为步骤
    cotSteps = cotText.split(/\n+/)
      .map(line => line.replace(/^\d+[\.\、\)]?\s*/, '').trim())
      .filter(line => line.length > 0)
    // 移除cot块，得到最终回复
    content = text.replace(/<cot>[\s\S]*?<\/cot>/, '').trim()
  }

  return { content, cotSteps }
}

/**
 * 模型调用失败时的RAG兜底回复
 */
function buildFallbackReply(query, ragResults) {
  if (ragResults.length > 0) {
    const top = ragResults[0]
    return `根据知识库信息：\n\n${top.content}\n\n（注：AI模型暂不可用，以上为RAG知识库直接返回）`
  }
  // 基于关键词的规则化回复
  if (query && (query.includes('捐赠') || query.includes('捐'))) {
    return '感谢您的公益之心！您可在「公益募捐」页面选择物资类型、填写描述、预约收纳点完成捐赠，物资发放后将获得电子证书。'
  }
  if (query && (query.includes('估价') || query.includes('多少钱'))) {
    return '智能估价功能需要AI模型支持，当前暂不可用。您可参考同类商品的历史成交价自行定价。'
  }
  if (query && (query.includes('订单') || query.includes('买'))) {
    return '您可在「我的-我的订单」中查看订单状态。'
  }
  return '抱歉，AI助手暂时不可用，请稍后再试。您也可以直接浏览首页或使用各功能页面。'
}

// ============================================================
// 能力3：AI智能估价（独立接口，供 market-publish 调用）
// 方案：联网搜索新品市场价 + 规则化折旧算法
// 不依赖大模型 API Key，价格真实可靠
// ============================================================

/**
 * 联网搜索商品新品价格（无需API Key，直接爬取网页）
 * 并行搜索必应网页 + 京东搜索页，从HTML中提取真实价格
 * @param {string} keyword 搜索关键词（商品标题或分类名）
 * @returns {Promise<{avg:number, min:number, max:number, count:number, source:string}|null>}
 */
async function searchNewProductPrice(keyword) {
  if (!keyword) return null

  // 并行发起两个搜索请求
  const [bingPrices, jdPrices] = await Promise.all([
    searchBingWeb(keyword),
    searchJingDong(keyword)
  ])

  // 合并所有价格
  const allPrices = [...(bingPrices || []), ...(jdPrices || [])]
  if (allPrices.length === 0) {
    console.warn('[searchNewProductPrice] 两个来源均未提取到价格')
    return null
  }

  // 去极值：去掉最高最低各15%后取均值
  allPrices.sort((a, b) => a - b)
  const trim = Math.floor(allPrices.length * 0.15)
  const valid = allPrices.slice(trim, allPrices.length - trim || allPrices.length)
  const arr = valid.length > 0 ? valid : allPrices
  const sum = arr.reduce((s, p) => s + p, 0)

  return {
    avg: Number((sum / arr.length).toFixed(2)),
    min: arr[0],
    max: arr[arr.length - 1],
    count: allPrices.length,
    source: `联网搜索(必应${bingPrices.length}条+京东${jdPrices.length}条)`
  }
}

/**
 * 搜索必应网页版（无需API Key，直接爬取HTML）
 * 从搜索结果摘要中提取价格
 */
function searchBingWeb(keyword) {
  return new Promise((resolve) => {
    const https = require('https')
    const query = encodeURIComponent(keyword + ' 价格 多少钱 全新')
    const options = {
      hostname: 'www.bing.com',
      path: `/search?q=${query}&setlang=zh-CN&cc=CN&count=20`,
      method: 'GET',
      headers: {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
        'Accept-Language': 'zh-CN,zh;q=0.9',
        'Accept': 'text/html,application/xhtml+xml'
      }
    }

    const req = https.request(options, (res) => {
      let data = ''
      // 京东/必应返回的可能是gzip，设置编码
      res.setEncoding('utf-8')
      res.on('data', (chunk) => { data += chunk })
      res.on('end', () => {
        try {
          resolve(extractPricesFromHtml(data))
        } catch (e) {
          console.warn('[searchBingWeb] 解析失败：', e.message)
          resolve([])
        }
      })
    })
    req.on('error', (e) => {
      console.warn('[searchBingWeb] 请求失败：', e.message)
      resolve([])
    })
    req.setTimeout(6000, () => { req.destroy(); resolve([]) })
    req.end()
  })
}

/**
 * 搜索京东商品列表页（无需登录，直接爬取HTML）
 * 京东价格在 <i>￥</i><em>99.00</em> 或 data-price="99" 中
 */
function searchJingDong(keyword) {
  return new Promise((resolve) => {
    const https = require('https')
    const query = encodeURIComponent(keyword)
    const options = {
      hostname: 'search.jd.com',
      path: `/Search?keyword=${query}&enc=utf-8&wq=${query}`,
      method: 'GET',
      headers: {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
        'Accept-Language': 'zh-CN,zh;q=0.9',
        'Accept': 'text/html,application/xhtml+xml',
        'Cookie': '' // 京东不登录也能看搜索页
      }
    }

    const req = https.request(options, (res) => {
      let data = ''
      res.setEncoding('utf-8')
      res.on('data', (chunk) => { data += chunk })
      res.on('end', () => {
        try {
          const prices = []
          // 京东价格格式1：<i>￥</i><em>99.00</em>
          const jdRegex1 = /<i>[￥¥]<\/i>\s*<em>(\d+(?:\.\d{1,2})?)<\/em>/g
          // 京东价格格式2：data-price="99.00"
          const jdRegex2 = /data-price="(\d+(?:\.\d{1,2})?)"/g
          // 京东价格格式3：J_price" data-price="99"
          let match
          while ((match = jdRegex1.exec(data)) !== null) {
            const p = Number(match[1])
            if (p >= 1 && p <= 50000) prices.push(p)
          }
          while ((match = jdRegex2.exec(data)) !== null) {
            const p = Number(match[1])
            if (p >= 1 && p <= 50000) prices.push(p)
          }
          // 兜底：从纯文本中提取 xx元
          if (prices.length === 0) {
            const textPrices = extractPricesFromHtml(data)
            prices.push(...textPrices)
          }
          resolve(prices)
        } catch (e) {
          console.warn('[searchJingDong] 解析失败：', e.message)
          resolve([])
        }
      })
    })
    req.on('error', (e) => {
      console.warn('[searchJingDong] 请求失败：', e.message)
      resolve([])
    })
    req.setTimeout(6000, () => { req.destroy(); resolve([]) })
    req.end()
  })
}

/**
 * 从HTML文本中提取价格（通用正则）
 * 支持：99元 / ￥99 / ¥99.5 / 99块钱 / 售价99 等
 */
function extractPricesFromHtml(html) {
  const prices = []
  // 主正则：匹配 99元 / ￥99 / 99.5元 等
  const priceRegex = /[￥¥]?\s*(\d{2,5}(?:\.\d{1,2})?)\s*[元块]/g
  let match
  while ((match = priceRegex.exec(html)) !== null) {
    const p = Number(match[1])
    if (p >= 1 && p <= 50000) prices.push(p)
  }
  // 辅助正则：匹配 "价格99" / "售价99" / "现价99"
  const priceRegex2 = /(?:价格|售价|现价|到手价|券后价)[：:\s]*[￥¥]?\s*(\d{2,5}(?:\.\d{1,2})?)/g
  while ((match = priceRegex2.exec(html)) !== null) {
    const p = Number(match[1])
    if (p >= 1 && p <= 50000) prices.push(p)
  }
  return prices
}

/**
 * 各分类的默认新品参考价（按细分品类，单位：元）
 * 参考拼多多/淘宝常见校园物品价格
 * 键值与前端 categories.key 完全对应
 */
const CATEGORY_NEW_PRICE = {
  // 床品类
  bedding_quilt: { min: 50, max: 200, avg: 100, label: '被子' },
  bedding_pad: { min: 80, max: 300, avg: 150, label: '床垫' },
  bedding_sheet: { min: 30, max: 100, avg: 50, label: '床单' },
  bedding_pillow: { min: 20, max: 100, avg: 40, label: '枕头' },
  // 书籍类
  book_textbook: { min: 10, max: 60, avg: 25, label: '教材' },
  book_novel: { min: 10, max: 40, avg: 20, label: '小说' },
  book_exam: { min: 20, max: 100, avg: 40, label: '考研/四六级资料' },
  // 代步类
  bike_bicycle: { min: 200, max: 600, avg: 350, label: '自行车' },
  bike_ebike: { min: 800, max: 3000, avg: 1500, label: '电瓶车' },
  bike_skateboard: { min: 100, max: 500, avg: 200, label: '滑板' },
  // 小电子类
  elec_mouse: { min: 25, max: 150, avg: 60, label: '鼠标' },
  elec_keyboard: { min: 50, max: 300, avg: 120, label: '键盘' },
  elec_earphone: { min: 20, max: 200, avg: 70, label: '耳机' },
  elec_upan: { min: 20, max: 400, avg: 100, label: 'U盘/硬盘' },
  elec_powerbank: { min: 40, max: 200, avg: 80, label: '充电宝' },
  elec_charger: { min: 5, max: 150, avg: 40, label: '充电器/数据线' },
  elec_lamp: { min: 30, max: 150, avg: 60, label: '台灯' },
  elec_fan: { min: 30, max: 150, avg: 60, label: '风扇' },
  elec_shaver: { min: 40, max: 200, avg: 80, label: '剃须刀' },
  elec_toothbrush: { min: 30, max: 300, avg: 100, label: '电动牙刷' },
  elec_calculator: { min: 15, max: 80, avg: 35, label: '计算器' },
  elec_hairdryer: { min: 30, max: 150, avg: 60, label: '吹风机' },
  elec_extension: { min: 10, max: 60, avg: 25, label: '插线板' },
  // 大电子类
  elec_phone: { min: 500, max: 5000, avg: 1500, label: '手机' },
  elec_tablet: { min: 800, max: 4000, avg: 1800, label: '平板' },
  elec_laptop: { min: 1500, max: 8000, avg: 3500, label: '笔记本' },
  elec_monitor: { min: 400, max: 2000, avg: 800, label: '显示器' },
  // 日用品类
  daily_hualushui: { min: 10, max: 30, avg: 18, label: '花露水' },
  daily_washing: { min: 15, max: 50, avg: 25, label: '洗衣液' },
  daily_hanger: { min: 5, max: 25, avg: 12, label: '衣架' },
  daily_kettle: { min: 15, max: 80, avg: 30, label: '水壶' },
  daily_mirror: { min: 10, max: 50, avg: 20, label: '镜子' },
  daily_storage: { min: 10, max: 80, avg: 30, label: '收纳' },
  daily_umbrella: { min: 15, max: 60, avg: 30, label: '雨伞' },
  daily_cup: { min: 10, max: 80, avg: 25, label: '水杯/保温杯' },
  daily_bowl: { min: 5, max: 40, avg: 15, label: '饭盒/餐具' },
  daily_slippers: { min: 8, max: 40, avg: 18, label: '拖鞋' },
  daily_basket: { min: 5, max: 30, avg: 12, label: '脸盆/水桶' },
  // 服饰包类
  cloth_bag: { min: 20, max: 200, avg: 60, label: '书包/背包' },
  cloth_clothes: { min: 15, max: 200, avg: 50, label: '衣服' },
  cloth_shoes: { min: 30, max: 300, avg: 80, label: '鞋子' },
  cloth_hat: { min: 10, max: 60, avg: 25, label: '帽子' },
  // 运动类
  sport_racket: { min: 30, max: 300, avg: 80, label: '球拍(羽毛球拍/网球拍)' },
  sport_ball: { min: 20, max: 150, avg: 50, label: '球(篮球/足球等)' },
  sport_yoga: { min: 15, max: 80, avg: 30, label: '瑜伽垫/健身器材' },
  // 文具类（参考真实市场价：普通中性笔1-5元，笔袋5-20元）
  stationery_pen: { min: 1, max: 20, avg: 5, label: '笔/笔袋' },
  stationery_notebook: { min: 2, max: 25, avg: 8, label: '笔记本/本子' },
  stationery_desk: { min: 10, max: 80, avg: 25, label: '书架/桌面收纳' },
  // 娱乐类（参考真实市场价：普通扑克牌2-3元，桌游10-50元）
  game_cards: { min: 1, max: 15, avg: 4, label: '扑克牌/卡牌/桌游' },
  game_puzzle: { min: 5, max: 60, avg: 20, label: '拼图/益智玩具' },
  // 食品类（参考真实市场价：小包薯片3-6元，饮料2-5元）
  food_snack: { min: 2, max: 20, avg: 6, label: '零食/食品' },
  food_drink: { min: 2, max: 15, avg: 5, label: '饮料/饮品' },
  // 其他（杂项小物品，参考真实市场价）
  other: { min: 2, max: 50, avg: 15, label: '其他' }
}

/**
 * 兼容旧分类键值（用户历史数据可能用了 bedding/book/bike/daily/electronic）
 * 用于历史成交价查询时归一化分类
 */
const CATEGORY_COMPAT = {
  bedding: ['bedding_quilt', 'bedding_pad', 'bedding_sheet', 'bedding_pillow'],
  book: ['book_textbook', 'book_novel', 'book_exam'],
  bike: ['bike_bicycle', 'bike_ebike', 'bike_skateboard'],
  daily: ['daily_hualushui', 'daily_washing', 'daily_hanger', 'daily_kettle', 'daily_mirror', 'daily_storage',
    'daily_umbrella', 'daily_cup', 'daily_bowl', 'daily_slippers', 'daily_basket'],
  electronic: ['elec_mouse', 'elec_keyboard', 'elec_earphone', 'elec_upan', 'elec_powerbank',
    'elec_charger', 'elec_lamp', 'elec_fan', 'elec_shaver', 'elec_toothbrush',
    'elec_calculator', 'elec_hairdryer', 'elec_extension',
    'elec_phone', 'elec_tablet', 'elec_laptop', 'elec_monitor'],
  clothes: ['cloth_bag', 'cloth_clothes', 'cloth_shoes', 'cloth_hat'],
  sport: ['sport_racket', 'sport_ball', 'sport_yoga'],
  stationery: ['stationery_pen', 'stationery_notebook', 'stationery_desk'],
  game: ['game_cards', 'game_puzzle'],
  food: ['food_snack', 'food_drink']
}

/**
 * 获取分类的父类（用于历史成交价查询时扩大样本范围）
 * 例如 elec_mouse → electronic，bedding_quilt → bedding
 */
function getParentCategory(category) {
  for (const [parent, children] of Object.entries(CATEGORY_COMPAT)) {
    if (children.includes(category)) return parent
  }
  return category
}

/**
 * 成色→折旧系数（基于校园二手市场实际成交规律）
 * 校园二手通常比二手平台更低，因学生群体对价格敏感
 * new: 全新未拆封，0.70-0.85（无售后+无发票）
 * nine: 九成新，0.40-0.55（校园二手主流价位）
 * old: 有使用痕迹，0.20-0.35
 */
const CONDITION_DEPRECIATION = {
  new: { low: 0.70, mid: 0.78, high: 0.85 },
  nine: { low: 0.40, mid: 0.48, high: 0.55 },
  old: { low: 0.20, mid: 0.28, high: 0.35 }
}

/**
 * 从描述中提取使用时长（月），用于额外折旧
 * 支持"用了3年"/"使用半年"/"1年"/"8成新"等表述
 * @returns {number} 使用月数（无匹配返回0）
 */
function extractUsageMonths(description) {
  if (!description) return 0
  // 匹配"X年"/"X个月"/"X月"
  const yearMatch = description.match(/(\d+)\s*年/)
  const monthMatch = description.match(/(\d+)\s*(?:个?\s*月)/)
  let months = 0
  if (yearMatch) months += Number(yearMatch[1]) * 12
  if (monthMatch) months += Number(monthMatch[1])
  return months
}

/**
 * 综合折旧计算
 * @param {string} condition 成色 new/nine/old
 * @param {number} months 使用月数
 * @param {string} description 描述（含瑕疵关键词会进一步折旧）
 * @returns {{lowRate, midRate, highRate, reasons}}
 */
function calcDepreciation(condition, months, description) {
  const base = CONDITION_DEPRECIATION[condition] || CONDITION_DEPRECIATION.old
  let low = base.low, mid = base.mid, high = base.high
  const reasons = []

  // 使用时长额外折旧：每使用一年额外扣 5%（上限 30%）
  if (months > 0) {
    const extraRate = Math.min(months / 12 * 0.05, 0.30)
    low -= extraRate; mid -= extraRate; high -= extraRate
    reasons.push(`使用${months}个月额外折旧${(extraRate * 100).toFixed(0)}%`)
  }

  // 瑕疵关键词进一步折旧
  const flawKeywords = ['瑕疵', '损坏', '破', '裂', '掉漆', '维修', '故障', '缺件', '磨损']
  let flawCount = 0
  if (description) {
    for (const kw of flawKeywords) {
      if (description.includes(kw)) flawCount++
    }
  }
  if (flawCount > 0) {
    const flawRate = Math.min(flawCount * 0.05, 0.20)
    low -= flawRate; mid -= flawRate; high -= flawRate
    reasons.push(`描述含${flawCount}个瑕疵关键词折旧${(flawRate * 100).toFixed(0)}%`)
  }

  // 保证折旧率不为负
  low = Math.max(0.05, low)
  mid = Math.max(0.10, mid)
  high = Math.max(0.15, high)

  return {
    lowRate: Number(low.toFixed(2)),
    midRate: Number(mid.toFixed(2)),
    highRate: Number(high.toFixed(2)),
    reasons
  }
}

/**
 * valuate 独立估价接口
 * 流程：1.联网搜索新品价 → 2.规则折旧 → 3.融合历史成交价
 * data: { title, category, condition, description, imageFileId? }
 * 返回：{ suggestPrice, lowPrice, highPrice, analysisText, newPriceInfo, depreciation, historyCount, ragSources }
 */
async function valuate(data, openid) {
  const { title, category, condition, description, imageFileId } = data
  if (!category) return fail('物品分类不能为空')
  const cond = condition || 'nine'

  // 1. 联网搜索新品市场价（搜索关键词用分类中文名+标题，提高搜索命中率）
  const catInfo = CATEGORY_NEW_PRICE[category] || CATEGORY_NEW_PRICE.other
  const searchKeyword = title ? `${title} ${catInfo.label}` : catInfo.label
  const searchResult = await searchNewProductPrice(searchKeyword)

  // 新品价：优先用联网搜索结果，失败则用细分分类价
  let newPrice
  if (searchResult) {
    newPrice = { avg: searchResult.avg, min: searchResult.min, max: searchResult.max, source: '联网搜索' }
  } else {
    newPrice = { avg: catInfo.avg, min: catInfo.min, max: catInfo.max, source: `${catInfo.label}参考价` }
  }

  // 2. 规则折旧计算
  const months = extractUsageMonths(description)
  const dep = calcDepreciation(cond, months, description)

  // 3. 基于新品价 × 折旧率得到建议价
  let suggestPrice = Number((newPrice.avg * dep.midRate).toFixed(2))
  let lowPrice = Number((newPrice.avg * dep.lowRate).toFixed(2))
  let highPrice = Number((newPrice.avg * dep.highRate).toFixed(2))

  // 4. 查询历史成交价，融合校准
  // 用父类查询扩大样本（如 elec_mouse 查不到时查 electronic 父类所有子分类）
  let historyCount = 0
  let historyInfo = ''
  try {
    const parentCat = getParentCategory(category)
    const childCats = CATEGORY_COMPAT[parentCat] || [category]
    const productsRes = await db.collection('products')
      .where({ category: db.command.in(childCats.concat([category, parentCat])), status: 'sold' })
      .field({ price: true, condition: true })
      .limit(50)
      .get()
    const sameCondPrices = productsRes.data
      .filter(p => p.condition === cond)
      .map(p => p.price)
      .filter(p => p != null)

    historyCount = productsRes.data.length
    if (sameCondPrices.length >= 3) {
      // 同成色历史成交均价（权重 30%），与折旧估价（权重 70%）融合
      const histAvg = sameCondPrices.reduce((s, p) => s + p, 0) / sameCondPrices.length
      suggestPrice = Number((suggestPrice * 0.7 + histAvg * 0.3).toFixed(2))
      lowPrice = Number((lowPrice * 0.7 + histAvg * 0.9 * 0.3).toFixed(2))
      highPrice = Number((highPrice * 0.7 + histAvg * 1.1 * 0.3).toFixed(2))
      historyInfo = `融合${sameCondPrices.length}笔同成色历史成交（均价¥${histAvg.toFixed(2)}）校准；`
    } else if (historyCount > 0) {
      historyInfo = `历史成交${historyCount}笔（同成色样本不足3笔，未参与校准）；`
    }
  } catch (e) {
    console.warn('[valuate] 查询历史成交失败：', e.message)
  }

  // 5. 生成分析说明
  const condText = { new: '全新', nine: '九成新', old: '有使用痕迹' }[cond] || cond
  const depReasons = dep.reasons.length > 0 ? `；${dep.reasons.join('，')}` : ''
  const analysisText = `新品市场价约¥${newPrice.avg}（${newPrice.source}）→ 按"${condText}"成色折旧系数${dep.midRate}计算${depReasons}。${historyInfo}建议售价¥${suggestPrice}。`

  return ok({
    suggestPrice,
    lowPrice,
    highPrice,
    analysisText,
    newPriceInfo: newPrice,
    depreciation: dep,
    historyCount,
    ragSources: [],
    source: searchResult ? 'online' : 'fallback'
  })
}

// ============================================================
// 主入口
// ============================================================
exports.main = async (event, context) => {
  const { action, data = {} } = event
  const openid = cloud.getWXContext().OPENID

  try {
    switch (action) {
      case 'chat': return await chat(data, openid)
      case 'valuate': return await valuate(data, openid)
      case 'ragRetrieve': {
        const results = await ragRetrieve(data.query, data.domain)
        return ok({ results })
      }
      default: return fail(`未知action: ${action}`)
    }
  } catch (err) {
    console.error('[agentFn] error:', err)
    return fail(err.errMsg || err.message || '操作失败')
  }
}
