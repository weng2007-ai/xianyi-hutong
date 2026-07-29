/**
 * 我的闲置逻辑
 * 对接云函数 tradeFn.listMyProducts / offShelf / reshelf / deleteProduct
 */
const { callFn } = require('../../utils/cloud.js')
const { productStatusText, categoryText, formatTime, formatMoney } = require('../../utils/format.js')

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
    currentStatus: 'all',
    statusTabs: [
      { key: 'all', text: '全部' },
      { key: 'on_sale', text: '在售' },
      { key: 'sold', text: '已售' },
      { key: 'off_shelf', text: '已下架' }
    ],
    productList: [],
    loading: false
  },

  onShow() {
    this.loadProducts()
  },

  /**
   * 加载我的闲置
   * 对接云函数 tradeFn.listMyProducts
   */
  async loadProducts() {
    if (this.data.loading) return
    this.setData({ loading: true })

    try {
      const result = await callFn('tradeFn', 'listMyProducts', {
        status: this.data.currentStatus,
        page: 1,
        pageSize: 50
      }, { showLoading: false })

      // 数据库字段→前端展示字段映射
      const list = (result.list || []).map(item => {
        const style = CATEGORY_STYLE[item.category] || CATEGORY_STYLE.other
        return {
          ...item,
          price: formatMoney(item.price),
          statusText: productStatusText(item.status),
          statusClass: item.status,
          createTimeText: formatTime(item.createTime),
          emoji: style.emoji,
          placeholderColor: style.color,
          coverImage: (item.images && item.images.length > 0) ? item.images[0] : ''
        }
      })

      this.setData({ productList: list, loading: false })
    } catch (err) {
      console.error('加载我的闲置失败：', err)
      this.setData({ loading: false })
    }
  },

  onStatusChange(e) {
    this.setData({ currentStatus: e.currentTarget.dataset.status })
    this.loadProducts()
  },

  goDetail(e) {
    wx.navigateTo({ url: `/pages/market-detail/market-detail?id=${e.currentTarget.dataset.id}` })
  },

  goPublish() {
    wx.navigateTo({ url: '/pages/market-publish/market-publish' })
  },

  goOrders() {
    wx.navigateTo({ url: '/pages/profile-orders/profile-orders' })
  },

  onEdit(e) {
    wx.showToast({ title: '编辑功能开发中', icon: 'none' })
  },

  /**
   * 下架
   * 对接云函数 tradeFn.offShelf
   */
  onOffShelf(e) {
    const id = e.currentTarget.dataset.id
    wx.showModal({
      title: '提示',
      content: '确定要下架该商品吗？',
      success: async (res) => {
        if (res.confirm) {
          try {
            await callFn('tradeFn', 'offShelf', { productId: id }, {
              showLoading: true, loadingText: '下架中...'
            })
            wx.showToast({ title: '已下架', icon: 'success' })
            this.loadProducts()
          } catch (err) {
            console.error('下架失败：', err)
          }
        }
      }
    })
  },

  /**
   * 撤销发布（一键撤回，卖家反悔专用）
   * 与下架的区别：直接删除商品 + 自动取消关联订单 + 退款
   * 对接云函数 tradeFn.revokeProduct
   */
  onRevoke(e) {
    const id = e.currentTarget.dataset.id
    const title = e.currentTarget.dataset.title || ''
    wx.showModal({
      title: '撤销发布',
      content: `确定撤销"${title}"吗？\n\n撤销后商品将立即下线删除${'\n'}若有买家已下单将自动取消并退款`,
      confirmText: '确认撤销',
      confirmColor: '#FF4D4F',
      success: async (res) => {
        if (res.confirm) {
          try {
            const result = await callFn('tradeFn', 'revokeProduct', {
              productId: id,
              reason: '卖家主动撤销'
            }, {
              showLoading: true, loadingText: '撤销中...'
            })
            wx.showToast({ title: result.message || '已撤销', icon: 'success', duration: 2000 })
            this.loadProducts()
          } catch (err) {
            console.error('撤销失败：', err)
            wx.showToast({ title: err.message || '撤销失败', icon: 'none' })
          }
        }
      }
    })
  },

  /**
   * 重新上架
   * 对接云函数 tradeFn.reshelf
   */
  async onReshelf(e) {
    const id = e.currentTarget.dataset.id
    try {
      await callFn('tradeFn', 'reshelf', { productId: id }, {
        showLoading: true, loadingText: '上架中...'
      })
      wx.showToast({ title: '已重新上架', icon: 'success' })
      this.loadProducts()
    } catch (err) {
      console.error('上架失败：', err)
    }
  }
})
