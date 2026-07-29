/**
 * msgFn - 消息通知云函数
 * 职责：系统通知 + 私信聊天，统一使用 messages 集合
 * 调用约定：event = { action, data }，返回 { code, message, data }
 * 
 * messages集合文档结构：
 *  - 系统通知：{ _openid, type: 'order'|'donation'|'logistics'|'system'|'ai', title, content, isRead, createTime }
 *  - 私信：{ _openid: 发送方openid, type: 'private', senderOpenid, senderName, receiverOpenid, content, productId, isRead, createTime }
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

/** 消息类型中文名映射 */
const TYPE_TEXT = {
  order: '订单',
  donation: '捐赠',
  logistics: '物流',
  system: '系统',
  ai: 'AI',
  private: '私信'
}

/** 消息图标映射 */
const TYPE_ICON = {
  order: '🛍️',
  donation: '💝',
  logistics: '🚚',
  system: '📢',
  ai: '🤖',
  private: '💬'
}

/**
 * 获取消息列表（系统通知）
 * data: { type?, page=1, pageSize=20 }
 */
async function listMessages(data, openid) {
  if (!openid) return fail('未登录')
  const page = data.page || 1
  const pageSize = data.pageSize || 20
  const where = { _openid: openid, type: _.neq('private') }
  if (data.type && data.type !== 'all') where.type = data.type

  const countRes = await db.collection('messages').where(where).count()
  const listRes = await db.collection('messages')
    .where(where)
    .orderBy('createTime', 'desc')
    .skip((page - 1) * pageSize)
    .limit(pageSize)
    .get()

  const list = listRes.data.map(item => ({
    ...item,
    typeText: TYPE_TEXT[item.type] || item.type,
    icon: TYPE_ICON[item.type] || '📩',
    timeText: formatTime(item.createTime)
  }))

  return ok({ list, total: countRes.total, hasMore: page * pageSize < countRes.total })
}

/**
 * 获取未读消息数（系统通知 + 私信）
 */
async function getUnreadCount(data, openid) {
  if (!openid) return fail('未登录')
  // 系统通知未读
  const sysRes = await db.collection('messages')
    .where({ _openid: openid, isRead: false, type: _.neq('private') })
    .count()
  // 私信未读（别人发给我的）
  const chatRes = await db.collection('messages')
    .where({ receiverOpenid: openid, isRead: false, type: 'private' })
    .count()
  return ok({ system: sysRes.total, chat: chatRes.total, total: sysRes.total + chatRes.total })
}

/**
 * 标记单条消息已读（系统通知）
 */
async function markAsRead(data, openid) {
  if (!data.id) return fail('消息ID不能为空')
  await db.collection('messages').doc(data.id).update({ data: { isRead: true } })
  return ok(null, '已标记已读')
}

/**
 * 标记所有系统通知已读
 */
async function markAllAsRead(data, openid) {
  await db.collection('messages')
    .where({ _openid: openid, isRead: false, type: _.neq('private') })
    .update({ data: { isRead: true } })
  return ok(null, '已全部标记已读')
}

/**
 * 清空已读系统通知
 */
async function clearRead(data, openid) {
  const res = await db.collection('messages')
    .where({ _openid: openid, isRead: true, type: _.neq('private') })
    .remove()
  return ok({ removed: res.stats.removed }, '已清空')
}

/**
 * 获取私信会话列表
 * 聚合：按对方openid分组，取最后一条消息，统计未读数
 */
async function getConversations(data, openid) {
  if (!openid) return fail('未登录')
  const page = data.page || 1
  const pageSize = data.pageSize || 50

  // 查询所有和我相关的私信
  const listRes = await db.collection('messages')
    .where(_.or([
      { senderOpenid: openid, type: 'private' },
      { receiverOpenid: openid, type: 'private' }
    ]))
    .orderBy('createTime', 'desc')
    .limit(500) // 拉取最近500条消息做聚合
    .get()

  // 按对方openid分组
  const convMap = {}
  let unreadTotal = 0
  listRes.data.forEach(msg => {
    const peerOpenid = msg.senderOpenid === openid ? msg.receiverOpenid : msg.senderOpenid
    const peerName = msg.senderOpenid === openid ? '对方' : (msg.senderName || '用户')
    if (!convMap[peerOpenid]) {
      convMap[peerOpenid] = {
        peerOpenid,
        peerName: msg.senderOpenid === openid ? '对方' : (msg.senderName || '用户'),
        lastContent: msg.content,
        lastTime: msg.createTime,
        unreadCount: 0,
        productId: msg.productId || ''
      }
      // 如果是对方发给我的且未读，统计未读
      if (msg.receiverOpenid === openid && !msg.isRead) {
        convMap[peerOpenid].unreadCount = 1
        unreadTotal++
      }
    } else {
      // 保留最早（最新）的那条
      if (new Date(msg.createTime) > new Date(convMap[peerOpenid].lastTime)) {
        convMap[peerOpenid].lastContent = msg.content
        convMap[peerOpenid].lastTime = msg.createTime
        convMap[peerOpenid].productId = msg.productId || convMap[peerOpenid].productId
      }
      if (msg.receiverOpenid === openid && !msg.isRead) {
        convMap[peerOpenid].unreadCount++
        unreadTotal++
      }
    }
  })

  // 转数组并按最后消息时间排序
  const list = Object.values(convMap).sort((a, b) => new Date(b.lastTime) - new Date(a.lastTime))
    .map(c => ({ ...c, timeText: formatChatTime(c.lastTime) }))

  return ok({ list, unreadTotal, total: list.length, hasMore: false })
}

/**
 * 获取和某人的聊天记录，同时标记对方消息为已读
 */
async function getChatMessages(data, openid) {
  if (!openid) return fail('未登录')
  if (!data.peerOpenid) return fail('对方openid不能为空')
  const peerOpenid = data.peerOpenid
  const page = data.page || 1
  const pageSize = data.pageSize || 20

  // 查询双方来往消息
  const where = _.and([
    { type: 'private' },
    _.or([
      { senderOpenid: openid, receiverOpenid: peerOpenid },
      { senderOpenid: peerOpenid, receiverOpenid: openid }
    ])
  ])

  const countRes = await db.collection('messages').where(where).count()
  const listRes = await db.collection('messages')
    .where(where)
    .orderBy('createTime', 'desc')
    .skip((page - 1) * pageSize)
    .limit(pageSize)
    .get()

  // 标记对方发给我的消息为已读
  await db.collection('messages')
    .where({ senderOpenid: peerOpenid, receiverOpenid: openid, isRead: false, type: 'private' })
    .update({ data: { isRead: true } })

  // 格式化消息，正序排列（旧→新）
  const list = listRes.data.reverse().map(m => ({
    ...m,
    isSelf: m.senderOpenid === openid,
    timeText: formatChatTime(m.createTime)
  }))

  // 获取对方姓名
  let peerName = '用户'
  if (list.length > 0) {
    const peerMsg = list.find(m => m.senderOpenid === peerOpenid)
    if (peerMsg && peerMsg.senderName) peerName = peerMsg.senderName
  }

  // 查询关联商品信息
  let productInfo = null
  const productMsg = list.find(m => m.productId)
  if (productMsg && productMsg.productId) {
    try {
      const prodRes = await db.collection('products').doc(productMsg.productId).get()
      if (prodRes.data) {
        const price = Number(prodRes.data.price) || 0
        productInfo = {
          _id: prodRes.data._id,
          title: prodRes.data.title,
          price: price.toFixed(2)
        }
        if (prodRes.data.images && prodRes.data.images.length > 0) {
          try {
            const urlRes = await cloud.getTempFileURL({ fileList: [prodRes.data.images[0]] })
            if (urlRes.fileList && urlRes.fileList[0] && urlRes.fileList[0].status === 0) {
              productInfo.coverImage = urlRes.fileList[0].tempFileURL
            }
          } catch (e) {}
        }
      }
    } catch (e) {}
  }

  return ok({ list, total: countRes.total, hasMore: page * pageSize < countRes.total, peerName, productInfo })
}

/**
 * 发送私信
 * data: { receiverOpenid, content, productId? }
 */
async function sendPrivateMessage(data, openid) {
  if (!openid) return fail('未登录')
  if (!data.receiverOpenid) return fail('接收方不能为空')
  if (!data.content || !data.content.trim()) return fail('消息内容不能为空')
  if (data.receiverOpenid === openid) return fail('不能给自己发消息')

  // 获取发送者信息
  let senderName = '用户'
  try {
    const userRes = await db.collection('users').where({ _openid: openid }).limit(1).get()
    if (userRes.data.length > 0 && userRes.data[0].name) {
      senderName = userRes.data[0].name
    }
  } catch (e) {
    console.warn('获取发送者信息失败：', e)
  }

  const now = new Date()
  const msg = {
    type: 'private',
    senderOpenid: openid,
    senderName,
    receiverOpenid: data.receiverOpenid,
    content: data.content.trim(),
    productId: data.productId || '',
    isRead: false,
    createTime: now
  }
  const res = await db.collection('messages').add({ data: msg })

  // 如果关联了商品，查询商品信息返回给前端
  let productInfo = null
  if (data.productId) {
    try {
      const prodRes = await db.collection('products').doc(data.productId).get()
      if (prodRes.data) {
        const price = Number(prodRes.data.price) || 0
        productInfo = {
          _id: prodRes.data._id,
          title: prodRes.data.title,
          price: price.toFixed(2)
        }
        if (prodRes.data.images && prodRes.data.images.length > 0) {
          try {
            const urlRes = await cloud.getTempFileURL({ fileList: [prodRes.data.images[0]] })
            if (urlRes.fileList && urlRes.fileList[0] && urlRes.fileList[0].status === 0) {
              productInfo.coverImage = urlRes.fileList[0].tempFileURL
            }
          } catch (imgErr) {
            console.warn('转换商品图片失败：', imgErr)
          }
        }
      }
    } catch (e) {
      console.warn('查询关联商品失败：', e)
    }
  }

  return ok({
    _id: res._id,
    ...msg,
    isSelf: true,
    timeText: formatChatTime(now),
    productInfo
  }, '发送成功')
}

/**
 * 获取未读私信总数
 */
async function getPrivateUnreadCount(data, openid) {
  if (!openid) return fail('未登录')
  const res = await db.collection('messages')
    .where({ receiverOpenid: openid, isRead: false, type: 'private' })
    .count()
  return ok({ count: res.total })
}

/**
 * 格式化系统通知时间
 */
function formatTime(date) {
  const d = new Date(date)
  const now = new Date()
  const diff = now - d
  if (diff < 60000) return '刚刚'
  if (diff < 3600000) return Math.floor(diff / 60000) + '分钟前'
  if (diff < 86400000) return Math.floor(diff / 3600000) + '小时前'
  if (diff < 604800000) return Math.floor(diff / 86400000) + '天前'
  return `${d.getMonth() + 1}月${d.getDate()}日`
}

/**
 * 格式化聊天时间
 */
function formatChatTime(date) {
  const d = new Date(date)
  const now = new Date()
  const pad = n => (n < 10 ? '0' + n : '' + n)
  const isSameDay = d.getFullYear() === now.getFullYear() && d.getMonth() === now.getMonth() && d.getDate() === now.getDate()
  if (isSameDay) {
    return `${pad(d.getHours())}:${pad(d.getMinutes())}`
  }
  const yesterday = new Date(now)
  yesterday.setDate(yesterday.getDate() - 1)
  const isYesterday = d.getFullYear() === yesterday.getFullYear() && d.getMonth() === yesterday.getMonth() && d.getDate() === yesterday.getDate()
  if (isYesterday) {
    return `昨天 ${pad(d.getHours())}:${pad(d.getMinutes())}`
  }
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`
}

// ========== 主入口 ==========
exports.main = async (event, context) => {
  const { action, data = {} } = event
  const openid = cloud.getWXContext().OPENID

  try {
    switch (action) {
      case 'listMessages': return await listMessages(data, openid)
      case 'getUnreadCount': return await getUnreadCount(data, openid)
      case 'markAsRead': return await markAsRead(data, openid)
      case 'markAllAsRead': return await markAllAsRead(data, openid)
      case 'clearRead': return await clearRead(data, openid)
      case 'getConversations': return await getConversations(data, openid)
      case 'getChatMessages': return await getChatMessages(data, openid)
      case 'sendPrivateMessage': return await sendPrivateMessage(data, openid)
      case 'getPrivateUnreadCount': return await getPrivateUnreadCount(data, openid)
      default: return fail(`未知action: ${action}`)
    }
  } catch (err) {
    console.error('msgFn执行错误：', err)
    return fail(err.message || '服务器内部错误')
  }
}
