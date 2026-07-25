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
const AI_CONFIG = {
  modelApiUrl: 'https://ark.cn-beijing.volces.com/api/v3/chat/completions',
  modelApiKey: process.env.MODEL_API_KEY || 'YOUR_MODEL_API_KEY',
  modelName: 'doubao-pro-32k',
  visionModelName: 'doubao-vision-pro',
  ragTopK: 3
}

/**
 * 调用大模型（OpenAI兼容协议，使用 https 模块避免依赖）
 * @param {Object} params { messages, model, tools, temperature }
 * @returns {Object} 模型返回结果 { content, tool_calls }
 */
function callModel(params) {
  return new Promise((resolve, reject) => {
    const https = require('https')
    const url = new URL(AI_CONFIG.modelApiUrl)
    const body = JSON.stringify({
      model: params.model || AI_CONFIG.modelName,
      messages: params.messages,
      tools: params.tools || undefined,
      tool_choice: params.tools ? 'auto' : undefined,
      temperature: params.temperature || 0.7,
      max_tokens: params.maxTokens || 1500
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
      name: 'query_product_price',
      description: '查询校园历史交易中某类商品的价格区间，用于AI智能估价',
      parameters: {
        type: 'object',
        properties: {
          category: { type: 'string', description: '物品分类：bedding/book/bike/daily/electronic/clothes/other' },
          condition: { type: 'string', description: '新旧程度：new/nine/old' }
        },
        required: ['category']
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
    case 'query_product_price': return await toolQueryPrice(args)
    case 'query_my_orders': return await toolQueryOrders(args, openid)
    case 'query_my_donations': return await toolQueryDonations(args, openid)
    case 'query_trace_summary': return await toolQueryTrace()
    case 'query_collection_points': return await toolQueryPoints()
    default: return { error: `未知工具: ${toolName}` }
  }
}

/**
 * 工具1：查询商品价格区间（结合历史成交 + 知识库台账）
 */
async function toolQueryPrice(args) {
  const { category, condition } = args
  // 1. 查询历史成交价
  const productsRes = await db.collection('products')
    .where({ category, status: 'sold' })
    .field({ price: true })
    .limit(50)
    .get()
  const prices = productsRes.data.map(p => p.price).filter(p => p != null)
  // 2. 查询知识库价格台账
  const kbRes = await db.collection('knowledge_base')
    .where({ domain: 'price', 'meta.itemType': category })
    .limit(2)
    .get()

  let stats = null
  if (prices.length > 0) {
    stats = {
      count: prices.length,
      min: Math.min(...prices),
      max: Math.max(...prices),
      avg: (prices.reduce((s, p) => s + p, 0) / prices.length).toFixed(2)
    }
  }
  return {
    category,
    condition: condition || '未指定',
    historyStats: stats,
    priceReference: kbRes.data[0] ? kbRes.data[0].content : '暂无价格台账数据'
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

  // 4. 处理多模态：图片消息
  if (messageType === 'image' && imageFileId) {
    // 获取云存储图片临时链接
    let imageUrl = ''
    try {
      const fileList = await cloud.getTempFileURL({ fileList: [imageFileId] })
      imageUrl = fileList.fileList[0].tempFileURL
    } catch (e) {
      console.warn('获取图片临时链接失败：', e)
    }
    // 视觉模型消息格式
    messages.push({
      role: 'user',
      content: [
        { type: 'text', text: message || '请识别图片中的物品类型、新旧程度，并给出二手估价建议。' },
        { type: 'image_url', image_url: { url: imageUrl } }
      ]
    })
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
      // 把模型的工具调用消息加入上下文
      messages.push(modelRes)

      for (const call of modelRes.tool_calls) {
        const toolName = call.function.name
        let args = {}
        try { args = JSON.parse(call.function.arguments || '{}') } catch (e) { args = {} }
        // 执行工具
        const toolResult = await executeTool(toolName, args, openid)
        toolCalled.push({ name: toolName, args, result: toolResult })
        // 把工具结果加入上下文
        messages.push({
          role: 'tool',
          tool_call_id: call.id,
          content: JSON.stringify(toolResult)
        })
      }

      // 二次调用模型生成最终回复
      modelRes = await callModel({
        messages,
        temperature: 0.7
      })
    }

    // 7. 解析回复中的思维链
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
    // 失败兜底：基于RAG给出规则化回复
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
 * 构造系统prompt（含RAG知识 + 思维链约束 + Function Calling提示）
 */
function buildSystemPrompt(ragContext, userStatus) {
  let prompt = `你是"闲益互通"校园闲置流转&公益捐赠溯源小程序的AI助手。

【你的能力】
1. 解答校园二手交易、公益捐赠、物资溯源相关问题
2. 通过Function Calling工具查询用户的订单、捐赠、溯源数据
3. 引导用户发布闲置、智能估价、参与捐赠

【思维链要求】
在回答用户问题前，必须先用 <cot></cot> 标签包裹你的思考过程，包括：识别用户意图、决定是否调用工具、组织回答逻辑。然后再输出给用户看的最终回复。示例：
<cot>
1. 识别意图：用户想查询订单状态
2. 决策：调用 query_my_orders 工具
3. 组织回复：基于工具返回结果，简洁列出订单
</cot>
您好，您的订单列表如下...（最终回复内容）

【约束】
- 回复简洁，避免冗长
- 涉及具体数据时必须调用工具查询，不要编造
- 用户未登录时不要调用需要身份的工具（query_my_orders/query_my_donations）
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
// ============================================================
/**
 * valuate 独立估价接口
 * data: { title, category, condition, description, imageFileId? }
 * 返回：{ suggestPrice, lowPrice, highPrice, analysisText, ragSources }
 */
async function valuate(data, openid) {
  const { title, category, condition, description, imageFileId } = data
  if (!category) return fail('物品分类不能为空')

  // 1. 查询历史成交价
  const productsRes = await db.collection('products')
    .where({ category, status: 'sold' })
    .field({ price: true, condition: true })
    .limit(50)
    .get()
  const prices = productsRes.data.map(p => p.price).filter(p => p != null)

  // 2. 查询知识库价格台账
  const kbRes = await db.collection('knowledge_base')
    .where({ domain: 'price', 'meta.itemType': category })
    .limit(2)
    .get()
  const priceRef = kbRes.data[0] ? kbRes.data[0].content : ''

  // 3. 构造估价prompt
  const systemPrompt = `你是校园二手物品估价专家。基于历史成交数据与价格台账，给出合理定价建议。
必须返回严格JSON格式：{"suggestPrice": 数字, "lowPrice": 数字, "highPrice": 数字, "analysis": "简短分析(50字内)"}
不要输出其他任何内容。`

  let historyInfo = '暂无历史成交数据'
  if (prices.length > 0) {
    historyInfo = `历史成交${prices.length}笔，价格区间${Math.min(...prices)}-${Math.max(...prices)}元，均价${(prices.reduce((s, p) => s + p, 0) / prices.length).toFixed(2)}元`
  }

  const userPrompt = `物品标题：${title || '未提供'}
分类：${category}
新旧程度：${condition || '未指定'}
描述：${description || '无'}
历史成交数据：${historyInfo}
价格台账：${priceRef || '无'}

请给出建议售价。`

  const messages = [
    { role: 'system', content: systemPrompt },
    { role: 'user', content: userPrompt }
  ]

  // 4. 若有图片，附加视觉识别
  if (imageFileId) {
    try {
      const fileList = await cloud.getTempFileURL({ fileList: [imageFileId] })
      const imageUrl = fileList.fileList[0].tempFileURL
      messages[1].content = [
        { type: 'text', text: userPrompt + '\n请同时参考图片判断物品新旧程度。' },
        { type: 'image_url', image_url: { url: imageUrl } }
      ]
    } catch (e) {
      console.warn('估价图片加载失败：', e)
    }
  }

  try {
    const modelRes = await callModel({
      messages,
      temperature: 0.3,
      maxTokens: 500
    })

    // 解析JSON（兼容模型可能多余输出的markdown代码块）
    let jsonStr = modelRes.content.replace(/```json|```/g, '').trim()
    const result = JSON.parse(jsonStr)

    return ok({
      suggestPrice: Number(result.suggestPrice) || 0,
      lowPrice: Number(result.lowPrice) || 0,
      highPrice: Number(result.highPrice) || 0,
      analysisText: result.analysis || '',
      historyCount: prices.length,
      ragSources: kbRes.data.map(k => k.title)
    })
  } catch (err) {
    console.error('[agentFn.valuate] 估价失败：', err)
    // 兜底：基于历史数据计算
    if (prices.length > 0) {
      const avg = prices.reduce((s, p) => s + p, 0) / prices.length
      return ok({
        suggestPrice: Number(avg.toFixed(2)),
        lowPrice: Number(Math.min(...prices).toFixed(2)),
        highPrice: Number(Math.max(...prices).toFixed(2)),
        analysisText: '基于历史成交均价估算（AI模型暂不可用）',
        historyCount: prices.length,
        ragSources: kbRes.data.map(k => k.title),
        fallback: true
      })
    }
    return fail('AI估价失败，且无历史数据可参考')
  }
}

// ============================================================
// 能力6：多模态 - 语音转文字
// ============================================================
/**
 * voiceToText 语音转文字
 * data: { fileId }  语音文件云存储ID（mp3/wav）
 * 注：实际需对接火山引擎ASR或微信插件，此处给出接口框架
 */
async function voiceToText(data) {
  const { fileId } = data
  if (!fileId) return fail('语音文件不能为空')

  // TODO: 实际部署时对接火山引擎ASR API
  // 此处返回提示，前端可引导用户使用键盘输入
  return ok({
    text: '',
    note: '语音转文字功能需部署时对接ASR服务，当前请使用键盘输入'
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
      case 'voiceToText': return await voiceToText(data)
      case 'ragRetrieve': {
        // 调试用：直接查看RAG检索结果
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
