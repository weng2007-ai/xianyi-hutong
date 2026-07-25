/**
 * 捐赠表单页逻辑
 * 3步捐赠：选物资→填信息→预约收纳点
 * 对接云函数 donateFn.listPoints / submitDonation
 */
const { callFn, uploadImages } = require('../../utils/cloud.js')

Page({
  data: {
    currentStep: 1,
    // 第1步：物资类型
    itemType: '',
    itemTypes: [
      { key: 'bedding', text: '被褥床品', desc: '被子/床垫/枕头', emoji: '🛏️', bgColor: '#FFF7E6' },
      { key: 'book', text: '教材书籍', desc: '课本/参考书/笔记', emoji: '📚', bgColor: '#F0F9EB' },
      { key: 'clothes', text: '衣物', desc: '外套/上衣/裤子', emoji: '👕', bgColor: '#FFF7E6' },
      { key: 'other', text: '其他物资', desc: '生活用品/文具', emoji: '📦', bgColor: '#F0F9EB' }
    ],
    // 第2步：物资信息
    itemDesc: '',
    quantity: 1,
    weight: '',
    images: [],
    remark: '',
    // 第3步：预约收纳点（从云函数加载）
    points: [],
    selectedPoint: -1,
    today: '',
    appointDate: ''
  },

  onLoad(options) {
    // 校验登录
    const app = getApp()
    if (!app.checkLogin()) {
      wx.showToast({ title: '请先登录', icon: 'none' })
      setTimeout(() => {
        wx.redirectTo({ url: '/pages/login/login?redirect=' + encodeURIComponent('/pages/donate/donate') })
      }, 1000)
      return
    }
    // 预设物资类型
    if (options.type) {
      this.setData({ itemType: options.type })
    }
    // 设置今日日期
    const d = new Date()
    const pad = n => (n < 10 ? '0' + n : '' + n)
    this.setData({
      today: `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
    })
    this.loadPoints()
  },

  /**
   * 加载收纳点列表
   * 对接云函数 donateFn.listPoints
   * 在第3步选择收纳点时使用
   */
  async loadPoints() {
    try {
      const result = await callFn('donateFn', 'listPoints', {}, { showLoading: false })
      this.setData({
        points: (result.list || []).map(p => ({
          ...p,
          loadPercent: p.capacity > 0 ? Math.min(100, Math.round(p.currentLoad / p.capacity * 100)) : 0
        }))
      })
    } catch (err) {
      console.error('加载收纳点失败：', err)
    }
  },

  // ========== 第1步 ==========
  onTypeTap(e) {
    this.setData({ itemType: e.currentTarget.dataset.type })
  },

  // ========== 第2步 ==========
  onDescInput(e) { this.setData({ itemDesc: e.detail.value }) },
  onRemarkInput(e) { this.setData({ remark: e.detail.value }) },
  onWeightInput(e) { this.setData({ weight: e.detail.value }) },

  onQuantityInput(e) {
    const val = parseInt(e.detail.value) || 1
    this.setData({ quantity: Math.max(1, val) })
  },

  onQuantityPlus() {
    this.setData({ quantity: this.data.quantity + 1 })
  },

  onQuantityMinus() {
    if (this.data.quantity > 1) {
      this.setData({ quantity: this.data.quantity - 1 })
    }
  },

  onChooseImage() {
    const remain = 3 - this.data.images.length
    if (remain <= 0) return
    wx.chooseMedia({
      count: remain,
      mediaType: ['image'],
      sourceType: ['album', 'camera'],
      success: (res) => {
        const newPaths = res.tempFiles.map(f => f.tempFilePath)
        this.setData({ images: [...this.data.images, ...newPaths] })
      }
    })
  },

  onDeleteImage(e) {
    const idx = e.currentTarget.dataset.index
    const images = [...this.data.images]
    images.splice(idx, 1)
    this.setData({ images })
  },

  // ========== 第3步 ==========
  onPointTap(e) {
    const idx = e.currentTarget.dataset.index
    const point = this.data.points[idx]
    if (point.status !== 'active') {
      wx.showToast({ title: '该收纳点暂不可用', icon: 'none' })
      return
    }
    if (point.currentLoad >= point.capacity) {
      wx.showToast({ title: '该收纳点已满', icon: 'none' })
      return
    }
    this.setData({ selectedPoint: idx })
  },

  onDateChange(e) {
    this.setData({ appointDate: e.detail.value })
  },

  // ========== 步骤切换 ==========
  nextStep() {
    const { currentStep, itemType, itemDesc, quantity, weight } = this.data
    if (currentStep === 1 && !itemType) {
      wx.showToast({ title: '请选择物资类型', icon: 'none' })
      return
    }
    if (currentStep === 2) {
      if (!itemDesc) return wx.showToast({ title: '请填写物资描述', icon: 'none' })
      if (!quantity) return wx.showToast({ title: '请填写数量', icon: 'none' })
      if (!weight) return wx.showToast({ title: '请填写估算重量', icon: 'none' })
    }
    this.setData({ currentStep: currentStep + 1 })
  },

  prevStep() {
    if (this.data.currentStep > 1) {
      this.setData({ currentStep: this.data.currentStep - 1 })
    }
  },

  /**
   * 提交捐赠
   * 对接云函数 donateFn.submitDonation
   * 流程：1.上传物资图片 → 2.写入donations表 → 3.给用户发消息通知
   */
  async onSubmit() {
    const { itemType, itemDesc, quantity, weight, images, remark, points, selectedPoint, appointDate } = this.data
    if (selectedPoint === -1) {
      wx.showToast({ title: '请选择收纳点', icon: 'none' })
      return
    }
    if (!appointDate) {
      wx.showToast({ title: '请选择预约日期', icon: 'none' })
      return
    }

    try {
      // 1. 上传物资图片到云存储
      let fileIDs = []
      if (images.length > 0) {
        wx.showLoading({ title: '上传图片中...', mask: true })
        fileIDs = await uploadImages(images, 'donations/')
      }
      // 2. 调用云函数提交捐赠申请
      await callFn('donateFn', 'submitDonation', {
        itemType,
        itemDesc,
        quantity,
        weight: parseFloat(weight),
        images: fileIDs,
        remark,
        pointId: points[selectedPoint]._id,
        appointDate
      }, { showLoading: true, loadingText: '提交中...' })

      wx.showToast({ title: '捐赠提交成功', icon: 'success' })
      // 弹出捐赠成功提示
      setTimeout(() => {
        wx.showModal({
          title: '💝 捐赠成功',
          content: '感谢您的公益之心！物资收纳后将为您颁发电子证书，可在「我的-我的捐赠」中查看进度。',
          showCancel: false,
          confirmText: '我知道了',
          success: () => {
            wx.navigateBack({
              fail: () => wx.switchTab({ url: '/pages/donate/donate' })
            })
          }
        })
      }, 1500)
    } catch (err) {
      console.error('提交捐赠失败：', err)
      wx.hideLoading()
    }
  }
})
