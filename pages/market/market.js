/**
 * 二手市集逻辑
 * 商品列表展示、分类筛选、关键词搜索、分页加载
 */
const { callFn } = require('../../utils/cloud.js')
const { categoryText, conditionText } = require('../../utils/format.js')

/**
 * 分类→emoji/占位色映射（云存储图片未加载时使用）
 * 细分类全部映射到对应emoji
 */
const CATEGORY_STYLE = {
  // 床品类
  bedding: { emoji: '🛏️', color: '#F0F9EB' },
  bedding_quilt: { emoji: '🛏️', color: '#F0F9EB' },
  bedding_pad: { emoji: '🛏️', color: '#F0F9EB' },
  bedding_sheet: { emoji: '🛏️', color: '#F0F9EB' },
  bedding_pillow: { emoji: '🛏️', color: '#F0F9EB' },
  // 书籍类
  book: { emoji: '📚', color: '#FFF7E6' },
  book_textbook: { emoji: '📚', color: '#FFF7E6' },
  book_novel: { emoji: '📖', color: '#FFF7E6' },
  book_exam: { emoji: '📝', color: '#FFF7E6' },
  // 代步类
  bike: { emoji: '🚲', color: '#F0F9EB' },
  bike_bicycle: { emoji: '🚲', color: '#F0F9EB' },
  bike_ebike: { emoji: '🛵', color: '#F0F9EB' },
  bike_skateboard: { emoji: '🛹', color: '#F0F9EB' },
  // 小电子类
  electronic: { emoji: '💻', color: '#F0F9EB' },
  elec_mouse: { emoji: '🖱️', color: '#F0F9EB' },
  elec_keyboard: { emoji: '⌨️', color: '#F0F9EB' },
  elec_earphone: { emoji: '🎧', color: '#F0F9EB' },
  elec_upan: { emoji: '💾', color: '#F0F9EB' },
  elec_powerbank: { emoji: '🔋', color: '#F0F9EB' },
  elec_charger: { emoji: '🔌', color: '#F0F9EB' },
  elec_lamp: { emoji: '💡', color: '#F0F9EB' },
  elec_fan: { emoji: '🌀', color: '#F0F9EB' },
  elec_shaver: { emoji: '🪒', color: '#F0F9EB' },
  elec_toothbrush: { emoji: '🪥', color: '#F0F9EB' },
  // 大电子类
  elec_phone: { emoji: '📱', color: '#F0F9EB' },
  elec_tablet: { emoji: '📱', color: '#F0F9EB' },
  elec_laptop: { emoji: '💻', color: '#F0F9EB' },
  elec_monitor: { emoji: '🖥️', color: '#F0F9EB' },
  // 日用品类
  daily: { emoji: '🧴', color: '#FFF7E6' },
  daily_hualushui: { emoji: '🧴', color: '#FFF7E6' },
  daily_washing: { emoji: '🧴', color: '#FFF7E6' },
  daily_hanger: { emoji: '👚', color: '#FFF7E6' },
  daily_kettle: { emoji: '🫖', color: '#FFF7E6' },
  daily_mirror: { emoji: '🪞', color: '#FFF7E6' },
  daily_storage: { emoji: '📦', color: '#FFF7E6' },
  // 其他
  clothes: { emoji: '👕', color: '#FFF7E6' },
  other: { emoji: '📦', color: '#F5F5F5' }
}

/**
 * 父类→子类映射（市集页按父类筛选，查询时把父类下所有子分类都包含）
 */
const CATEGORY_CHILDREN = {
  bedding: ['bedding', 'bedding_quilt', 'bedding_pad', 'bedding_sheet', 'bedding_pillow'],
  book: ['book', 'book_textbook', 'book_novel', 'book_exam'],
  bike: ['bike', 'bike_bicycle', 'bike_ebike', 'bike_skateboard'],
  daily: ['daily', 'daily_hualushui', 'daily_washing', 'daily_hanger', 'daily_kettle', 'daily_mirror', 'daily_storage'],
  electronic: ['electronic', 'elec_mouse', 'elec_keyboard', 'elec_earphone', 'elec_upan', 'elec_powerbank',
    'elec_charger', 'elec_lamp', 'elec_fan', 'elec_shaver', 'elec_toothbrush',
    'elec_phone', 'elec_tablet', 'elec_laptop', 'elec_monitor']
}

Page({
  data: {
    // 搜索关键词
    keyword: '',
    // 当前选中分类（父类）
    currentCategory: '',
    // 当前排序方式
    currentSort: 'latest',
    // 分类列表（市集页用父类分组显示，更简洁）
    categories: [
      { key: 'bedding', text: '被褥床品', emoji: '🛏️' },
      { key: 'book', text: '教材书籍', emoji: '📚' },
      { key: 'bike', text: '代步工具', emoji: '🚲' },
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
    getApp().updateUnreadCount()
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
        sort: this.data.currentSort,
        page: this.data.page,
        pageSize: this.data.pageSize
      }, { showLoading: false })

      // 数据库字段→前端展示字段映射
      // 注意：微信小程序<image>组件原生支持cloud://开头的fileID，不需要手动转换URL！
      let list = (result.list || []).map((item, idx) => {
        const style = CATEGORY_STYLE[item.category] || CATEGORY_STYLE.other
        const hasImage = item.images && item.images.length > 0 && item.images[0]
        return {
          ...item,
          priceNum: Number(item.price) || 0,
          price: item.price != null ? Number(item.price).toFixed(2) : '0.00',
          categoryText: item.categoryText || categoryText(item.category),
          conditionText: conditionText(item.condition),
          emoji: style.emoji,
          placeholderColor: style.color,
          // 不预设imageError，只在图片真正加载失败时才显示emoji
          imageError: !hasImage,
          // 直接使用数据库返回的第一张图
          coverImage: hasImage ? item.images[0] : ''
        }
      })

      // 前端兜底排序
      if (this.data.currentSort === 'price_asc') {
        list.sort((a, b) => a.priceNum - b.priceNum)
      } else if (this.data.currentSort === 'price_desc') {
        list.sort((a, b) => b.priceNum - a.priceNum)
      }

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
  },

  /**
   * 图片加载失败，显示emoji占位
   */
  onImageError(e) {
    const idx = e.currentTarget.dataset.index
    const key = `productList[${idx}].imageError`
    this.setData({ [key]: true })
  }
})
