/**
 * userFn - 用户云函数
 * 职责：学号登录注册、获取/更新用户信息、信用分查询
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

/**
 * 校验学号格式（深信院学号：10位数字，示例2023000001）
 */
function isValidStudentId(sid) {
  return /^\d{10}$/.test(sid)
}

/**
 * 登录/注册
 * 首次登录自动注册（学号未占用时）；学号已存在则绑定当前 openid
 * data: { studentId, name, college?, grade?, phone? }
 */
async function login(data, openid) {
  const { studentId, name, college = '', grade = '', phone = '' } = data
  // 参数校验
  if (!studentId) return fail('学号不能为空')
  if (!isValidStudentId(studentId)) return fail('学号格式不正确（需10位数字）')
  if (!name) return fail('姓名不能为空')
  if (!openid) return fail('未获取到用户身份，请重新登录')

  // 查询学号是否已注册
  const existBySid = await db.collection('users').where({ studentId }).get()
  if (existBySid.data.length > 0) {
    const user = existBySid.data[0]
    // 预置账号（_openid 为空）：校验姓名匹配后绑定当前 openid
    if (!user._openid) {
      if (user.name !== name) {
        return fail('姓名与学号不匹配，请检查后重试')
      }
      await db.collection('users').doc(user._id).update({
        data: {
          _openid: openid,
          updateTime: new Date()
        }
      })
      const fresh = await db.collection('users').doc(user._id).get()
      return ok({ user: fresh.data, isFirstLogin: false }, '登录成功')
    }
    // 学号已存在：校验 openid 是否一致（防止冒用他人学号）
    if (user._openid && user._openid !== openid) {
      return fail('该学号已被其他用户绑定，请联系管理员')
    }
    // 同一用户重复登录：更新 openid（openid 可能因重新关注小程序而变化）及最新信息
    const updateData = {
      _openid: openid,
      name,
      updateTime: new Date()
    }
    if (college) updateData.college = college
    if (grade) updateData.grade = grade
    if (phone) updateData.phone = phone
    await db.collection('users').doc(user._id).update({ data: updateData })
    const fresh = await db.collection('users').doc(user._id).get()
    return ok({ user: fresh.data, isFirstLogin: false }, '登录成功')
  }

  // 首次注册：检查当前 openid 是否已绑定其他学号
  const existByOpenid = await db.collection('users').where({ _openid: openid }).get()
  if (existByOpenid.data.length > 0) {
    return fail('当前微信账号已绑定其他学号，请先解绑或联系管理员')
  }

  // 创建新用户
  const now = new Date()
  const newUser = {
    _openid: openid,
    studentId,
    name,
    college,
    grade,
    phone,
    avatar: '',
    creditScore: 100,
    role: 'student',
    status: 'active',
    createTime: now,
    updateTime: now
  }
  const addRes = await db.collection('users').add({ data: newUser })
  const full = await db.collection('users').doc(addRes._id).get()
  return ok({ user: full.data, isFirstLogin: true }, '注册成功，欢迎加入闲益互通')
}

/**
 * 获取当前用户信息
 */
async function getProfile(data, openid) {
  if (!openid) return fail('未登录')
  const res = await db.collection('users').where({ _openid: openid }).get()
  if (res.data.length === 0) return fail('用户信息不存在，请重新登录')
  return ok({ user: res.data[0] })
}

/**
 * 更新用户信息
 * data: { name?, college?, grade?, phone?, avatar? }
 */
async function updateProfile(data, openid) {
  if (!openid) return fail('未登录')
  const res = await db.collection('users').where({ _openid: openid }).get()
  if (res.data.length === 0) return fail('用户不存在')
  const allowed = ['name', 'college', 'grade', 'phone', 'avatar']
  const updateData = { updateTime: new Date() }
  let changed = false
  for (const key of allowed) {
    if (data[key] !== undefined) {
      updateData[key] = data[key]
      changed = true
    }
  }
  if (!changed) return fail('没有可更新的字段')
  await db.collection('users').doc(res.data[0]._id).update({ data: updateData })
  const fresh = await db.collection('users').doc(res.data[0]._id).get()
  return ok({ user: fresh.data }, '更新成功')
}

/**
 * 获取个人中心统计数据（发布数、订单数、捐赠数）
 */
async function getMyStats(data, openid) {
  if (!openid) return fail('未登录')
  const userRes = await db.collection('users').where({ _openid: openid }).get()
  if (userRes.data.length === 0) return ok({ publishCount: 0, orderCount: 0, donationCount: 0 })
  const user = userRes.data[0]

  // 并发统计三类数据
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

// ========== 主入口 ==========
exports.main = async (event, context) => {
  const { action, data = {} } = event
  // 从云函数上下文获取调用者 openid（微信自动注入）
  const openid = cloud.getWXContext().OPENID

  try {
    switch (action) {
      case 'login': return await login(data, openid)
      case 'getProfile': return await getProfile(data, openid)
      case 'updateProfile': return await updateProfile(data, openid)
      case 'getMyStats': return await getMyStats(data, openid)
      default: return fail(`未知action: ${action}`)
    }
  } catch (err) {
    console.error('[userFn] error:', err)
    return fail(err.errMsg || err.message || '操作失败')
  }
}
