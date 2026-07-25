/**
 * tradeFn - 商品与订单云函数（核心交易闭环）
 * 职责：商品发布/列表/详情/上下架、订单创建/查询/确认收货、手续费自动入公益资金池
 * 调用约定：event = { action, data }，返回 { code, message, data }
 *
 * 业务规则：
 * 1. 校园闭环交易：仅在校生可买卖，线下自提
 * 2. 公益可持续：每笔交易收1%手续费（最低0.1元），专款入公益资金池
 * 3. 手续费写入 fund_flows（type=income, source=trade_fee），用于后续公益物流支出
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
 * 生成订单号：ORD + yyyyMMdd + 6位随机
 */
function genOrderNo() {
  const d = new Date()
  const pad = n => (n < 10 ? '0' + n : '' + n)
  const date = `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}`
  const rand = Math.floor(Math.random() * 1000000).toString().padStart(6, '0')
  return `ORD${date}${rand}`
}

/**
 * 生成流水号：FLOW + 时间戳 + 4位随机
 */
function genFlowNo() {
  const rand = Math.floor(Math.random() * 10000).toString().padStart(4, '0')
  return `FLOW${Date.now()}${rand}`
}

/**
 * 计算手续费（费率1%，最低0.1元）
 */
function calcFee(amount) {
  const fee = amount * 0.01
  return Math.max(0.1, Math.round(fee * 100) / 100)
}

/**
 * 根据调用者 openid 获取用户记录
 */
async function getUserByOpenid(openid) {
  const res = await db.collection('users').where({ _openid: openid }).get()
  return res.data[0] || null
}

// ========== 商品相关 ==========

/**
 * 发布商品
 * data: { title, category, categoryText, description, images, price, originalPrice?, suggestPrice?, condition, location }
 */
async function publishProduct(data, openid) {
  if (!openid) return fail('未登录')
  const user = await getUserByOpenid(openid)
  if (!user) return fail('用户信息不存在，请重新登录')
  if (user.status !== 'active') return fail('账号已被禁用，无法发布')

  // 参数校验
  const { title, category, categoryText, description, images, price, condition, location } = data
  if (!title) return fail('请填写商品标题')
  if (!category) return fail('请选择商品分类')
  if (!description) return fail('请填写商品描述')
  if (!images || images.length === 0) return fail('请至少上传1张图片')
  if (price === undefined || price === null || price < 0) return fail('请填写正确的价格')
  if (!condition) return fail('请选择新旧程度')
  if (!location) return fail('请选择自提地点')

  const now = new Date()
  const product = {
    _openid: openid,
    sellerId: user.studentId,
    sellerName: user.name,
    title,
    category,
    categoryText: categoryText || '',
    description,
    images,
    price: Number(price),
    originalPrice: data.originalPrice ? Number(data.originalPrice) : null,
    suggestPrice: data.suggestPrice ? Number(data.suggestPrice) : null,
    condition,
    location,
    status: 'on_sale',
    viewCount: 0,
    createTime: now,
    updateTime: now
  }
  const res = await db.collection('products').add({ data: product })
  return ok({ _id: res._id }, '发布成功')
}

/**
 * 商品列表（市集页）
 * data: { keyword?, category?, status?, page=1, pageSize=10 }
 */
async function listProducts(data) {
  const page = data.page || 1
  const pageSize = data.pageSize || 10
  const where = {}
  // 默认只看在售
  where.status = data.status || 'on_sale'
  if (data.category && data.category !== 'all') where.category = data.category
  if (data.keyword) {
    // 关键词模糊搜索（标题 + 描述）
    where.title = db.RegExp({ regexp: data.keyword, options: 'i' })
  }

  const countRes = await db.collection('products').where(where).count()
  const listRes = await db.collection('products')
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
 * 商品详情（同时 +1 浏览量）
 * data: { productId }
 */
async function getProductDetail(data, openid) {
  if (!data.productId) return fail('商品ID不能为空')
  const res = await db.collection('products').doc(data.productId).get()
  const product = res.data
  if (!product) return fail('商品不存在')
  // 浏览量+1（使用原子操作，避免并发覆盖）
  await db.collection('products').doc(data.productId).update({
    data: { viewCount: _.inc(1) }
  })
  // 查询卖家信息（脱敏：仅返回姓名、学院、信用分）
  let seller = null
  if (product.sellerId) {
    const sellerRes = await db.collection('users').where({ studentId: product.sellerId }).get()
    if (sellerRes.data.length > 0) {
      const s = sellerRes.data[0]
      seller = { name: s.name, college: s.college, creditScore: s.creditScore }
    }
  }
  // 当前用户是否已下单该商品（避免重复下单）
  let myOrder = null
  if (openid) {
    const user = await getUserByOpenid(openid)
    if (user) {
      const orderRes = await db.collection('orders').where({
        productId: data.productId,
        buyerId: user.studentId,
        status: _.in(['pending', 'paid'])
      }).get()
      if (orderRes.data.length > 0) myOrder = orderRes.data[0]
    }
  }
  return ok({ product: { ...product, viewCount: product.viewCount + 1 }, seller, myOrder })
}

/**
 * 我的商品列表（个人中心-我的闲置）
 * data: { status?, page=1, pageSize=10 }
 */
async function listMyProducts(data, openid) {
  if (!openid) return fail('未登录')
  const user = await getUserByOpenid(openid)
  if (!user) return fail('用户不存在')
  const page = data.page || 1
  const pageSize = data.pageSize || 10
  const where = { sellerId: user.studentId }
  if (data.status && data.status !== 'all') where.status = data.status

  const countRes = await db.collection('products').where(where).count()
  const listRes = await db.collection('products')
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
 * 编辑商品（仅卖家本人，且商品未售出）
 * data: { productId, title?, description?, images?, price?, condition?, location? }
 */
async function editProduct(data, openid) {
  if (!openid) return fail('未登录')
  if (!data.productId) return fail('商品ID不能为空')
  const res = await db.collection('products').doc(data.productId).get()
  const product = res.data
  if (!product) return fail('商品不存在')
  if (product._openid !== openid) return fail('无权编辑他人商品')
  if (product.status === 'sold') return fail('商品已售出，无法编辑')

  const allowed = ['title', 'description', 'images', 'price', 'condition', 'location', 'category', 'categoryText']
  const updateData = { updateTime: new Date() }
  for (const key of allowed) {
    if (data[key] !== undefined) updateData[key] = data[key]
  }
  if (updateData.price !== undefined) updateData.price = Number(updateData.price)
  await db.collection('products').doc(data.productId).update({ data: updateData })
  return ok({}, '编辑成功')
}

/**
 * 下架商品
 * data: { productId }
 */
async function offShelf(data, openid) {
  if (!openid) return fail('未登录')
  const res = await db.collection('products').doc(data.productId).get()
  const product = res.data
  if (!product) return fail('商品不存在')
  if (product._openid !== openid) return fail('无权操作')
  if (product.status !== 'on_sale') return fail('商品非在售状态，无法下架')
  await db.collection('products').doc(data.productId).update({
    data: { status: 'off_shelf', updateTime: new Date() }
  })
  return ok({}, '已下架')
}

/**
 * 重新上架
 * data: { productId }
 */
async function reshelf(data, openid) {
  if (!openid) return fail('未登录')
  const res = await db.collection('products').doc(data.productId).get()
  const product = res.data
  if (!product) return fail('商品不存在')
  if (product._openid !== openid) return fail('无权操作')
  if (product.status !== 'off_shelf') return fail('商品非下架状态，无法重新上架')
  await db.collection('products').doc(data.productId).update({
    data: { status: 'on_sale', updateTime: new Date() }
  })
  return ok({}, '已重新上架')
}

/**
 * 删除商品（仅下架状态可删除，软删除：改为 deleted 状态）
 * data: { productId }
 */
async function deleteProduct(data, openid) {
  if (!openid) return fail('未登录')
  const res = await db.collection('products').doc(data.productId).get()
  const product = res.data
  if (!product) return fail('商品不存在')
  if (product._openid !== openid) return fail('无权操作')
  if (product.status === 'on_sale') return fail('在售商品请先下架再删除')
  await db.collection('products').doc(data.productId).update({
    data: { status: 'deleted', updateTime: new Date() }
  })
  return ok({}, '已删除')
}

// ========== 订单相关 ==========

/**
 * 创建订单
 * data: { productId, meetLocation, meetTime?, remark? }
 * 业务规则：商品必须在售；同一买家不能对同一商品重复下单未完成订单
 */
async function createOrder(data, openid) {
  if (!openid) return fail('未登录')
  const user = await getUserByOpenid(openid)
  if (!user) return fail('用户不存在，请重新登录')
  if (!data.productId) return fail('请选择商品')
  if (!data.meetLocation) return fail('请选择自提地点')

  const productRes = await db.collection('products').doc(data.productId).get()
  const product = productRes.data
  if (!product) return fail('商品不存在')
  if (product.status !== 'on_sale') return fail('商品已不在售')
  if (product.sellerId === user.studentId) return fail('不能购买自己发布的商品')

  // 防止重复下单
  const existOrder = await db.collection('orders').where({
    productId: data.productId,
    buyerId: user.studentId,
    status: _.in(['pending', 'paid'])
  }).get()
  if (existOrder.data.length > 0) return fail('您已有该商品的未完成订单，请先处理')

  const amount = Number(product.price)
  const fee = calcFee(amount)
  const now = new Date()
  const orderNo = genOrderNo()

  const order = {
    orderNo,
    productId: product._id,
    productTitle: product.title,
    productImage: product.images[0] || '',
    buyerId: user.studentId,
    buyerOpenid: openid,
    buyerName: user.name,
    sellerId: product.sellerId,
    sellerOpenid: product._openid,
    amount,
    fee,
    feeSettled: false, // 手续费待支付确认后入公益池
    status: 'pending',
    meetLocation: data.meetLocation,
    meetTime: data.meetTime || '',
    remark: data.remark || '',
    createTime: now,
    payTime: null,
    finishTime: null
  }
  const addRes = await db.collection('orders').add({ data: order })

  // 给卖家发消息：新的买方订单
  await db.collection('messages').add({
    data: {
      _openid: product._openid,
      type: 'order',
      title: '新的买方订单',
      content: `您的商品「${product.title}」有新的订单，订单号${orderNo}，请及时联系买家自提。`,
      refId: addRes._id,
      isRead: false,
      createTime: now
    }
  })

  return ok({ _id: addRes._id, orderNo }, '下单成功，请尽快与卖家约定自提')
}

/**
 * 我的订单列表（买家/卖家视角）
 * data: { role: 'buyer'|'seller', status?, page=1, pageSize=10 }
 */
async function listMyOrders(data, openid) {
  if (!openid) return fail('未登录')
  const user = await getUserByOpenid(openid)
  if (!user) return fail('用户不存在')
  const role = data.role || 'buyer'
  const page = data.page || 1
  const pageSize = data.pageSize || 10

  const where = role === 'buyer'
    ? { buyerId: user.studentId }
    : { sellerId: user.studentId }
  if (data.status && data.status !== 'all') where.status = data.status

  const countRes = await db.collection('orders').where(where).count()
  const listRes = await db.collection('orders')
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
 * 订单详情
 * data: { orderId }
 */
async function getOrderDetail(data, openid) {
  if (!openid) return fail('未登录')
  if (!data.orderId) return fail('订单ID不能为空')
  const res = await db.collection('orders').doc(data.orderId).get()
  const order = res.data
  if (!order) return fail('订单不存在')
  // 权限校验：仅买家或卖家可查看
  const user = await getUserByOpenid(openid)
  if (!user || (order.buyerId !== user.studentId && order.sellerId !== user.studentId)) {
    return fail('无权查看该订单')
  }
  return ok({ order })
}

/**
 * 买家确认支付（模拟支付，实际校园交易为线下当面付款）
 * data: { orderId }
 * 支付后：订单状态 pending→paid，手续费入公益资金池（fund_flows）
 */
async function payOrder(data, openid) {
  if (!openid) return fail('未登录')
  if (!data.orderId) return fail('订单ID不能为空')
  const res = await db.collection('orders').doc(data.orderId).get()
  const order = res.data
  if (!order) return fail('订单不存在')
  if (order.buyerOpenid !== openid) return fail('无权操作')
  if (order.status !== 'pending') return fail('订单状态不允许支付')

  const now = new Date()
  // 更新订单为已支付
  await db.collection('orders').doc(data.orderId).update({
    data: { status: 'paid', payTime: now }
  })

  // 手续费入公益资金池（仅记录，不实际扣款——校园交易为线下付款，手续费从卖家收入中扣除）
  if (!order.feeSettled && order.fee > 0) {
    // 查询当前公益资金池余额（取最近一条流水的 balanceAfter）
    const lastFlowRes = await db.collection('fund_flows').orderBy('createTime', 'desc').limit(1).get()
    const balanceAfter = lastFlowRes.data.length > 0
      ? lastFlowRes.data[0].balanceAfter + order.fee
      : order.fee
    await db.collection('fund_flows').add({
      data: {
        flowNo: genFlowNo(),
        type: 'income',
        source: 'trade_fee',
        orderId: order._id,
        amount: order.fee,
        balanceAfter,
        description: `订单${order.orderNo}交易手续费入公益池`,
        operator: 'system',
        createTime: now
      }
    })
    // 标记订单手续费已入池
    await db.collection('orders').doc(data.orderId).update({
      data: { feeSettled: true }
    })
  }

  // 通知卖家
  await db.collection('messages').add({
    data: {
      _openid: order.sellerOpenid,
      type: 'order',
      title: '买家已支付',
      content: `订单${order.orderNo}买家已确认支付，请按约定时间地点进行自提交接。`,
      refId: order._id,
      isRead: false,
      createTime: now
    }
  })

  return ok({}, '支付成功，请按约定时间自提')
}

/**
 * 买家确认收货（完成交易）
 * data: { orderId }
 * 完成后：订单 paid→received，商品状态 on_sale→sold
 */
async function confirmReceived(data, openid) {
  if (!openid) return fail('未登录')
  if (!data.orderId) return fail('订单ID不能为空')
  const res = await db.collection('orders').doc(data.orderId).get()
  const order = res.data
  if (!order) return fail('订单不存在')
  if (order.buyerOpenid !== openid) return fail('无权操作')
  if (order.status !== 'paid') return fail('订单状态不允许确认收货')

  const now = new Date()
  // 更新订单完成
  await db.collection('orders').doc(data.orderId).update({
    data: { status: 'received', finishTime: now }
  })
  // 商品标记为已售出
  await db.collection('products').doc(order.productId).update({
    data: { status: 'sold', updateTime: now }
  })
  // 通知卖家交易完成
  await db.collection('messages').add({
    data: {
      _openid: order.sellerOpenid,
      type: 'order',
      title: '交易完成',
      content: `订单${order.orderNo}买家已确认收货，交易完成。感谢您为公益贡献手续费¥${order.fee}。`,
      refId: order._id,
      isRead: false,
      createTime: now
    }
  })
  return ok({}, '交易完成，感谢使用闲益互通')
}

/**
 * 取消订单（仅 pending 状态可取消，买家操作）
 * data: { orderId }
 */
async function cancelOrder(data, openid) {
  if (!openid) return fail('未登录')
  if (!data.orderId) return fail('订单ID不能为空')
  const res = await db.collection('orders').doc(data.orderId).get()
  const order = res.data
  if (!order) return fail('订单不存在')
  if (order.buyerOpenid !== openid) return fail('无权操作')
  if (order.status !== 'pending') return fail('订单已支付，无法取消，请联系卖家')

  await db.collection('orders').doc(data.orderId).update({
    data: { status: 'cancelled', finishTime: new Date() }
  })
  // 通知卖家订单已取消
  await db.collection('messages').add({
    data: {
      _openid: order.sellerOpenid,
      type: 'order',
      title: '订单已取消',
      content: `订单${order.orderNo}已被买家取消。`,
      refId: order._id,
      isRead: false,
      createTime: new Date()
    }
  })
  return ok({}, '订单已取消')
}

// ========== 主入口 ==========
exports.main = async (event, context) => {
  const { action, data = {} } = event
  const openid = cloud.getWXContext().OPENID

  try {
    switch (action) {
      // 商品
      case 'publishProduct': return await publishProduct(data, openid)
      case 'listProducts': return await listProducts(data)
      case 'getProductDetail': return await getProductDetail(data, openid)
      case 'listMyProducts': return await listMyProducts(data, openid)
      case 'editProduct': return await editProduct(data, openid)
      case 'offShelf': return await offShelf(data, openid)
      case 'reshelf': return await reshelf(data, openid)
      case 'deleteProduct': return await deleteProduct(data, openid)
      // 订单
      case 'createOrder': return await createOrder(data, openid)
      case 'listMyOrders': return await listMyOrders(data, openid)
      case 'getOrderDetail': return await getOrderDetail(data, openid)
      case 'payOrder': return await payOrder(data, openid)
      case 'confirmReceived': return await confirmReceived(data, openid)
      case 'cancelOrder': return await cancelOrder(data, openid)
      default: return fail(`未知action: ${action}`)
    }
  } catch (err) {
    console.error('[tradeFn] error:', err)
    return fail(err.errMsg || err.message || '操作失败')
  }
}
