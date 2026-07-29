/**
 * 商品详情页逻辑
 * 商品展示、AI估价展示、下单流程、手续费计算
 */
const { callFn } = require('../../utils/cloud.js')
const { categoryText, conditionText, formatTime, formatMoney } = require('../../utils/format.js')

/**
 * 分类→emoji/占位色映射（全细分类）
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
    locationOptions: ['学生宿舍A区', '学生宿舍B区', '学生宿舍C区', '学生宿舍D区', '学生宿舍E区', '教学楼一楼大厅', '食堂门口', '校门口'],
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
      const images = product.images || []
      const hasImages = images.length > 0

      // 数据库字段→前端展示字段映射
      // 微信小程序<image>原生支持cloud:// fileID，无需手动转换
      const formatted = {
        ...product,
        price: product.price != null ? Number(product.price).toFixed(2) : '0.00',
        suggestPrice: product.suggestPrice != null ? Number(product.suggestPrice).toFixed(2) : '',
        categoryText: product.categoryText || categoryText(product.category),
        conditionText: conditionText(product.condition),
        sellerName: seller ? seller.name : (product.sellerName || '卖家'),
        sellerOpenid: seller ? seller._openid : product._openid,
        sellerCredit: seller ? seller.creditScore : 100,
        createTimeText: formatTime(product.createTime),
        emoji: style.emoji,
        placeholderColor: style.color,
        imageError: !hasImages,
        coverImage: hasImages ? images[0] : '',
        images: images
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
   * 详情页图片加载失败，回退显示emoji
   */
  onDetailImageError() {
    this.setData({ 'product.imageError': true })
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
    const app = getApp()
    if (!app.checkLogin()) {
      wx.showToast({ title: '请先登录', icon: 'none' })
      setTimeout(() => app.navigateToLogin('/pages/market/market'), 1000)
      return
    }
    const { product } = this.data
    if (!product) {
      wx.showToast({ title: '商品信息不存在', icon: 'none' })
      return
    }
    const sellerOpenid = product.sellerOpenid || product._openid
    if (!sellerOpenid) {
      wx.showToast({ title: '卖家信息不存在', icon: 'none' })
      return
    }
    // 不能联系自己
    if (sellerOpenid === app.globalData.openid) {
      wx.showToast({ title: '这是您自己发布的商品', icon: 'none' })
      return
    }
    wx.navigateTo({
      url: `/pages/profile-messages/chat?peerOpenid=${sellerOpenid}&productId=${product._id}&peerName=${encodeURIComponent(product.sellerName || '卖家')}`
    })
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
