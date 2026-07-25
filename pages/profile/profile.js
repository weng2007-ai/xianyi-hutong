/**
 * 个人中心逻辑
 * 展示用户信息、统计数据、未读消息数
 * 对接云函数 statFn.getProfileStats / msgFn.getUnreadCount
 */
const { callFn } = require('../../utils/cloud.js')

Page({
  data: {
    userInfo: null,
    unreadCount: 0,
    dataSummary: {
      publishCount: 0,
      orderCount: 0,
      donationCount: 0
    }
  },

  onShow() {
    const app = getApp()
    this.setData({ userInfo: app.globalData.userInfo })
    if (app.globalData.userInfo) {
      this.loadDataSummary()
      this.loadUnreadCount()
    }
  },

  /**
   * 加载数据统计
   * 对接云函数 statFn.getProfileStats
   * 返回：publishCount / orderCount / donationCount
   */
  async loadDataSummary() {
    try {
      const result = await callFn('statFn', 'getProfileStats', {}, { showLoading: false })
      this.setData({
        dataSummary: {
          publishCount: result.publishCount || 0,
          orderCount: result.orderCount || 0,
          donationCount: result.donationCount || 0
        }
      })
    } catch (err) {
      console.error('加载个人统计失败：', err)
    }
  },

  /**
   * 加载未读消息数
   * 对接云函数 msgFn.getUnreadCount
   * 返回：count（按 type 分组的未读数 + total）
   */
  async loadUnreadCount() {
    try {
      const result = await callFn('msgFn', 'getUnreadCount', {}, { showLoading: false })
      this.setData({ unreadCount: result.total || 0 })
    } catch (err) {
      console.error('加载未读消息数失败：', err)
    }
  },

  // ========== 跳转方法 ==========
  goLogin() {
    wx.navigateTo({ url: '/pages/login/login' })
  },

  goMyProducts() {
    if (!this.checkLogin()) return
    wx.navigateTo({ url: '/pages/profile-products/profile-products' })
  },

  goMyOrders() {
    if (!this.checkLogin()) return
    wx.navigateTo({ url: '/pages/profile-orders/profile-orders' })
  },

  goMyDonations() {
    if (!this.checkLogin()) return
    wx.navigateTo({ url: '/pages/profile-donations/profile-donations' })
  },

  goMyWallet() {
    if (!this.checkLogin()) return
    wx.navigateTo({ url: '/pages/profile-wallet/profile-wallet' })
  },

  goMessages() {
    if (!this.checkLogin()) return
    wx.navigateTo({ url: '/pages/profile-messages/profile-messages' })
  },

  goChat() {
    wx.navigateTo({ url: '/pages/chat/chat' })
  },

  goAbout() {
    wx.showModal({
      title: '关于闲益互通',
      content: '校园闲置流转&公益捐赠溯源小程序，让毕业季闲置物品焕发新生，每笔交易手续费专款专用于公益物资物流运输。',
      showCancel: false,
      confirmText: '我知道了'
    })
  },

  onLogout() {
    wx.showModal({
      title: '提示',
      content: '确定要退出登录吗？',
      success: (res) => {
        if (res.confirm) {
          getApp().logout()
          this.setData({ userInfo: null })
          wx.showToast({ title: '已退出登录', icon: 'success' })
        }
      }
    })
  },

  checkLogin() {
    const app = getApp()
    if (app.checkLogin()) return true
    wx.showToast({ title: '请先登录', icon: 'none' })
    setTimeout(() => app.navigateToLogin('/pages/profile/profile'), 1000)
    return false
  }
})
