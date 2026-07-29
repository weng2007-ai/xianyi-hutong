/**
 * 公益募捐页面逻辑
 * 对接云函数 statFn.getHomeStats / donateFn.listPoints
 * 展示累计公益数据 + 可选物资类型 + 实时收纳点状态
 */
const { callFn } = require('../../utils/cloud.js')

Page({
  data: {
    // 累计捐赠统计（从云函数加载）
    totalWeight: '0.0',
    donationCount: 0,
    helpAreaCount: 0,
    // 公益资金结余
    fundBalance: '0.00',
    // 可捐赠物资类型
    itemTypes: [
      { key: 'bedding', text: '被褥床品', desc: '被子/床垫/枕头', emoji: '🛏️', bgColor: '#FFF7E6' },
      { key: 'book', text: '教材书籍', desc: '课本/参考书/笔记', emoji: '📚', bgColor: '#F0F9EB' },
      { key: 'clothes', text: '衣物', desc: '外套/上衣/裤子', emoji: '👕', bgColor: '#FFF7E6' },
      { key: 'other', text: '其他物资', desc: '生活用品/文具', emoji: '📦', bgColor: '#F0F9EB' }
    ],
    // 收纳点列表（从云函数加载）
    points: [],
    loadingPoints: false
  },

  onShow() {
    this.loadStats()
    this.loadPoints()
    getApp().updateUnreadCount()
  },

  /**
   * 加载累计公益统计
   * 对接云函数 statFn.getHomeStats
   * 返回字段：totalDonationWeight、donationCount、helpAreaCount、fundBalance
   */
  async loadStats() {
    try {
      const result = await callFn('statFn', 'getHomeStats', {}, { showLoading: false })
      const s = result.stats || {}
      this.setData({
        totalWeight: s.totalDonationWeight || '0.0',
        donationCount: s.donationCount || 0,
        helpAreaCount: s.helpAreaCount || 0,
        fundBalance: s.fundBalance || '0.00'
      })
    } catch (err) {
      console.error('加载公益统计失败：', err)
    }
  },

  /**
   * 加载收纳点列表
   * 对接云函数 donateFn.listPoints
   * 返回字段：包含 currentLoad / capacity / status，前端用于显示实时容量
   */
  async loadPoints() {
    this.setData({ loadingPoints: true })
    try {
      const result = await callFn('donateFn', 'listPoints', {}, { showLoading: false })
      this.setData({
        points: (result.list || []).map(p => ({
          ...p,
          // 容量百分比（用于UI进度条）
          loadPercent: p.capacity > 0 ? Math.min(100, Math.round(p.currentLoad / p.capacity * 100)) : 0,
          statusText: p.status === 'active' ? '可用' : (p.status === 'full' ? '已满' : '已关闭')
        })),
        loadingPoints: false
      })
    } catch (err) {
      console.error('加载收纳点失败：', err)
      this.setData({ loadingPoints: false })
    }
  },

  // ========== 跳转方法 ==========
  goDonateForm() {
    const app = getApp()
    if (!app.checkLogin()) {
      wx.showToast({ title: '请先登录后再捐赠', icon: 'none' })
      setTimeout(() => app.navigateToLogin('/pages/donate/donate'), 1000)
      return
    }
    wx.navigateTo({ url: '/pages/donate-form/donate-form' })
  },

  goDonateFormWithType(e) {
    const app = getApp()
    if (!app.checkLogin()) {
      wx.showToast({ title: '请先登录后再捐赠', icon: 'none' })
      setTimeout(() => app.navigateToLogin('/pages/donate/donate'), 1000)
      return
    }
    const type = e.currentTarget.dataset.type
    wx.navigateTo({ url: `/pages/donate-form/donate-form?type=${type}` })
  },

  viewAllPoints() {
    // 收纳点已直接在页面展示，这里仅提示
    wx.showToast({ title: '收纳点已在下方展示', icon: 'none' })
  },

  goMyDonations() {
    const app = getApp()
    if (!app.checkLogin()) {
      wx.showToast({ title: '请先登录', icon: 'none' })
      setTimeout(() => app.navigateToLogin('/pages/donate/donate'), 1000)
      return
    }
    wx.navigateTo({ url: '/pages/profile-donations/profile-donations' })
  }
})
