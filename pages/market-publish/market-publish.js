/**
 * 发布闲置页逻辑
 * 3步发布：上传图→填信息→AI估价
 */
const { callFn, uploadImages } = require('../../utils/cloud.js')
const { categoryText, conditionText } = require('../../utils/format.js')

Page({
  data: {
    currentStep: 1,
    // 第1步：图片
    images: [],
    // 第2步：信息
    title: '',
    category: '',
    condition: '',
    description: '',
    locationIndex: 0,
    locationOptions: ['学生宿舍A区', '学生宿舍B区', '教学楼一楼大厅', '食堂门口'],
    categories: [
      { key: 'bedding', text: '被褥床品', emoji: '🛏️' },
      { key: 'book', text: '教材书籍', emoji: '📚' },
      { key: 'bike', text: '自行车', emoji: '🚲' },
      { key: 'daily', text: '宿舍日用', emoji: '🧴' },
      { key: 'electronic', text: '电子设备', emoji: '💻' },
      { key: 'other', text: '其他', emoji: '📦' }
    ],
    conditions: [
      { key: 'new', text: '全新' },
      { key: 'nine', text: '九成新' },
      { key: 'old', text: '有使用痕迹' }
    ],
    // 第3步：AI估价
    estimating: false,
    suggestPrice: '',
    lowPrice: '',
    highPrice: '',
    analysisText: '',
    finalPrice: ''
  },

  onLoad() {
    // 校验登录
    const app = getApp()
    if (!app.checkLogin()) {
      wx.showToast({ title: '请先登录', icon: 'none' })
      setTimeout(() => {
        wx.redirectTo({ url: '/pages/login/login?redirect=' + encodeURIComponent('/pages/market-publish/market-publish') })
      }, 1000)
    }
  },

  // ========== 第1步：图片 ==========
  onChooseImage() {
    const remain = 9 - this.data.images.length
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

  // ========== 第2步：信息 ==========
  onTitleInput(e) { this.setData({ title: e.detail.value }) },
  onDescInput(e) { this.setData({ description: e.detail.value }) },

  onCategoryTap(e) {
    this.setData({ category: e.currentTarget.dataset.cat })
  },

  onConditionTap(e) {
    this.setData({ condition: e.currentTarget.dataset.cond })
  },

  onLocationChange(e) {
    this.setData({ locationIndex: e.detail.value })
  },

  // ========== 步骤切换 ==========
  nextStep() {
    const { currentStep, images, title, category, condition, description } = this.data
    if (currentStep === 1 && images.length === 0) {
      wx.showToast({ title: '请至少上传一张图片', icon: 'none' })
      return
    }
    if (currentStep === 2) {
      if (!title) return wx.showToast({ title: '请填写标题', icon: 'none' })
      if (!category) return wx.showToast({ title: '请选择分类', icon: 'none' })
      if (!condition) return wx.showToast({ title: '请选择新旧程度', icon: 'none' })
      if (!description) return wx.showToast({ title: '请填写描述', icon: 'none' })
      this.startEstimate()
    }
    this.setData({ currentStep: currentStep + 1 })
  },

  prevStep() {
    if (this.data.currentStep > 1) {
      this.setData({ currentStep: this.data.currentStep - 1 })
    }
  },

  /**
   * 启动AI估价
   * 对接云函数 agentFn.valuate
   * 能力：RAG检索价格台账 + 历史成交价统计 + 大模型综合定价
   * 若有上传图片，先上传第一张到云存储供视觉模型识别新旧程度
   */
  async startEstimate() {
    this.setData({ estimating: true })
    const { category, condition, title, description, images } = this.data

    try {
      // 若有图片，先上传第一张到云存储供视觉模型识别
      let imageFileId = ''
      if (images.length > 0) {
        try {
          const fileIDs = await uploadImages([images[0]], 'estimate/')
          imageFileId = fileIDs[0]
        } catch (e) {
          console.warn('估价图片上传失败，将仅基于文字估价：', e)
        }
      }

      // 调用AI估价云函数
      const result = await callFn('agentFn', 'valuate', {
        title,
        category,
        condition,
        description,
        imageFileId
      }, { showLoading: false })

      this.setData({
        estimating: false,
        suggestPrice: String(result.suggestPrice),
        lowPrice: String(result.lowPrice),
        highPrice: String(result.highPrice),
        finalPrice: String(result.suggestPrice),
        analysisText: result.analysisText || `基于${result.historyCount || 0}条历史成交数据，建议售价¥${result.suggestPrice}。`
      })
    } catch (err) {
      console.error('AI估价失败：', err)
      // 兜底：基于规则化价格表估算
      const priceMap = {
        bedding: { new: 80, nine: 50, old: 25 },
        book: { new: 25, nine: 12, old: 5 },
        bike: { new: 200, nine: 120, old: 60 },
        daily: { new: 35, nine: 18, old: 8 },
        electronic: { new: 300, nine: 180, old: 90 },
        other: { new: 50, nine: 25, old: 10 }
      }
      const base = (priceMap[category] || priceMap.other)[condition] || 30
      this.setData({
        estimating: false,
        suggestPrice: String(base),
        lowPrice: String(Math.round(base * 0.8)),
        highPrice: String(Math.round(base * 1.2)),
        finalPrice: String(base),
        analysisText: 'AI估价暂不可用，已按分类均价给出参考价，您可自行调整。'
      })
    }
  },

  onFinalPriceInput(e) {
    this.setData({ finalPrice: e.detail.value })
  },

  onQuickPrice(e) {
    this.setData({ finalPrice: e.currentTarget.dataset.price })
  },

  /**
   * 确认发布
   * 对接云函数 tradeFn.publishProduct
   * 流程：1.上传图片到云存储 → 2.写入数据库（含AI估价建议价）
   */
  async onPublish() {
    const { images, title, category, condition, description, locationOptions, locationIndex, finalPrice, suggestPrice, lowPrice, highPrice, analysisText } = this.data
    if (!finalPrice) {
      wx.showToast({ title: '请设置售价', icon: 'none' })
      return
    }

    try {
      // 1. 上传图片到云存储（路径规则：products/{时间戳}_{序号}.{ext}）
      wx.showLoading({ title: '上传图片中...', mask: true })
      const fileIDs = await uploadImages(images, 'products/')
      // 2. 调用云函数发布商品
      await callFn('tradeFn', 'publishProduct', {
        title,
        category,
        categoryText: this.data.categories.find(c => c.key === category)?.text || '',
        description,
        images: fileIDs,
        price: finalPrice,
        suggestPrice: suggestPrice || null,
        condition,
        location: locationOptions[locationIndex]
      }, { showLoading: true, loadingText: '发布中...' })

      wx.showToast({ title: '发布成功', icon: 'success' })
      setTimeout(() => {
        wx.navigateBack({
          fail: () => wx.switchTab({ url: '/pages/market/market' })
        })
      }, 1500)
    } catch (err) {
      console.error('发布失败：', err)
      wx.hideLoading()
    }
  }
})
