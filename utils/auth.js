/**
 * 身份鉴权工具
 * 负责登录态校验、登录拦截
 */

/**
 * 校验登录状态，未登录则跳转登录页
 * @param {Object} page 当前页面实例（用于获取路由）
 * @returns {boolean} 是否已登录
 */
function requireLogin(page) {
  const app = getApp()
  if (app.checkLogin()) {
    return true
  }
  // 获取当前页面路由作为回跳地址
  const pages = getCurrentPages()
  const currentPage = pages[pages.length - 1]
  const route = currentPage ? `/${currentPage.route}` : ''
  wx.showToast({
    title: '请先登录后再操作',
    icon: 'none'
  })
  setTimeout(() => {
    app.navigateToLogin(route)
  }, 1000)
  return false
}

/**
 * 获取当前用户信息
 * @returns {Object|null} 用户信息
 */
function getCurrentUser() {
  const app = getApp()
  return app.globalData.userInfo
}

/**
 * 获取当前用户学号
 * @returns {string|null} 学号
 */
function getCurrentStudentId() {
  const user = getCurrentUser()
  return user ? user.studentId : null
}

module.exports = {
  requireLogin,
  getCurrentUser,
  getCurrentStudentId
}
