/**
 * traceFn - 溯源大屏云函数
 * 职责：资金流溯源、物资流溯源、帮扶地区地图数据、最新批次流转
 * 调用约定：event = { action, data }，返回 { code, message, data }
 *
 * 双向溯源：
 * 1. 资金流：交易手续费收入 → 物流运输支出（每笔可查）
 * 2. 物资流：捐赠物资 → 收纳 → 归批 → 运输 → 到达 → 发放（全节点可查）
 */
const cloud = require('wx-server-sdk')
cloud.init({ env: cloud.DYNAMIC_CURRENT_ENV })
const db = cloud.database()
const _ = db.command
const $ = db.command.aggregate

// ========== 工具函数 ==========
function ok(data, message = '操作成功') {
  return { code: 0, message, data }
}
function fail(message, code = -1) {
  return { code, message, data: null }
}

/**
 * 资金流汇总（溯源大屏-资金流卡片）
 * 返回：总收入、总支出、当前结余、近期流水
 */
async function getFundSummary() {
  // 收入：type=income, source=trade_fee
  const incomeRes = await db.collection('fund_flows').where({ type: 'income', source: 'trade_fee' }).get()
  const totalIncome = incomeRes.data.reduce((s, f) => s + (f.amount || 0), 0)
  // 支出：type=expense, source=logistics_cost
  const expenseRes = await db.collection('fund_flows').where({ type: 'expense', source: 'logistics_cost' }).get()
  const totalExpense = expenseRes.data.reduce((s, f) => s + (f.amount || 0), 0)
  // 近期流水（最近20条，混合收支）
  const recentRes = await db.collection('fund_flows')
    .orderBy('createTime', 'desc')
    .limit(20)
    .get()

  return ok({
    fundSummary: {
      totalIncome: totalIncome.toFixed(2),
      totalExpense: totalExpense.toFixed(2),
      balance: (totalIncome - totalExpense).toFixed(2),
      incomeCount: incomeRes.data.length,
      expenseCount: expenseRes.data.length
    },
    recentFlows: recentRes.data
  })
}

/**
 * 物资流汇总（溯源大屏-物资流卡片）
 * 返回：总重量、总批次、各状态分布、近期批次
 */
async function getMaterialSummary() {
  const donationsRes = await db.collection('donations').get()
  const totalWeight = donationsRes.data.reduce((s, d) => s + (d.weight || 0), 0)
  const totalDonations = donationsRes.data.length

  // 按状态统计
  const statusCount = {
    pending: 0, received: 0, shipped: 0, arrived: 0, distributed: 0
  }
  donationsRes.data.forEach(d => {
    if (statusCount[d.status] !== undefined) statusCount[d.status]++
  })

  // 物资批次
  const flowsRes = await db.collection('material_flows').orderBy('createTime', 'desc').limit(20).get()

  return ok({
    materialSummary: {
      totalWeight: totalWeight.toFixed(1),
      totalDonations,
      statusCount,
      batchCount: flowsRes.data.length
    },
    recentBatches: flowsRes.data
  })
}

/**
 * 帮扶地区地图数据（溯源大屏-地图点位）
 * 返回：帮扶地区列表（含经纬度、累计接收物资、批次）
 */
async function getHelpAreas() {
  // 从 help_areas 表取基础数据
  const areasRes = await db.collection('help_areas').get()
  // 从 material_flows 表聚合每个省份的实际接收数据
  const flowsRes = await db.collection('material_flows').where({ status: 'completed' }).get()
  const provinceMap = {}
  flowsRes.data.forEach(f => {
    if (!provinceMap[f.destProvince]) {
      provinceMap[f.destProvince] = { weight: 0, batches: 0, schools: new Set() }
    }
    provinceMap[f.destProvince].weight += f.totalWeight || 0
    provinceMap[f.destProvince].batches += 1
    if (f.destSchool) provinceMap[f.destProvince].schools.add(f.destSchool)
  })

  const list = areasRes.data.map(a => ({
    ...a,
    actualReceived: (provinceMap[a.province]?.weight || 0).toFixed(1),
    actualBatches: provinceMap[a.province]?.batches || 0
  }))

  return ok({ helpAreas: list })
}

/**
 * 资金流水列表（分页，溯源大屏-资金流水明细）
 * data: { type?, page=1, pageSize=20 }
 * type: income-收入 / expense-支出 / all-全部
 */
async function listFundFlows(data) {
  const page = data.page || 1
  const pageSize = data.pageSize || 20
  const where = {}
  if (data.type && data.type !== 'all') where.type = data.type

  const countRes = await db.collection('fund_flows').where(where).count()
  const listRes = await db.collection('fund_flows')
    .where(where)
    .orderBy('createTime', 'desc')
    .skip((page - 1) * pageSize)
    .limit(pageSize)
    .get()

  return ok({
    list: listRes.data,
    total: countRes.total,
    page,
    pageSize,
    hasMore: page * pageSize < countRes.total
  })
}

/**
 * 物资批次列表（溯源大屏-物资批次明细）
 * data: { status?, page=1, pageSize=20 }
 */
async function listMaterialFlows(data) {
  const page = data.page || 1
  const pageSize = data.pageSize || 20
  const where = {}
  if (data.status && data.status !== 'all') where.status = data.status

  const countRes = await db.collection('material_flows').where(where).count()
  const listRes = await db.collection('material_flows')
    .where(where)
    .orderBy('createTime', 'desc')
    .skip((page - 1) * pageSize)
    .limit(pageSize)
    .get()

  return ok({
    list: listRes.data,
    total: countRes.total,
    page,
    pageSize,
    hasMore: page * pageSize < countRes.total
  })
}

/**
 * 批次详情（含完整节点时间线）
 * data: { flowId }
 */
async function getFlowDetail(data) {
  if (!data.flowId) return fail('批次ID不能为空')
  const res = await db.collection('material_flows').doc(data.flowId).get()
  if (!res.data) return fail('批次不存在')
  // 关联物流记录
  const logisticsRes = await db.collection('logistics').where({ batchNo: res.data.batchNo }).get()
  return ok({
    flow: res.data,
    logistics: logisticsRes.data[0] || null
  })
}

/**
 * 溯源大屏综合数据（一次性返回所有卡片数据，减少前端请求次数）
 */
async function getDashboardData() {
  const [fund, material, areas] = await Promise.all([
    getFundSummary(),
    getMaterialSummary(),
    getHelpAreas()
  ])
  return ok({
    fundSummary: fund.data.fundSummary,
    recentFundFlows: fund.data.recentFlows,
    materialSummary: material.data.materialSummary,
    recentBatches: material.data.recentBatches,
    helpAreas: areas.data.helpAreas
  })
}

// ========== 主入口 ==========
exports.main = async (event, context) => {
  const { action, data = {} } = event

  try {
    switch (action) {
      case 'getFundSummary': return await getFundSummary()
      case 'getMaterialSummary': return await getMaterialSummary()
      case 'getHelpAreas': return await getHelpAreas()
      case 'listFundFlows': return await listFundFlows(data)
      case 'listMaterialFlows': return await listMaterialFlows(data)
      case 'getFlowDetail': return await getFlowDetail(data)
      case 'getDashboardData': return await getDashboardData()
      default: return fail(`未知action: ${action}`)
    }
  } catch (err) {
    console.error('[traceFn] error:', err)
    return fail(err.errMsg || err.message || '操作失败')
  }
}
