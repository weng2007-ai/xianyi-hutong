/**
 * 收支明细页
 * 展示用户钱包余额、收支流水，支持类型筛选
 * 体现"公益可持续"：交易手续费专款专用于公益物流
 * 对接云函数 walletFn.getWalletInfo / listFlowRecords / withdraw
 */
const { callFn } = require('../../utils/cloud.js')
const { formatMoney, formatTime } = require('../../utils/format.js')

Page({
  data: {
    // 钱包概览
    walletInfo: {
      balance: 0,        // 可提现余额（卖出收入-购买支出-手续费）
      totalIncome: 0,    // 累计收入
      totalExpense: 0,   // 累计支出
      feeDonated: 0      // 累计贡献公益手续费
    },
    // 当前筛选类型：all-全部 / income-收入 / expense-支出 / fee-手续费 / donate-捐赠
    currentType: 'all',
    typeTabs: [
      { key: 'all', text: '全部' },
      { key: 'income', text: '收入' },
      { key: 'expense', text: '支出' },
      { key: 'fee', text: '公益手续费' },
      { key: 'donate', text: '物资捐赠' }
    ],
    // 流水列表
    flowList: [],
    // 分页
    page: 1,
    pageSize: 20,
    hasMore: false,
    loading: false
  },

  onLoad() {
    this.loadWallet()
    this.loadFlowList(true)
  },

  /**
   * 下拉刷新
   */
  async onPullDownRefresh() {
    await Promise.all([this.loadWallet(), this.loadFlowList(true)])
    wx.stopPullDownRefresh()
  },

  /**
   * 上拉加载更多
   */
  onReachBottom() {
    if (this.data.hasMore && !this.data.loading) {
      this.loadFlowList(false)
    }
  },

  /**
   * 加载钱包概览
   * 对接云函数 walletFn.getWalletInfo
   * 返回：walletInfo.balance / totalIncome / totalExpense / feeDonated
   */
  async loadWallet() {
    try {
      const result = await callFn('walletFn', 'getWalletInfo', {}, { showLoading: false })
      const w = result.walletInfo || {}
      this.setData({
        walletInfo: {
          balance: w.balance || 0,
          totalIncome: w.totalIncome || 0,
          totalExpense: w.totalExpense || 0,
          feeDonated: w.feeDonated || 0
        }
      })
    } catch (err) {
      console.error('加载钱包失败：', err)
    }
  },

  /**
   * 加载收支流水
   * 对接云函数 walletFn.listFlowRecords
   * 云函数已返回完整字段：type/typeText/typeClass/amount/direction/title/desc/time/icon
   * @param {boolean} reset 是否重置列表
   */
  async loadFlowList(reset) {
    if (this.data.loading) return
    this.setData({ loading: true })

    const page = reset ? 1 : this.data.page
    try {
      const result = await callFn('walletFn', 'listFlowRecords', {
        type: this.data.currentType,
        page,
        pageSize: this.data.pageSize
      }, { showLoading: false })

      // 云函数返回的 amount 是数字，前端格式化为字符串
      const list = (result.list || []).map(item => ({
        ...item,
        amount: item.amount != null ? formatMoney(item.amount) : '0.00'
      }))

      this.setData({
        flowList: reset ? list : [...this.data.flowList, ...list],
        page: page + 1,
        hasMore: result.hasMore || false,
        loading: false
      })
    } catch (err) {
      console.error('加载流水失败：', err)
      this.setData({ loading: false })
    }
  },

  /**
   * 切换类型筛选
   */
  onTypeTap(e) {
    const key = e.currentTarget.dataset.key
    if (key === this.data.currentType) return
    this.setData({ currentType: key })
    this.loadFlowList(true)
  },

  /**
   * 提现
   * 对接云函数 walletFn.withdraw
   * 业务说明：申请将余额转入微信零钱，1-3个工作日到账
   */
  async onWithdraw() {
    if (this.data.walletInfo.balance < 1) {
      wx.showToast({ title: '余额不足，无法提现', icon: 'none' })
      return
    }
    wx.showModal({
      title: '提现',
      content: `可提现余额：¥${this.data.walletInfo.balance.toFixed(2)}\n提现将转入您的微信零钱，1-3个工作日到账。`,
      confirmText: '确认提现',
      success: async (res) => {
        if (res.confirm) {
          try {
            await callFn('walletFn', 'withdraw', {
              amount: this.data.walletInfo.balance
            }, { showLoading: true, loadingText: '处理中...' })
            wx.showToast({ title: '提现申请已提交', icon: 'success' })
            this.loadWallet()
            this.loadFlowList(true)
          } catch (err) {
            console.error('提现失败：', err)
          }
        }
      }
    })
  },

  /**
   * 查看公益贡献说明
   */
  onViewFeeDetail() {
    wx.showModal({
      title: '🌱 公益手续费说明',
      content: '每笔校园二手交易收取1%手续费（最低0.1元），该费用将全部用于公益物资的物流运输成本，让闲置流转的同时持续助力公益。您累计已贡献¥' + this.data.walletInfo.feeDonated.toFixed(2) + '，感谢您的爱心！',
      showCancel: false,
      confirmText: '知道了'
    })
  }
})
