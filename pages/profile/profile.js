/**
 * 个人中心逻辑
 * 展示用户信息、统计数据、未读消息数
 * 对接云函数 statFn.getProfileStats / msgFn.getUnreadCount
 */
const { callFn, uploadFile } = require('../../utils/cloud.js')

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
      this.loadTotalUnread()
    }
    app.updateUnreadCount()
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
   * 加载总未读数（系统通知 + 私信）
   */
  async loadTotalUnread() {
    try {
      const [sysResult, chatResult] = await Promise.all([
        callFn('msgFn', 'getUnreadCount', {}, { showLoading: false }),
        callFn('msgFn', 'getPrivateUnreadCount', {}, { showLoading: false })
      ])
      this.setData({
        unreadCount: (sysResult.count || 0) + (chatResult.count || 0)
      })
    } catch (err) {
      console.error('加载未读消息数失败：', err)
    }
  },

  // ========== 头像 ==========
  /**
   * 点击头像 - 从相册选择图片更换头像
   */
  onAvatarTap() {
    if (!this.checkLogin()) return
    wx.chooseMedia({
      count: 1,
      mediaType: ['image'],
      sourceType: ['album', 'camera'],
      sizeType: ['compressed'],
      success: (res) => {
        const path = res.tempFiles[0].tempFilePath
        this._uploadAvatar(path)
      }
    })
  },

  /**
   * 上传头像到云存储并更新用户信息
   */
  async _uploadAvatar(filePath) {
    wx.showLoading({ title: '上传中...', mask: true })
    try {
      // 压缩图片
      let finalPath = filePath
      try {
        const compressed = await new Promise((resolve, reject) => {
          wx.compressImage({
            src: filePath,
            quality: 80,
            compressedWidth: 400,
            success: r => resolve(r.tempFilePath),
            fail: reject
          })
        })
        finalPath = compressed
      } catch (e) {
        // 压缩失败用原图
      }

      // 上传到云存储
      const ext = finalPath.split('.').pop() || 'png'
      const cloudPath = `avatars/${Date.now()}_${Math.floor(Math.random() * 1000)}.${ext}`
      const fileID = await uploadFile(finalPath, cloudPath)

      // 调用云函数更新头像
      const result = await callFn('userFn', 'updateProfile', { avatar: fileID }, { showLoading: false })
      const app = getApp()
      app.saveLogin(result.user, app.globalData.token)
      this.setData({ userInfo: result.user })
      wx.hideLoading()
      wx.showToast({ title: '头像更新成功', icon: 'success' })
    } catch (err) {
      wx.hideLoading()
      console.error('头像上传失败：', err)
      wx.showToast({ title: '头像上传失败', icon: 'none' })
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
