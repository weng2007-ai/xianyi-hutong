/**
 * walletFn - 钱包与资金流水云函数
 * 职责：查询用户钱包余额、收支流水、提现申请
 * 调用约定：event = { action, data }，返回 { code, message, data }
 *
 * 钱包余额 = 卖出收入 - 购买支出 - 手续费（公益贡献）
 * 注：校园二手交易为线下当面付款，平台不实际托管资金；
 *     卖家收入由买家线下支付，平台仅记账；提现功能为"申请提现"由管理员线下转账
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

/**
 * 计算用户钱包数据
 * 收入：作为卖家的已完成订单金额（status=received）
 * 支出：作为买家的已完成订单金额（status=received）
 * 手续费：作为卖家的已完成订单手续费（公益贡献）
 * 余额：收入 - 支出（买家）- 手续费（卖家）
 *       注：手续费从卖家收入中扣除
 */
async function calcWallet(user) {
  // 卖家已完成订单
  const sellerOrdersRes = await db.collection('orders')
    .where({ sellerId: user.studentId, status: 'received' }).get()
  const sellerOrders = sellerOrdersRes.data
  const totalIncome = sellerOrders.reduce((s, o) => s + (o.amount || 0), 0)
  const feeDonated = sellerOrders.reduce((s, o) => s + (o.fee || 0), 0)

  // 买家已完成订单
  const buyerOrdersRes = await db.collection('orders')
    .where({ buyerId: user.studentId, status: 'received' }).get()
  const totalExpense = buyerOrdersRes.data.reduce((s, o) => s + (o.amount || 0), 0)

  // 余额 = 卖家收入 - 卖家手续费 - 买家支出
  const balance = Math.max(0, totalIncome - feeDonated - totalExpense)
  return { balance, totalIncome, totalExpense, feeDonated }
}

/**
 * 获取钱包概览
 */
async function getWalletInfo(data, openid) {
  if (!openid) return fail('未登录')
  const user = await getUserByOpenid(openid)
  if (!user) return fail('用户不存在')
  const wallet = await calcWallet(user)
  return ok({ walletInfo: wallet })
}

/**
 * 收支流水列表
 * data: { type?, page=1, pageSize=10 }
 * type: all-全部 / income-收入 / expense-支出 / fee-手续费 / donate-捐赠
 * 流水来源：
 *   - income：卖家已完成订单
 *   - expense：买家已完成订单
 *   - fee：卖家已完成订单的手续费
 *   - donate：用户捐赠记录（不计入钱包余额，仅展示）
 */
async function listFlowRecords(data, openid) {
  if (!openid) return fail('未登录')
  const user = await getUserByOpenid(openid)
  if (!user) return fail('用户不存在')

  const page = data.page || 1
  const pageSize = data.pageSize || 20

  // 并发查询四类数据
  const [sellerOrders, buyerOrders, donations] = await Promise.all([
    db.collection('orders').where({ sellerId: user.studentId, status: 'received' })
      .orderBy('finishTime', 'desc').get(),
    db.collection('orders').where({ buyerId: user.studentId, status: 'received' })
      .orderBy('finishTime', 'desc').get(),
    db.collection('donations').where({ donorId: user.studentId })
      .orderBy('createTime', 'desc').get()
  ])

  // 合并为统一流水格式
  const flows = []
  for (const o of sellerOrders.data) {
    flows.push({
      _id: `income_${o._id}`,
      type: 'income',
      typeText: '卖出收入',
      typeClass: 'income',
      amount: o.amount,
      direction: '+',
      title: `出售：${o.productTitle}`,
      desc: `订单号：${o.orderNo}`,
      time: o.finishTime,
      icon: '💰'
    })
    flows.push({
      _id: `fee_${o._id}`,
      type: 'fee',
      typeText: '公益手续费',
      typeClass: 'fee',
      amount: o.fee,
      direction: '-',
      title: '交易手续费（1%）',
      desc: `感谢您为公益物流贡献¥${o.fee}`,
      time: o.finishTime,
      icon: '🌱'
    })
  }
  for (const o of buyerOrders.data) {
    flows.push({
      _id: `expense_${o._id}`,
      type: 'expense',
      typeText: '购买支出',
      typeClass: 'expense',
      amount: o.amount,
      direction: '-',
      title: `购买：${o.productTitle}`,
      desc: `订单号：${o.orderNo}`,
      time: o.finishTime,
      icon: '🛍️'
    })
  }
  for (const d of donations.data) {
    flows.push({
      _id: `donate_${d._id}`,
      type: 'donate',
      typeText: '物资捐赠',
      typeClass: 'donate',
      amount: d.weight,
      direction: '',
      title: `捐赠：${d.itemTypeText} ${d.quantity}件`,
      desc: d.certId ? `证书编号：${d.certNo || ''}` : '物资待发放',
      time: d.createTime,
      icon: '💝'
    })
  }

  // 按时间倒序
  flows.sort((a, b) => new Date(b.time) - new Date(a.time))

  // 类型筛选
  let filtered = flows
  if (data.type && data.type !== 'all') {
    filtered = flows.filter(f => f.type === data.type)
  }

  // 格式化时间
  const pad = n => (n < 10 ? '0' + n : '' + n)
  const formatted = filtered.map(f => ({
    ...f,
    time: f.time ? `${new Date(f.time).getFullYear()}-${pad(new Date(f.time).getMonth() + 1)}-${pad(new Date(f.time).getDate())} ${pad(new Date(f.time).getHours())}:${pad(new Date(f.time).getMinutes())}` : ''
  }))

  // 分页
  const start = (page - 1) * pageSize
  const pageList = formatted.slice(start, start + pageSize)

  return ok({
    list: pageList,
    total: formatted.length,
    page,
    pageSize,
    hasMore: start + pageSize < formatted.length
  })
}

/**
 * 申请提现
 * data: { amount }
 * 实际处理：创建一条提现申请记录（暂存 fund_flows 备查），由管理员线下转账
 * 注：简化实现，实际应单独建立 withdraw 表
 */
async function withdraw(data, openid) {
  if (!openid) return fail('未登录')
  const user = await getUserByOpenid(openid)
  if (!user) return fail('用户不存在')
  const amount = Number(data.amount)
  if (!amount || amount < 1) return fail('提现金额需大于1元')

  const wallet = await calcWallet(user)
  if (amount > wallet.balance) return fail('提现金额超出可用余额')

  // 记录提现申请（type=expense, source=withdraw）
  await db.collection('fund_flows').add({
    data: {
      flowNo: `WD${Date.now()}${Math.floor(Math.random() * 10000).toString().padStart(4, '0')}`,
      type: 'expense',
      source: 'withdraw',
      amount,
      balanceAfter: wallet.balance - amount,
      description: `用户${user.name}提现申请¥${amount}`,
      operator: user.studentId,
      createTime: new Date()
    }
  })
  return ok({ amount, balance: wallet.balance - amount }, '提现申请已提交，1-3个工作日到账')
}

// ========== 主入口 ==========
exports.main = async (event, context) => {
  const { action, data = {} } = event
  const openid = cloud.getWXContext().OPENID

  try {
    switch (action) {
      case 'getWalletInfo': return await getWalletInfo(data, openid)
      case 'listFlowRecords': return await listFlowRecords(data, openid)
      case 'withdraw': return await withdraw(data, openid)
      default: return fail(`未知action: ${action}`)
    }
  } catch (err) {
    console.error('[walletFn] error:', err)
    return fail(err.errMsg || err.message || '操作失败')
  }
}
