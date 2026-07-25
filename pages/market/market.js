/**
 * 二手市集逻辑
 * 商品列表展示、分类筛选、关键词搜索、分页加载
 */
const { callFn } = require('../../utils/cloud.js')
const { categoryText, conditionText } = require('../../utils/format.js')

/**
 * 分类→emoji/占位色映射（云存储图片未加载时使用）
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
    // 搜索关键词
    keyword: '',
    // 当前选中分类
    currentCategory: '',
    // 当前排序方式
    currentSort: 'latest',
    // 分类列表
    categories: [
      { key: 'bedding', text: '被褥床品', emoji: '🛏️' },
      { key: 'book', text: '教材书籍', emoji: '📚' },
      { key: 'bike', text: '自行车', emoji: '🚲' },
      { key: 'daily', text: '宿舍日用', emoji: '🧴' },
      { key: 'electronic', text: '电子设备', emoji: '💻' },
      { key: 'other', text: '其他', emoji: '📦' }
    ],
    // 商品列表
    productList: [],
    // 分页参数
    page: 1,
    pageSize: 10,
    // 状态
    loading: false,
    noMore: false
  },

  onLoad() {
    this.loadProducts(true)
  },

  onShow() {
    // 从发布页返回时刷新列表
    this.loadProducts(true)
  },

  /**
   * 加载商品列表
   * 对接云函数 tradeFn.listProducts
   */
  async loadProducts(reset = false) {
    if (this.data.loading) return
    if (reset) {
      this.setData({ page: 1, noMore: false, productList: [] })
    }
    if (this.data.noMore) return

    this.setData({ loading: true })

    try {
      const result = await callFn('tradeFn', 'listProducts', {
        keyword: this.data.keyword,
        category: this.data.currentCategory,
        page: this.data.page,
        pageSize: this.data.pageSize
      }, { showLoading: false })

      // 数据库字段→前端展示字段映射
      const list = (result.list || []).map(item => {
        const style = CATEGORY_STYLE[item.category] || CATEGORY_STYLE.other
        return {
          ...item,
          price: item.price != null ? item.price.toFixed(2) : '0.00',
          categoryText: item.categoryText || categoryText(item.category),
          conditionText: conditionText(item.condition),
          emoji: style.emoji,
          placeholderColor: style.color,
          // 若有云存储fileID，前端 <image> 可直接加载
          coverImage: (item.images && item.images.length > 0) ? item.images[0] : ''
        }
      })

      this.setData({
        productList: reset ? list : [...this.data.productList, ...list],
        page: this.data.page + 1,
        noMore: !result.hasMore,
        loading: false
      })
    } catch (err) {
      console.error('加载商品列表失败：', err)
      this.setData({ loading: false })
    }
  },

  // ========== 事件处理 ==========
  onSearchTap() {},

  onKeywordInput(e) {
    this.setData({ keyword: e.detail.value })
  },

  onClearKeyword() {
    this.setData({ keyword: '' })
    this.loadProducts(true)
  },

  onSearch() {
    this.loadProducts(true)
  },

  onCategoryTap(e) {
    this.setData({ currentCategory: e.currentTarget.dataset.cat })
    this.loadProducts(true)
  },

  onSortTap(e) {
    this.setData({ currentSort: e.currentTarget.dataset.sort })
    this.loadProducts(true)
  },

  goDetail(e) {
    const id = e.currentTarget.dataset.id
    wx.navigateTo({ url: `/pages/market-detail/market-detail?id=${id}` })
  },

  goPublish() {
    const app = getApp()
    if (!app.checkLogin()) {
      wx.showToast({ title: '请先登录', icon: 'none' })
      setTimeout(() => app.navigateToLogin('/pages/market/market'), 1000)
      return
    }
    wx.navigateTo({ url: '/pages/market-publish/market-publish' })
  },

  onReachBottom() {
    this.loadProducts(false)
  }
})
