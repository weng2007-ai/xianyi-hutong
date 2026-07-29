// pages/profile-review/profile-review.js
const { callFn } = require('../../utils/cloud.js')

Page({
  data: {
    orderId: '',
    order: {},
    rating: 5,
    ratingText: '非常满意',
    content: '',
    isAnonymous: false,
    submitting: false
  },

  onLoad(options) {
    if (options.orderId) {
      this.setData({ orderId: options.orderId })
      this.loadOrderDetail(options.orderId)
    }
  },

  async loadOrderDetail(orderId) {
    try {
      const res = await callFn('tradeFn', 'getOrderDetail', { orderId })
      this.setData({ order: res.order || {} })
    } catch (err) {
      console.error('加载订单详情失败：', err)
      wx.showToast({ title: '加载失败', icon: 'none' })
    }
  },

  onStarTap(e) {
    const rating = e.currentTarget.dataset.rating
    const ratingTexts = ['', '非常差', '不满意', '一般', '满意', '非常满意']
    this.setData({
      rating,
      ratingText: ratingTexts[rating]
    })
  },

  onContentInput(e) {
    this.setData({ content: e.detail.value })
  },

  toggleAnonymous() {
    this.setData({ isAnonymous: !this.data.isAnonymous })
  },

  async onSubmit() {
    if (!this.data.content.trim()) {
      wx.showToast({ title: '请填写评价内容', icon: 'none' })
      return
    }
    if (this.data.submitting) return

    this.setData({ submitting: true })
    try {
      await callFn('tradeFn', 'reviewOrder', {
        orderId: this.data.orderId,
        rating: this.data.rating,
        content: this.data.content,
        isAnonymous: this.data.isAnonymous
      }, { showLoading: true, loadingText: '提交中...' })
      
      wx.showToast({ title: '评价成功', icon: 'success' })
      setTimeout(() => {
        wx.navigateBack()
      }, 1500)
    } catch (err) {
      console.error('提交评价失败：', err)
      wx.showToast({ title: err.message || '提交失败', icon: 'none' })
      this.setData({ submitting: false })
    }
  }
})
