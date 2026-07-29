/**
 * 溯源大屏逻辑
 * 资金流向 + 物资流向（地图+时间轴）
 * 对接云函数 traceFn.getDashboardData（一次性返回所有卡片数据，减少请求次数）
 */
const { callFn } = require('../../utils/cloud.js')
const { formatTime, formatMoney } = require('../../utils/format.js')

/**
 * 物资批次5节点定义
 */
const ALL_NODES = [
  { nodeType: 'collected', nodeText: '已收纳' },
  { nodeType: 'sorted', nodeText: '分拣' },
  { nodeType: 'shipped', nodeText: '运输' },
  { nodeType: 'arrived', nodeText: '抵达' },
  { nodeType: 'distributed', nodeText: '发放' }
]

/**
 * 批次状态→样式映射
 */
const STATUS_STYLE = {
  collected: { text: '已收纳', tagClass: 'tag-default' },
  sorted: { text: '分拣中', tagClass: 'tag-default' },
  shipped: { text: '运输中', tagClass: 'tag-accent' },
  arrived: { text: '已抵达', tagClass: 'tag-primary' },
  distributed: { text: '已发放', tagClass: 'tag-primary' }
}

/**
 * 状态→当前节点索引
 */
const STATUS_TO_NODE_INDEX = {
  collected: 0,
  sorted: 1,
  shipped: 2,
  arrived: 3,
  distributed: 4
}

Page({
  data: {
    // 当前Tab
    currentTab: 'fund',
    // 资金总览
    fundSummary: {
      income: '0.00',
      expense: '0.00',
      balance: '0.00'
    },
    // 资金流水列表
    fundFlows: [],
    // 地图中心点（中国地理中心）
    mapCenter: { longitude: 105.0, latitude: 35.0 },
    mapScale: 4,
    // 地图标记点（帮扶地区）
    markers: [],
    // 物资批次列表
    batches: [],
    // 加载状态
    loading: false
  },

  onLoad() {
    this.loadDashboardData()
  },

  onShow() {
    this.loadDashboardData()
    getApp().updateUnreadCount()
  },

  /**
   * 加载溯源大屏综合数据
   * 对接云函数 traceFn.getDashboardData
   * 一次性返回：fundSummary、recentFundFlows、materialSummary、recentBatches、helpAreas
   */
  async loadDashboardData() {
    if (this.data.loading) return
    this.setData({ loading: true })

    try {
      const result = await callFn('traceFn', 'getDashboardData', {}, { showLoading: false })

      // 1. 资金流总览
      const fund = result.fundSummary || {}
      // 2. 资金流水（格式化时间和金额）
      const fundFlows = (result.recentFundFlows || []).map(f => ({
        ...f,
        type: f.type, // income/expense
        amount: formatMoney(f.amount),
        timeText: formatTime(f.createTime),
        description: f.description || ''
      }))

      // 3. 物资批次（补充节点信息）
      const batches = (result.recentBatches || []).map(b => {
        const style = STATUS_STYLE[b.status] || STATUS_STYLE.collected
        const currentIdx = STATUS_TO_NODE_INDEX[b.status] !== undefined ? STATUS_TO_NODE_INDEX[b.status] : 0
        return {
          ...b,
          totalWeight: formatMoney(b.totalWeight),
          statusText: style.text,
          statusTagClass: style.tagClass,
          nodes: ALL_NODES,
          currentNodeIndex: currentIdx
        }
      })

      // 4. 地图标记点（帮扶地区）
      const markers = (result.helpAreas || []).map((a, idx) => ({
        id: idx + 1,
        longitude: a.longitude || 0,
        latitude: a.latitude || 0,
        title: a.name || `${a.province}`,
        iconPath: '',
        width: 24,
        height: 24,
        callout: {
          content: `${a.province}·${a.name || ''}\n累计接收：${a.actualReceived || 0}kg`,
          color: '#333',
          fontSize: 12,
          borderRadius: 8,
          padding: 6,
          display: 'ALWAYS'
        }
      })).filter(m => m.longitude && m.latitude)

      this.setData({
        fundSummary: {
          income: fund.totalIncome || '0.00',
          expense: fund.totalExpense || '0.00',
          balance: fund.balance || '0.00'
        },
        fundFlows,
        batches,
        markers,
        loading: false
      })
    } catch (err) {
      console.error('加载溯源大屏数据失败：', err)
      this.setData({ loading: false })
    }
  },

  onTabChange(e) {
    this.setData({ currentTab: e.currentTarget.dataset.tab })
  },

  /**
   * 点击批次查看详情
   * 对接云函数 traceFn.getFlowDetail
   */
  async onBatchTap(e) {
    const id = e.currentTarget.dataset.id
    if (!id) return
    try {
      const result = await callFn('traceFn', 'getFlowDetail', { flowId: id }, { showLoading: false })
      const { flow, logistics } = result
      const detail = [
        `批次号：${flow.batchNo}`,
        `目的地：${flow.destProvince}·${flow.destSchool || ''}`,
        `物资重量：${flow.totalWeight}kg`,
        `当前状态：${(STATUS_STYLE[flow.status] || {}).text || flow.status}`
      ]
      if (logistics) {
        detail.push(`物流单号：${logistics.trackingNo || '无'}`)
        detail.push(`物流公司：${logistics.company || ''}`)
      }
      wx.showModal({
        title: '批次详情',
        content: detail.join('\n'),
        showCancel: false,
        confirmText: '关闭'
      })
    } catch (err) {
      console.error('查看批次详情失败：', err)
    }
  },

  /**
   * 下拉刷新
   */
  async onPullDownRefresh() {
    await this.loadDashboardData()
    wx.stopPullDownRefresh()
  }
})
