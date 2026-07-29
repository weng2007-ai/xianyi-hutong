/**
 * 首页逻辑
 * 展示公益数据总览、快捷入口、推荐商品
 */
const { callFn } = require('../../utils/cloud.js')
const { formatMoney } = require('../../utils/format.js')

/**
 * 分类→emoji/占位色映射
 */
const CATEGORY_STYLE = {
  bedding: { emoji: '🛏️', color: '#F0F9EB' },
  book: { emoji: '📚', color: '#FFF7E6' },
  bike: { emoji: '🚲', color: '#F0F9EB' },
  daily: { emoji: '🧴', color: '#FFF7E6' },
  electronic: { emoji: '💻', color: '#F0F9EB' },
  clothes: { emoji: '👕', color: '#FFF7E6' },
  other: { emoji: '📦', color: '#F5F5F5' }
}

Page({
  data: {
    // 用户信息
    userInfo: {},
    // 轮播Banner数据
    banners: [
      { id: 1, title: '毕业季闲置流转', desc: '让闲置物品找到新主人', color: 'linear-gradient(135deg, #52C41A, #73D13D)' },
      { id: 2, title: '公益捐赠暖人心', desc: '您的闲置是远方的礼物', color: 'linear-gradient(135deg, #FF9F40, #FFB266)' },
      { id: 3, title: '全程透明溯源', desc: '每一笔手续费都看得见', color: 'linear-gradient(135deg, #1890FF, #69C0FF)' }
    ],
    // 活动公告（从云函数加载）
    notices: [],
    // 公益数据总览（从云函数加载）
    stats: {
      tradeAmount: '0.00',
      donationCount: 0,
      totalWeight: '0.0',
      fundBalance: '0.00'
    },
    // 推荐商品列表（从云函数加载）
    recommendList: []
  },

  onLoad() {
    // 获取用户信息（可能未登录）
    const app = getApp()
    this.setData({ userInfo: app.globalData.userInfo || {} })
  },

  onShow() {
    // 每次显示页面刷新用户信息与统计数据
    const app = getApp()
    if (app.globalData.userInfo) {
      this.setData({ userInfo: app.globalData.userInfo })
    }
    this.loadStats()
    this.loadNotices()
    this.loadRecommend()
    app.updateUnreadCount()
  },

  /**
   * 加载公益数据总览
   * 对接云函数 statFn.getHomeStats
   * 返回：totalTradeAmount / donationCount / totalDonationWeight / fundBalance
   */
  async loadStats() {
    try {
      const result = await callFn('statFn', 'getHomeStats', {}, { showLoading: false })
      const s = result.stats || {}
      this.setData({
        stats: {
          tradeAmount: s.totalTradeAmount || '0.00',
          donationCount: s.donationCount || 0,
          totalWeight: s.totalDonationWeight || '0.0',
          fundBalance: s.fundBalance || '0.00'
        }
      })
    } catch (err) {
      console.error('加载公益统计失败：', err)
    }
  },

  /**
   * 加载活动公告
   * 对接云函数 statFn.getAnnouncements
   * 返回：list（messages 表中 type=system 的最新3条）
   */
  async loadNotices() {
    try {
      const result = await callFn('statFn', 'getAnnouncements', {}, { showLoading: false })
      const list = (result.list || []).map(m => m.title || m.content)
      this.setData({ notices: list })
    } catch (err) {
      console.error('加载公告失败：', err)
    }
  },

  /**
   * 加载推荐商品列表
   * 对接云函数 tradeFn.listProducts（取最新4条在售商品）
   */
  async loadRecommend() {
    try {
      const result = await callFn('tradeFn', 'listProducts', {
        page: 1,
        pageSize: 4
      }, { showLoading: false })

      const list = (result.list || []).map(item => {
        const style = CATEGORY_STYLE[item.category] || CATEGORY_STYLE.other
        return {
          ...item,
          price: item.price != null ? formatMoney(item.price) : '0.00',
          emoji: style.emoji,
          placeholderColor: style.color,
          coverImage: (item.images && item.images.length > 0) ? item.images[0] : ''
        }
      })

      this.setData({ recommendList: list })
    } catch (err) {
      console.error('加载推荐商品失败：', err)
    }
  },

  // ========== 跳转方法 ==========
  goSearch() {
    wx.switchTab({ url: '/pages/market/market' })
  },

  goPublish() {
    if (!this.checkLogin()) return
    wx.navigateTo({ url: '/pages/market-publish/market-publish' })
  },

  goDonate() {
    wx.switchTab({ url: '/pages/donate/donate' })
  },

  goChat() {
    wx.navigateTo({ url: '/pages/chat/chat' })
  },

  goTrace() {
    wx.switchTab({ url: '/pages/trace/trace' })
  },

  goMarket() {
    wx.switchTab({ url: '/pages/market/market' })
  },

  goDetail(e) {
    const id = e.currentTarget.dataset.id
    wx.navigateTo({ url: `/pages/market-detail/market-detail?id=${id}` })
  },

  /**
   * 登录态校验
   */
  checkLogin() {
    const app = getApp()
    if (app.checkLogin()) return true
    wx.showToast({ title: '请先登录后再操作', icon: 'none' })
    setTimeout(() => {
      app.navigateToLogin('/pages/home/home')
    }, 1000)
    return false
  },

  onPullDownRefresh() {
    this.loadStats()
    this.loadRecommend()
    setTimeout(() => wx.stopPullDownRefresh(), 1000)
  }
})
