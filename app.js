/**
 * 小程序全局入口
 * 负责云开发初始化、全局状态管理、登录态恢复
 */

const config = require('./config.js')

App({
  /**
   * 全局共享数据
   * 各页面通过 app.globalData 访问
   */
  globalData: {
    // 当前登录用户信息（登录后填充）
    userInfo: null,
    // 登录态token
    token: null,
    // 是否已完成登录初始化
    isLoginReady: false,
    // 系统信息（状态栏高度等，用于自定义导航）
    systemInfo: null,
    // 安全区域信息
    safeArea: null,
    // 消息未读总数（系统通知 + 私信）
    totalUnread: 0
  },

  /**
   * 小程序启动时执行
   * 1. 初始化云开发
   * 2. 获取系统信息
   * 3. 尝试恢复登录态
   */
  onLaunch() {
    // 初始化云开发
    if (!wx.cloud) {
      console.error('请使用 2.2.3 或以上基础库以使用云能力')
    } else {
      wx.cloud.init({
        env: config.cloudEnvId,
        traceUser: true
      })
    }

    // 获取系统信息（用于适配刘海屏、状态栏）
    const systemInfo = wx.getSystemInfoSync()
    this.globalData.systemInfo = systemInfo
    this.globalData.safeArea = systemInfo.safeArea

    // 尝试从本地缓存恢复登录态
    this.restoreLogin()
  },

  /**
   * 从本地缓存恢复登录状态
   * 避免每次冷启动都要求用户重新登录
   */
  restoreLogin() {
    try {
      const userInfo = wx.getStorageSync('userInfo')
      const token = wx.getStorageSync('token')
      if (userInfo && token) {
        this.globalData.userInfo = userInfo
        this.globalData.token = token
      }
    } catch (e) {
      console.error('恢复登录态失败：', e)
    } finally {
      this.globalData.isLoginReady = true
    }
  },

  /**
   * 校验是否已登录
   * @returns {boolean} 是否登录
   */
  checkLogin() {
    return !!(this.globalData.userInfo && this.globalData.token)
  },

  /**
   * 跳转到登录页
   * @param {string} redirectPath 登录成功后回跳路径
   */
  navigateToLogin(redirectPath) {
    const url = redirectPath
      ? `/pages/login/login?redirect=${encodeURIComponent(redirectPath)}`
      : '/pages/login/login'
    wx.navigateTo({ url })
  },

  /**
   * 保存登录信息
   * @param {Object} userInfo 用户信息
   * @param {string} token 登录令牌
   */
  saveLogin(userInfo, token) {
    this.globalData.userInfo = userInfo
    this.globalData.token = token
    wx.setStorageSync('userInfo', userInfo)
    wx.setStorageSync('token', token)
  },

  /**
   * 退出登录，清空状态
   */
  logout() {
    this.globalData.userInfo = null
    this.globalData.token = null
    this.globalData.totalUnread = 0
    wx.removeStorageSync('userInfo')
    wx.removeStorageSync('token')
    this.updateTabBarBadge()
  },

  /**
   * 获取消息未读总数并更新tabBar角标
   * 在各tabBar页面onShow时调用
   */
  async updateUnreadCount() {
    if (!this.checkLogin()) {
      this.globalData.totalUnread = 0
      this.updateTabBarBadge()
      return
    }
    try {
      const { callFn } = require('./utils/cloud.js')
      const [sysResult, chatResult] = await Promise.all([
        callFn('msgFn', 'getUnreadCount', {}, { showLoading: false }),
        callFn('msgFn', 'getPrivateUnreadCount', {}, { showLoading: false })
      ])
      const total = (sysResult.count || 0) + (chatResult.count || 0)
      this.globalData.totalUnread = total
      this.updateTabBarBadge()
    } catch (err) {
      console.error('获取未读数失败：', err)
    }
  },

  /**
   * 更新"我的"tabBar角标
   * @param {number} index tabBar索引，默认4（我的）
   */
  updateTabBarBadge(index = 4) {
    const count = this.globalData.totalUnread || 0
    if (count > 0) {
      wx.setTabBarBadge({ index, text: String(count > 99 ? '99+' : count) })
    } else {
      wx.removeTabBarBadge({ index })
    }
  }
})
