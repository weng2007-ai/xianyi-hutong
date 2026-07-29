/**
 * 私信聊天页
 * 与卖家/买家一对一聊天，显示已读/未读状态
 */
const { callFn } = require('../../utils/cloud.js')

Page({
  data: {
    peerOpenid: '',
    peerName: '',
    productId: '',
    productInfo: null,
    messageList: [],
    inputValue: '',
    canSend: false,
    scrollToView: '',
    page: 1,
    pageSize: 20,
    hasMore: true,
    loading: false,
    watcher: null,
    sending: false
  },

  onLoad(options) {
    const peerOpenid = options.peerOpenid || ''
    const peerName = decodeURIComponent(options.peerName || '用户')
    const productId = options.productId || ''

    this.setData({
      peerOpenid,
      peerName,
      productId
    })

    wx.setNavigationBarTitle({ title: peerName })

    if (peerOpenid) {
      this.loadMessages(true)
      this.watchMessages()
      // 如果有关联商品，加载商品信息
      if (productId) {
        this.loadProductInfo(productId)
      }
    }
  },

  /**
   * 加载关联商品信息
   */
  async loadProductInfo(productId) {
    try {
      const result = await callFn('tradeFn', 'getProductDetail', { productId }, { showLoading: false })
      if (result && result.product) {
        this.setData({
          productInfo: {
            _id: result.product._id,
            title: result.product.title,
            price: Number(result.product.price).toFixed(2),
            coverImage: (result.product.images && result.product.images.length > 0) ? result.product.images[0] : ''
          }
        })
      }
    } catch (e) {
      console.warn('加载关联商品失败：', e)
    }
  },

  onUnload() {
    if (this.data.watcher) {
      this.data.watcher.close()
    }
  },

  /**
   * 实时监听新消息和状态变化
   */
  watchMessages() {
    const db = wx.cloud.database()
    const _ = db.command
    const app = getApp()
    const myOpenid = app.globalData.openid

    try {
      const watcher = db.collection('messages')
        .where(_.and([
          { type: 'private' },
          _.or([
            { senderOpenid: myOpenid, receiverOpenid: this.data.peerOpenid },
            { senderOpenid: this.data.peerOpenid, receiverOpenid: myOpenid }
          ])
        ]))
        .watch({
          onChange: (snapshot) => {
            if (snapshot.type === 'init') return
            const changes = snapshot.docChanges || []
            changes.forEach(change => {
              const doc = change.doc
              if (!doc) return

              if (change.dataType === 'add') {
                // 对方发来新消息
                if (doc.receiverOpenid === myOpenid && doc.senderOpenid === this.data.peerOpenid) {
                  // 避免重复添加
                  const exists = this.data.messageList.some(m => m._id === doc._id)
                  if (!exists) {
                    const msg = {
                      ...doc,
                      isSelf: false,
                      timeText: this.formatChatTime(doc.createTime)
                    }
                    const list = [...this.data.messageList, msg]
                    this.setData({
                      messageList: list,
                      scrollToView: `msg-${msg._id}`
                    })
                  }
                }
              } else if (change.dataType === 'update') {
                // 消息状态更新（如对方已读）
                if (doc.senderOpenid === myOpenid && doc.receiverOpenid === this.data.peerOpenid) {
                  const list = this.data.messageList.map(m => {
                    if (m._id === doc._id) {
                      return { ...m, isRead: doc.isRead }
                    }
                    return m
                  })
                  this.setData({ messageList: list })
                }
              }
            })
          },
          onError: (err) => {
            console.warn('消息监听失败：', err)
          }
        })
      this.setData({ watcher })
    } catch (e) {
      console.warn('启动消息监听失败：', e)
    }
  },

  /**
   * 加载聊天记录
   */
  async loadMessages(reset = false) {
    if (this.data.loading) return
    if (!reset && !this.data.hasMore) return

    this.setData({ loading: true })
    try {
      const result = await callFn('msgFn', 'getChatMessages', {
        peerOpenid: this.data.peerOpenid,
        productId: this.data.productId,
        page: reset ? 1 : this.data.page,
        pageSize: this.data.pageSize
      }, { showLoading: false })

      const list = result.list || []
      const productInfo = list.length > 0 ? (list.find(m => m.productInfo) ? list.find(m => m.productInfo).productInfo : null) : null

      this.setData({
        messageList: reset ? list : [...list, ...this.data.messageList],
        page: reset ? 2 : this.data.page + 1,
        hasMore: result.hasMore,
        productInfo: productInfo || this.data.productInfo,
        loading: false,
        scrollToView: reset ? (list.length > 0 ? `msg-${list[list.length - 1]._id}` : '') : this.data.scrollToView
      })
    } catch (err) {
      console.error('加载聊天记录失败：', err)
      this.setData({ loading: false })
    }
  },

  /**
   * 标记对方消息为已读
   */
  async markAsRead() {
    // getChatMessages调用时已经标记了，这里不需要额外处理
  },

  /**
   * 输入消息
   */
  onInput(e) {
    const value = e.detail.value
    this.setData({
      inputValue: value,
      canSend: value.trim().length > 0
    })
  },

  /**
   * 发送消息
   */
  async onSend() {
    const content = this.data.inputValue.trim()
    if (!content || this.data.sending) return

    this.setData({ sending: true, inputValue: '', canSend: false })

    try {
      const result = await callFn('msgFn', 'sendPrivateMessage', {
        receiverOpenid: this.data.peerOpenid,
        content,
        productId: this.data.productId
      }, { showLoading: false })

      if (result.productInfo && !this.data.productInfo) {
        this.setData({ productInfo: result.productInfo })
      }

      const list = [...this.data.messageList, result]
      this.setData({
        messageList: list,
        scrollToView: `msg-${result._id}`
      })
    } catch (err) {
      console.error('发送消息失败：', err)
      let errMsg = '发送失败'
      if (err && err.message) {
        errMsg = err.message
      } else if (err && typeof err === 'string') {
        errMsg = err
      }
      // 常见错误友好提示
      if (errMsg.includes('collection') || errMsg.includes('not exist') || errMsg.includes('不存在')) {
        errMsg = '请先在云开发控制台创建private_messages集合'
      } else if (errMsg.includes('permission') || errMsg.includes('权限')) {
        errMsg = '数据库权限不足，请设置集合权限'
      }
      wx.showModal({
        title: '发送失败',
        content: errMsg,
        showCancel: false
      })
      // 发送失败恢复输入内容
      this.setData({ inputValue: content, canSend: true })
    } finally {
      this.setData({ sending: false })
    }
  },

  /**
   * 滚动加载更多历史消息
   */
  onScrollToUpper() {
    if (this.data.hasMore && !this.data.loading) {
      this.loadMessages(false)
    }
  },

  /**
   * 点击商品卡片跳转
   */
  onProductTap() {
    if (this.data.productId) {
      wx.navigateTo({ url: `/pages/market-detail/market-detail?id=${this.data.productId}` })
    }
  },

  /**
   * 格式化时间
   */
  formatChatTime(date) {
    const d = new Date(date)
    const now = new Date()
    const pad = n => (n < 10 ? '0' + n : '' + n)
    const isSameDay = d.getFullYear() === now.getFullYear() && d.getMonth() === now.getMonth() && d.getDate() === now.getDate()
    if (isSameDay) {
      return `${pad(d.getHours())}:${pad(d.getMinutes())}`
    }
    const yesterday = new Date(now)
    yesterday.setDate(yesterday.getDate() - 1)
    const isYesterday = d.getFullYear() === yesterday.getFullYear() && d.getMonth() === yesterday.getMonth() && d.getDate() === yesterday.getDate()
    if (isYesterday) {
      return `昨天 ${pad(d.getHours())}:${pad(d.getMinutes())}`
    }
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`
  }
})
