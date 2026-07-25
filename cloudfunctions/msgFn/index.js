/**
 * msgFn - 消息通知云函数
 * 职责：消息列表、未读数、标记已读、全部已读、清空已读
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

/** 消息类型中文名映射 */
const TYPE_TEXT = {
  order: '订单',
  donation: '捐赠',
  logistics: '物流',
  system: '系统',
  ai: 'AI'
}

/** 消息图标映射 */
const TYPE_ICON = {
  order: '🛍️',
  donation: '💝',
  logistics: '🚚',
  system: '📢',
  ai: '🤖'
}

/**
 * 消息列表
 * data: { type?, page=1, pageSize=20 }
 */
async function listMessages(data, openid) {
  if (!openid) return fail('未登录')
  const page = data.page || 1
  const pageSize = data.pageSize || 20
  const where = { _openid: openid }
  if (data.type && data.type !== 'all') where.type = data.type

  const countRes = await db.collection('messages').where(where).count()
  const listRes = await db.collection('messages')
    .where(where)
    .orderBy('createTime', 'desc')
    .skip((page - 1) * pageSize)
    .limit(pageSize)
    .get()

  // 补充展示字段
  const pad = n => (n < 10 ? '0' + n : '' + n)
  const now = new Date()
  const list = listRes.data.map(m => {
    const t = new Date(m.createTime)
    let timeDesc = ''
    const diff = now - t
    if (diff < 3600000) timeDesc = `${Math.floor(diff / 60000)}分钟前`
    else if (diff < 86400000) timeDesc = `${Math.floor(diff / 3600000)}小时前`
    else if (diff < 86400000 * 7) timeDesc = `${Math.floor(diff / 86400000)}天前`
    else timeDesc = `${t.getFullYear()}-${pad(t.getMonth() + 1)}-${pad(t.getDate())}`
    return {
      ...m,
      typeText: TYPE_TEXT[m.type] || '通知',
      icon: TYPE_ICON[m.type] || '🔔',
      typeClass: m.type,
      timeDesc,
      read: m.isRead,
      linkType: m.type,
      linkId: m.refId || ''
    }
  })
  return ok({
    list,
    total: countRes.total,
    page,
    pageSize,
    hasMore: page * pageSize < countRes.total
  })
}

/**
 * 获取未读消息数
 */
async function getUnreadCount(data, openid) {
  if (!openid) return fail('未登录')
  const res = await db.collection('messages')
    .where({ _openid: openid, isRead: false })
    .count()
  return ok({ count: res.total })
}

/**
 * 标记单条已读
 * data: { messageId }
 */
async function markAsRead(data, openid) {
  if (!openid) return fail('未登录')
  if (!data.messageId) return fail('消息ID不能为空')
  await db.collection('messages').doc(data.messageId).update({
    data: { isRead: true }
  })
  return ok({}, '已标记为已读')
}

/**
 * 全部标记已读
 */
async function markAllAsRead(data, openid) {
  if (!openid) return fail('未登录')
  // 注意：云数据库批量更新需使用 where + update，单次最多更新100条
  const res = await db.collection('messages')
    .where({ _openid: openid, isRead: false })
    .update({ data: { isRead: true } })
  return ok({ updated: res.stats.updated }, '已全部标记为已读')
}

/**
 * 清空已读消息（软删除：标记为 deleted）
 * data: {}
 */
async function clearRead(data, openid) {
  if (!openid) return fail('未登录')
  const res = await db.collection('messages')
    .where({ _openid: openid, isRead: true })
    .remove()
  return ok({ removed: res.stats.removed }, '已清空已读消息')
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
      default: return fail(`未知action: ${action}`)
    }
  } catch (err) {
    console.error('[msgFn] error:', err)
    return fail(err.errMsg || err.message || '操作失败')
  }
}
