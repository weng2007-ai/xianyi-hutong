/**
 * 我的订单逻辑
 * 买家/卖家双视角 + 状态筛选
 * 对接云函数 tradeFn.listMyOrders / payOrder / confirmReceived / cancelOrder / reviewOrder
 */
const { callFn } = require('../../utils/cloud.js')
const { orderStatusText, formatTime, formatMoney, categoryText } = require('../../utils/format.js')

/**
 * 分类→emoji映射（订单卡片占位图）
 */
const CATEGORY_EMOJI = {
  bedding: '🛏️', book: '📚', bike: '🚲',
  daily: '🧴', electronic: '💻', clothes: '👕', other: '📦'
}

/**
 * 订单状态→样式类映射
 */
const STATUS_CLASS = {
  pending: 'pending', paid: 'paid', received: 'received', cancelled: 'cancelled'
}

Page({
  data: {
    currentRole: 'buyer',  // buyer/seller
    currentStatus: 'all',  // all/pending/paid/received/cancelled
    statusTabs: [
      { key: 'all', text: '全部' },
      { key: 'pending', text: '待付款' },
      { key: 'paid', text: '待自提' },
      { key: 'received', text: '已完成' },
      { key: 'cancelled', text: '已取消' }
    ],
    orderList: [],
    loading: false
  },

  onShow() {
    this.loadOrders()
  },

  /**
   * 加载订单列表
   * 对接云函数 tradeFn.listMyOrders
   */
  async loadOrders() {
    if (this.data.loading) return
    this.setData({ loading: true })

    try {
      const result = await callFn('tradeFn', 'listMyOrders', {
        role: this.data.currentRole,
        status: this.data.currentStatus,
        page: 1,
        pageSize: 50
      }, { showLoading: false })

      // 数据库字段→前端展示字段映射
      const list = (result.list || []).map(order => {
        const emoji = CATEGORY_EMOJI.other
        return {
          ...order,
          amount: formatMoney(order.amount),
          fee: formatMoney(order.fee),
          statusText: orderStatusText(order.status),
          statusClass: STATUS_CLASS[order.status] || order.status,
          createTimeText: formatTime(order.createTime),
          meetTime: order.meetTime ? formatTime(order.meetTime, 'YYYY-MM-DD') : '',
          emoji,
          placeholderColor: '#F0F9EB',
          isReviewed: !!order.reviewId
        }
      })

      this.setData({ orderList: list, loading: false })
    } catch (err) {
      console.error('加载订单列表失败：', err)
      this.setData({ loading: false })
    }
  },

  onRoleChange(e) {
    this.setData({ currentRole: e.currentTarget.dataset.role })
    this.loadOrders()
  },

  onStatusChange(e) {
    this.setData({ currentStatus: e.currentTarget.dataset.status })
    this.loadOrders()
  },

  /**
   * 跳转商品详情
   */
  goDetail(e) {
    const id = e.currentTarget.dataset.id
    wx.navigateTo({ url: `/pages/market-detail/market-detail?id=${id}` })
  },

  /**
   * 去支付（买家视角）
   * 对接云函数 tradeFn.payOrder
   * 业务说明：校园交易为线下当面付款，此操作仅标记订单已支付并触发手续费入公益池
   */
  async onPay(e) {
    const id = e.currentTarget.dataset.id
    try {
      await callFn('tradeFn', 'payOrder', { orderId: id }, {
        showLoading: true, loadingText: '支付中...'
      })
      wx.showToast({ title: '支付成功', icon: 'success' })
      this.loadOrders()
    } catch (err) {
      console.error('支付失败：', err)
    }
  },

  /**
   * 取消订单（买家视角，仅 pending 状态）
   * 对接云函数 tradeFn.cancelOrder
   */
  async onCancel(e) {
    const id = e.currentTarget.dataset.id
    wx.showModal({
      title: '提示',
      content: '确定要取消该订单吗？',
      success: async (res) => {
        if (res.confirm) {
          try {
            await callFn('tradeFn', 'cancelOrder', { orderId: id }, {
              showLoading: true, loadingText: '取消中...'
            })
            wx.showToast({ title: '已取消', icon: 'success' })
            this.loadOrders()
          } catch (err) {
            console.error('取消订单失败：', err)
          }
        }
      }
    })
  },

  /**
   * 确认收货（买家视角，触发交易完成 + 商品标记售出）
   * 对接云函数 tradeFn.confirmReceived
   * 注：手续费已在支付环节入公益池，此操作仅完成订单生命周期
   */
  async onConfirm(e) {
    const id = e.currentTarget.dataset.id
    wx.showModal({
      title: '确认收货',
      content: '确认已收到商品？订单将完成交易闭环。',
      success: async (res) => {
        if (res.confirm) {
          try {
            await callFn('tradeFn', 'confirmReceived', { orderId: id }, {
              showLoading: true, loadingText: '处理中...'
            })
            wx.showToast({ title: '已确认收货', icon: 'success' })
            this.loadOrders()
          } catch (err) {
            console.error('确认收货失败：', err)
          }
        }
      }
    })
  },

  /**
   * 评价（跳转到评价页面）
   */
  onReview(e) {
    const id = e.currentTarget.dataset.id
    const order = this.data.orderList.find(o => o._id === id)
    if (order && order.isReviewed) {
      wx.showToast({ title: '您已评价过该订单', icon: 'none' })
      return
    }
    wx.navigateTo({ url: `/pages/profile-review/profile-review?orderId=${id}` })
  }
})
