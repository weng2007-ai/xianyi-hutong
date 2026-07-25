/**
 * statFn - 统计云函数
 * 职责：首页公益数据、个人中心统计、平台运营数据
 * 调用约定：event = { action, data }，返回 { code, message, data }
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

async function getUserByOpenid(openid) {
  const res = await db.collection('users').where({ _openid: openid }).get()
  return res.data[0] || null
}

/**
 * 首页公益数据汇总
 * 返回：累计交易额、累计捐赠物资重量、累计帮扶地区数、累计公益资金
 */
async function getHomeStats() {
  // 累计交易额（已完成订单）
  const ordersRes = await db.collection('orders').where({ status: 'received' }).get()
  const totalTradeAmount = ordersRes.data.reduce((s, o) => s + (o.amount || 0), 0)

  // 累计捐赠物资重量
  const donationsRes = await db.collection('donations').get()
  const totalDonationWeight = donationsRes.data.reduce((s, d) => s + (d.weight || 0), 0)
  const donationCount = donationsRes.data.length

  // 累计帮扶地区数（去重 destProvince）
  const flowsRes = await db.collection('material_flows').get()
  const provinces = [...new Set(flowsRes.data.map(f => f.destProvince).filter(Boolean))]

  // 累计公益资金（fund_flows 中 income 类型的 source=trade_fee 总和）
  const fundIncomeRes = await db.collection('fund_flows').where({ type: 'income', source: 'trade_fee' }).get()
  const totalFund = fundIncomeRes.data.reduce((s, f) => s + (f.amount || 0), 0)

  // 物流支出
  const fundExpenseRes = await db.collection('fund_flows').where({ type: 'expense', source: 'logistics_cost' }).get()
  const totalLogisticsCost = fundExpenseRes.data.reduce((s, f) => s + (f.amount || 0), 0)

  return ok({
    stats: {
      totalTradeAmount: totalTradeAmount.toFixed(2),
      totalDonationWeight: totalDonationWeight.toFixed(1),
      donationCount,
      helpAreaCount: provinces.length,
      totalFund: totalFund.toFixed(2),
      totalLogisticsCost: totalLogisticsCost.toFixed(2),
      // 公益资金结余 = 收入 - 物流支出
      fundBalance: (totalFund - totalLogisticsCost).toFixed(2)
    }
  })
}

/**
 * 首页最新公告/活动
 * 简化实现：从 messages 表查 type=system 的最新3条作为公告
 */
async function getAnnouncements() {
  const res = await db.collection('messages')
    .where({ type: 'system' })
    .orderBy('createTime', 'desc')
    .limit(3)
    .get()
  return ok({ list: res.data })
}

/**
 * 个人中心统计（发布数、订单数、捐赠数）
 */
async function getProfileStats(data, openid) {
  if (!openid) return fail('未登录')
  const user = await getUserByOpenid(openid)
  if (!user) return ok({ publishCount: 0, orderCount: 0, donationCount: 0 })

  const [publishRes, orderRes, donationRes] = await Promise.all([
    db.collection('products').where({ sellerId: user.studentId }).count(),
    db.collection('orders').where(_.or([{ buyerId: user.studentId }, { sellerId: user.studentId }])).count(),
    db.collection('donations').where({ donorId: user.studentId }).count()
  ])
  return ok({
    publishCount: publishRes.total,
    orderCount: orderRes.total,
    donationCount: donationRes.total
  })
}

/**
 * 平台运营总览（溯源大屏顶部数据）
 */
async function getPlatformOverview() {
  const [users, products, orders, donations, certificates] = await Promise.all([
    db.collection('users').count(),
    db.collection('products').where({ status: 'on_sale' }).count(),
    db.collection('orders').where({ status: 'received' }).count(),
    db.collection('donations').count(),
    db.collection('certificates').count()
  ])
  return ok({
    overview: {
      userCount: users.total,
      onSaleProductCount: products.total,
      completedOrderCount: orders.total,
      donationCount: donations.total,
      certificateCount: certificates.total
    }
  })
}

// ========== 主入口 ==========
exports.main = async (event, context) => {
  const { action, data = {} } = event
  const openid = cloud.getWXContext().OPENID

  try {
    switch (action) {
      case 'getHomeStats': return await getHomeStats()
      case 'getAnnouncements': return await getAnnouncements()
      case 'getProfileStats': return await getProfileStats(data, openid)
      case 'getPlatformOverview': return await getPlatformOverview()
      default: return fail(`未知action: ${action}`)
    }
  } catch (err) {
    console.error('[statFn] error:', err)
    return fail(err.errMsg || err.message || '操作失败')
  }
}
