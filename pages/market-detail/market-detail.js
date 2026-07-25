/**
 * 商品详情页逻辑
 * 商品展示、AI估价展示、下单流程、手续费计算
 */
const { callFn } = require('../../utils/cloud.js')
const { categoryText, conditionText, formatTime, formatMoney } = require('../../utils/format.js')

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
    productId: '',
    product: null,
    loading: true,
    // 卖家信用分
    sellerCredit: 100,
    // 手续费
    fee: '0.10',
    totalAmount: '0.00',
    // 收藏状态
    isFavorite: false,
    // 下单弹窗
    showOrderModal: false,
    locationOptions: ['学生宿舍A区', '学生宿舍B区', '教学楼一楼大厅', '食堂门口'],
    locationIndex: 0,
    today: '',
    meetDate: '',
    remark: '',
    // 当前用户是否已有该商品的未完成订单
    myOrder: null
  },

  onLoad(options) {
    const id = options.id || ''
    this.setData({
      productId: id,
      today: this.getToday()
    })
    if (id) {
      this.loadProduct(id)
    } else {
      this.setData({ loading: false })
      wx.showToast({ title: '商品ID缺失', icon: 'none' })
    }
  },

  /**
   * 获取今日日期（YYYY-MM-DD）
   */
  getToday() {
    const d = new Date()
    const pad = n => (n < 10 ? '0' + n : '' + n)
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
  },

  /**
   * 加载商品详情
   * 对接云函数 tradeFn.getProductDetail
   * 云函数会返回 product + seller + myOrder（当前用户的未完成订单）
   */
  async loadProduct(id) {
    this.setData({ loading: true })
    try {
      const result = await callFn('tradeFn', 'getProductDetail', { productId: id }, { showLoading: false })
      const { product, seller, myOrder } = result
      const style = CATEGORY_STYLE[product.category] || CATEGORY_STYLE.other

      // 数据库字段→前端展示字段映射
      const formatted = {
        ...product,
        price: product.price != null ? product.price.toFixed(2) : '0.00',
        suggestPrice: product.suggestPrice != null ? product.suggestPrice.toFixed(2) : '',
        categoryText: product.categoryText || categoryText(product.category),
        conditionText: conditionText(product.condition),
        sellerName: seller ? seller.name : (product.sellerName || '卖家'),
        sellerCredit: seller ? seller.creditScore : 100,
        createTimeText: formatTime(product.createTime),
        emoji: style.emoji,
        placeholderColor: style.color,
        coverImage: (product.images && product.images.length > 0) ? product.images[0] : '',
        images: product.images || []
      }

      this.setData({
        product: formatted,
        sellerCredit: formatted.sellerCredit,
        myOrder: myOrder || null,
        loading: false
      })
      this.calcFee(formatted.price)
    } catch (err) {
      console.error('加载商品详情失败：', err)
      this.setData({ loading: false })
    }
  },

  /**
   * 计算手续费
   * 规则：max(0.1, 金额×1%)
   */
  calcFee(price) {
    const amount = parseFloat(price) || 0
    const fee = Math.max(0.1, amount * 0.01)
    const total = amount + fee
    this.setData({
      fee: formatMoney(fee),
      totalAmount: formatMoney(total)
    })
  },

  // ========== 操作方法 ==========
  onContactSeller() {
    wx.showToast({ title: '请通过线下自提交易', icon: 'none' })
  },

  onFavorite() {
    this.setData({ isFavorite: !this.data.isFavorite })
    wx.showToast({
      title: this.data.isFavorite ? '已收藏' : '已取消收藏',
      icon: 'none'
    })
  },

  goChat() {
    wx.navigateTo({ url: '/pages/chat/chat' })
  },

  /**
   * 点击购买 - 弹出下单弹窗
   */
  onBuy() {
    const app = getApp()
    if (!app.checkLogin()) {
      wx.showToast({ title: '请先登录后下单', icon: 'none' })
      setTimeout(() => app.navigateToLogin('/pages/market/market'), 1000)
      return
    }
    // 不能买自己的商品
    if (this.data.product.sellerId === app.globalData.userInfo.studentId) {
      wx.showToast({ title: '不能购买自己发布的商品', icon: 'none' })
      return
    }
    // 已有未完成订单，跳转到订单页
    if (this.data.myOrder) {
      wx.showToast({ title: '您已有该商品的未完成订单', icon: 'none' })
      setTimeout(() => {
        wx.navigateTo({ url: '/pages/profile-orders/profile-orders' })
      }, 1000)
      return
    }
    this.setData({
      showOrderModal: true,
      meetDate: this.data.today
    })
  },

  onCloseModal() {
    this.setData({ showOrderModal: false })
  },

  onModalTap() {
    // 阻止冒泡
  },

  onLocationChange(e) {
    this.setData({ locationIndex: e.detail.value })
  },

  onDateChange(e) {
    this.setData({ meetDate: e.detail.value })
  },

  onRemarkInput(e) {
    this.setData({ remark: e.detail.value })
  },

  /**
   * 确认下单
   * 对接云函数 tradeFn.createOrder
   * 云函数会校验：商品在售、非自有商品、无重复未完成订单，并给卖家发消息
   */
  async onConfirmOrder() {
    const { product, locationOptions, locationIndex, meetDate, remark } = this.data

    try {
      await callFn('tradeFn', 'createOrder', {
        productId: product._id,
        meetLocation: locationOptions[locationIndex],
        meetTime: meetDate,
        remark
      }, { showLoading: true, loadingText: '提交中...' })

      this.setData({ showOrderModal: false })
      wx.showToast({ title: '下单成功', icon: 'success' })
      setTimeout(() => {
        wx.redirectTo({ url: '/pages/profile-orders/profile-orders' })
      }, 1500)
    } catch (err) {
      // callFn 已统一弹出错误提示
      console.error('下单失败：', err)
    }
  },

  goBack() {
    wx.switchTab({ url: '/pages/market/market' })
  },

  onShareAppMessage() {
    return {
      title: this.data.product ? this.data.product.title : '闲益互通',
      path: `/pages/market-detail/market-detail?id=${this.data.productId}`
    }
  }
})
