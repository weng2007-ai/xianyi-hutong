/**
 * 消息通知页
 * 消息中心：订单消息、捐赠消息、系统公告
 * 支持按类型筛选、标记已读、一键全部已读
 * 对接云函数 msgFn.listMessages / getUnreadCount / markAsRead / markAllAsRead / clearRead
 */
const { callFn } = require('../../utils/cloud.js')

Page({
  data: {
    // 当前tab：messages-系统通知 / chats-私信会话
    currentTab: 'messages',
    // 当前筛选类型：all-全部 / order-订单 / donation-捐赠 / system-系统
    currentType: 'all',
    typeTabs: [
      { key: 'all', text: '全部' },
      { key: 'order', text: '订单' },
      { key: 'donation', text: '捐赠' },
      { key: 'system', text: '系统' }
    ],
    // 系统通知消息列表
    messageList: [],
    // 私信会话列表
    conversationList: [],
    // 未读数
    unreadCount: 0,
    // 私信未读总数
    chatUnreadCount: 0
  },

  onLoad() {
    this.loadMessages()
    this.loadConversations()
  },

  onShow() {
    this.loadMessages()
    this.loadConversations()
    getApp().updateUnreadCount()
  },

  /**
   * 下拉刷新
   */
  async onPullDownRefresh() {
    await this.loadMessages()
    wx.stopPullDownRefresh()
  },

  /**
   * 加载消息列表
   * 对接云函数 msgFn.listMessages
   * 云函数已返回完整字段：type/typeText/icon/typeClass/timeDesc/read/linkType/linkId
   */
  async loadMessages() {
    try {
      const result = await callFn('msgFn', 'listMessages', {
        type: this.data.currentType,
        page: 1,
        pageSize: 50
      }, { showLoading: false })

      // 云函数返回 list + total；未读数由列表内 isRead 字段统计
      const list = result.list || []
      this.setData({
        messageList: list,
        unreadCount: list.filter(m => !m.isRead).length
      })
    } catch (err) {
      console.error('加载消息列表失败：', err)
    }
  },

  /**
   * 切换类型筛选
   */
  onTypeTap(e) {
    const key = e.currentTarget.dataset.key
    if (key === this.data.currentType) return
    this.setData({ currentType: key })
    this.loadMessages()
  },

  /**
   * 点击消息项：标记已读 + 跳转
   * 对接云函数 msgFn.markAsRead
   */
  async onMessageTap(e) {
    const idx = e.currentTarget.dataset.index
    const msg = this.data.messageList[idx]

    // 标记已读
    if (!msg.isRead) {
      try {
        await callFn('msgFn', 'markAsRead', { id: msg._id }, { showLoading: false })
        const list = this.data.messageList
        list[idx].isRead = true
        this.setData({
          messageList: list,
          unreadCount: Math.max(0, this.data.unreadCount - 1)
        })
      } catch (err) {
        console.error('标记已读失败：', err)
      }
    }

    // 跳转到对应详情
    if (msg.linkType === 'order') {
      wx.navigateTo({ url: '/pages/profile-orders/profile-orders' })
    } else if (msg.linkType === 'donation') {
      wx.navigateTo({ url: '/pages/profile-donations/profile-donations' })
    } else if (msg.linkType === 'certificate') {
      wx.showModal({
        title: '💝 电子公益证书',
        content: `证书编号：${msg.linkId}\n\n感谢您为公益事业贡献的一份力量！`,
        showCancel: false,
        confirmText: '关闭'
      })
    }
  },

  /**
   * 一键全部已读
   * 对接云函数 msgFn.markAllAsRead
   */
  onMarkAllRead() {
    if (this.data.unreadCount === 0) {
      wx.showToast({ title: '没有未读消息', icon: 'none' })
      return
    }
    wx.showModal({
      title: '提示',
      content: '确定将所有消息标记为已读吗？',
      success: async (res) => {
        if (res.confirm) {
          try {
            await callFn('msgFn', 'markAllAsRead', {}, {
              showLoading: true, loadingText: '处理中...'
            })
            const list = this.data.messageList.map(item => ({ ...item, isRead: true }))
            this.setData({ messageList: list, unreadCount: 0 })
            wx.showToast({ title: '已全部标记为已读', icon: 'success' })
          } catch (err) {
            console.error('全部已读失败：', err)
          }
        }
      }
    })
  },

  /**
   * 清空已读消息
   * 对接云函数 msgFn.clearRead
   */
  onClearRead() {
    const hasRead = this.data.messageList.some(item => item.isRead)
    if (!hasRead) {
      wx.showToast({ title: '没有已读消息', icon: 'none' })
      return
    }
    wx.showModal({
      title: '提示',
      content: '确定清空所有已读消息吗？',
      success: async (res) => {
        if (res.confirm) {
          try {
            await callFn('msgFn', 'clearRead', {}, {
              showLoading: true, loadingText: '清理中...'
            })
            const list = this.data.messageList.filter(item => !item.isRead)
            this.setData({ messageList: list })
            wx.showToast({ title: '已清空', icon: 'success' })
          } catch (err) {
            console.error('清空已读失败：', err)
          }
        }
      }
    })
  },

  /**
   * 切换tab（通知/私信）
   */
  onTabTap(e) {
    const tab = e.currentTarget.dataset.tab
    this.setData({ currentTab: tab })
  },

  /**
   * 加载私信会话列表
   */
  async loadConversations() {
    try {
      const result = await callFn('msgFn', 'getConversations', {
        page: 1,
        pageSize: 50
      }, { showLoading: false })
      this.setData({
        conversationList: result.list || [],
        chatUnreadCount: result.unreadTotal || 0
      })
    } catch (err) {
      console.error('加载私信会话失败：', err)
    }
  },

  /**
   * 点击会话进入聊天
   */
  onConversationTap(e) {
    const idx = e.currentTarget.dataset.index
    const conv = this.data.conversationList[idx]
    wx.navigateTo({
      url: `/pages/profile-messages/chat?peerOpenid=${conv.peerOpenid}&peerName=${encodeURIComponent(conv.peerName || '用户')}&productId=${conv.productId || ''}`
    })
  },

})
