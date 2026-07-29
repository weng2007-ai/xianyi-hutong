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
    locationOptions: ['学生宿舍A区', '学生宿舍B区', '学生宿舍C区', '学生宿舍D区', '学生宿舍E区', '教学楼一楼大厅', '食堂门口', '校门口'],
    categories: [
      // 床品类（5种）
      { key: 'bedding_quilt', text: '被子', emoji: '🛏️' },
      { key: 'bedding_pad', text: '床垫', emoji: '🛏️' },
      { key: 'bedding_sheet', text: '床单', emoji: '🛏️' },
      { key: 'bedding_pillow', text: '枕头', emoji: '🛏️' },
      // 书籍类（4种）
      { key: 'book_textbook', text: '教材', emoji: '📚' },
      { key: 'book_novel', text: '小说', emoji: '📖' },
      { key: 'book_exam', text: '考研/四六级', emoji: '📝' },
      // 代步类（3种）
      { key: 'bike_bicycle', text: '自行车', emoji: '🚲' },
      { key: 'bike_ebike', text: '电瓶车', emoji: '🛵' },
      { key: 'bike_skateboard', text: '滑板', emoji: '🛹' },
      // 小电子类（10种，独立定价）
      { key: 'elec_mouse', text: '鼠标', emoji: '🖱️' },
      { key: 'elec_keyboard', text: '键盘', emoji: '⌨️' },
      { key: 'elec_earphone', text: '耳机', emoji: '🎧' },
      { key: 'elec_upan', text: 'U盘/硬盘', emoji: '💾' },
      { key: 'elec_powerbank', text: '充电宝', emoji: '🔋' },
      { key: 'elec_charger', text: '充电器/数据线', emoji: '🔌' },
      { key: 'elec_lamp', text: '台灯', emoji: '💡' },
      { key: 'elec_fan', text: '风扇', emoji: '🌀' },
      { key: 'elec_shaver', text: '剃须刀', emoji: '🪒' },
      { key: 'elec_toothbrush', text: '电动牙刷', emoji: '🪥' },
      // 大电子类（4种，独立定价）
      { key: 'elec_phone', text: '手机', emoji: '📱' },
      { key: 'elec_tablet', text: '平板', emoji: '📱' },
      { key: 'elec_laptop', text: '笔记本', emoji: '💻' },
      { key: 'elec_monitor', text: '显示器', emoji: '🖥️' },
      // 日用品类（6种）
      { key: 'daily_hualushui', text: '花露水', emoji: '🧴' },
      { key: 'daily_washing', text: '洗衣液', emoji: '🧴' },
      { key: 'daily_hanger', text: '衣架', emoji: '👚' },
      { key: 'daily_kettle', text: '水壶', emoji: '🫖' },
      { key: 'daily_mirror', text: '镜子', emoji: '🪞' },
      { key: 'daily_storage', text: '收纳', emoji: '📦' },
      // 其他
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
   * 方案：联网搜索新品市场价 + 规则化折旧 + 历史成交价校准
   * 不依赖大模型 API Key，价格真实可靠
   * 上传的图片为卖家实拍原图，云函数不篡改
   */
  async startEstimate() {
    this.setData({ estimating: true })
    const { category, condition, title, description, images } = this.data

    try {
      // 若有图片，先上传第一张到云存储（用于发布时复用，估价本身基于规则折旧）
      let imageFileId = ''
      if (images.length > 0) {
        try {
          const fileIDs = await uploadImages([images[0]], 'estimate/')
          imageFileId = fileIDs[0]
        } catch (e) {
          console.warn('估价图片上传失败，将仅基于文字估价：', e)
        }
      }

      // 调用AI估价云函数（联网搜索+规则折旧）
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
        analysisText: result.analysisText || `基于新品市场价×折旧率计算，建议售价¥${result.suggestPrice}。`
      })
    } catch (err) {
      console.error('AI估价失败：', err)
      // 兜底：基于细分分类价格表估算（云函数完全不可用时才走这里）
      // 键值与云函数 CATEGORY_NEW_PRICE 完全对应
      const subPriceMap = {
        bedding_quilt: 100, bedding_pad: 150, bedding_sheet: 50, bedding_pillow: 40,
        book_textbook: 25, book_novel: 20, book_exam: 40,
        bike_bicycle: 350, bike_ebike: 1500, bike_skateboard: 200,
        elec_mouse: 60, elec_keyboard: 120, elec_earphone: 70, elec_upan: 100,
        elec_powerbank: 80, elec_charger: 40, elec_lamp: 60, elec_fan: 60,
        elec_shaver: 80, elec_toothbrush: 100,
        elec_phone: 1500, elec_tablet: 1800, elec_laptop: 3500, elec_monitor: 800,
        daily_hualushui: 18, daily_washing: 25, daily_hanger: 12,
        daily_kettle: 30, daily_mirror: 20, daily_storage: 30,
        other: 40
      }
      const baseNew = subPriceMap[category] || 40
      // 折旧系数（与云函数一致）
      const depMap = { new: 0.78, nine: 0.48, old: 0.28 }
      const base = Math.round(baseNew * (depMap[condition] || 0.48))
      this.setData({
        estimating: false,
        suggestPrice: String(base),
        lowPrice: String(Math.round(base * 0.85)),
        highPrice: String(Math.round(base * 1.15)),
        finalPrice: String(base),
        analysisText: '网络异常，已按物品类型+成色折旧给出参考价，您可自行调整。'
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
