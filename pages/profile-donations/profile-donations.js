/**
 * 我的捐赠页逻辑
 * 展示用户捐赠记录，支持状态筛选、查看溯源进度、下载电子证书
 * 对接云函数 donateFn.listMyDonations / getCertificate
 *
 * 注意：前端状态键名与云函数状态映射
 *   pending     → 待收纳
 *   received    → 已收纳（前端 tab 合并到"待收纳"展示，因处于暂存阶段）
 *   shipped     → 运输中（前端 tab key 为 shipping）
 *   arrived     → 已到达
 *   distributed → 已发放（前端 tab key 为 issued）
 */
const { callFn } = require('../../utils/cloud.js')
const { formatTime, formatWeight } = require('../../utils/format.js')

/**
 * 前端 tab key → 云函数 status 查询值
 * 前端用 shipping/issued 是历史命名，云函数实际为 shipped/distributed
 */
const TAB_TO_STATUS = {
  all: 'all',
  pending: 'pending',
  shipping: 'shipped',
  arrived: 'arrived',
  issued: 'distributed'
}

/**
 * 状态→展示样式映射
 */
const STATUS_STYLE = {
  pending: { text: '待收纳', class: 'pending', emoji: '⏳' },
  received: { text: '已收纳', class: 'pending', emoji: '📥' },
  shipped: { text: '运输中', class: 'shipping', emoji: '🚚' },
  arrived: { text: '已到达', class: 'arrived', emoji: '📍' },
  distributed: { text: '已发放', class: 'issued', emoji: '✅' }
}

Page({
  data: {
    // 当前筛选状态（前端tab key）
    currentStatus: 'all',
    statusTabs: [
      { key: 'all', text: '全部' },
      { key: 'pending', text: '待收纳' },
      { key: 'shipping', text: '运输中' },
      { key: 'arrived', text: '已到达' },
      { key: 'issued', text: '已发放' }
    ],
    // 捐赠记录列表
    donationList: [],
    // 汇总数据
    summary: {
      totalCount: 0,
      totalWeight: 0,
      certificateCount: 0
    },
    loading: false
  },

  onLoad() {
    this.loadDonations()
  },

  onShow() {
    // 每次显示时刷新数据
    this.loadDonations()
  },

  /**
   * 下拉刷新
   */
  async onPullDownRefresh() {
    await this.loadDonations()
    wx.stopPullDownRefresh()
  },

  /**
   * 加载捐赠记录
   * 对接云函数 donateFn.listMyDonations
   * 云函数返回：list（含 timeline + certificate）+ summary
   */
  async loadDonations() {
    if (this.data.loading) return
    this.setData({ loading: true })

    try {
      // 前端 tab key → 云函数 status
      const cloudStatus = TAB_TO_STATUS[this.data.currentStatus] || 'all'
      const result = await callFn('donateFn', 'listMyDonations', {
        status: cloudStatus,
        page: 1,
        pageSize: 50
      }, { showLoading: false })

      // 数据库字段→前端展示字段映射
      const list = (result.list || []).map(item => {
        const style = STATUS_STYLE[item.status] || STATUS_STYLE.pending
        return {
          ...item,
          statusText: style.text,
          statusClass: style.class,
          statusEmoji: style.emoji,
          appointDate: formatTime(item.appointTime, 'YYYY-MM-DD'),
          weightText: formatWeight(item.weight),
          hasCertificate: !!(item.certificate && item.certificate.certNo),
          certificateNo: item.certificate ? item.certificate.certNo : ''
        }
      })

      this.setData({
        donationList: list,
        summary: result.summary || { totalCount: 0, totalWeight: 0, certificateCount: 0 },
        loading: false
      })
    } catch (err) {
      console.error('加载捐赠记录失败：', err)
      this.setData({ loading: false })
    }
  },

  /**
   * 切换状态筛选
   */
  onStatusTap(e) {
    const key = e.currentTarget.dataset.key
    if (key === this.data.currentStatus) return
    this.setData({ currentStatus: key })
    this.loadDonations()
  },

  /**
   * 展开查看溯源进度
   */
  onToggleTimeline(e) {
    const idx = e.currentTarget.dataset.index
    const list = this.data.donationList
    list[idx].expanded = !list[idx].expanded
    this.setData({ donationList: list })
  },

  /**
   * 查看电子证书
   * 对接云函数 donateFn.getCertificate
   * 业务说明：云函数 listMyDonations 已冗余返回 certificate 字段，此处直接展示
   * 若证书数据缺失，再调用 getCertificate 兜底
   */
  async onViewCertificate(e) {
    const id = e.currentTarget.dataset.id
    const certNo = e.currentTarget.dataset.certno
    if (!certNo) {
      wx.showToast({ title: '证书尚未生成', icon: 'none' })
      return
    }

    try {
      // 优先用列表中已冗余的证书数据；缺失则调用云函数
      let cert = null
      const item = this.data.donationList.find(d => d._id === id)
      if (item && item.certificate) {
        cert = item.certificate
      } else {
        const result = await callFn('donateFn', 'getCertificate', { certNo }, { showLoading: false })
        cert = result.certificate
      }

      if (!cert) {
        wx.showToast({ title: '证书信息不存在', icon: 'none' })
        return
      }

      wx.showModal({
        title: '💝 电子公益证书',
        content: `证书编号：${cert.certNo}\n\n${cert.honorText || ''}\n\n颁发时间：${formatTime(cert.issueTime, 'YYYY-MM-DD')}`,
        showCancel: true,
        confirmText: '保存到相册',
        cancelText: '关闭',
        success: (res) => {
          if (res.confirm) {
            // 证书图片保存功能预留（需后续生成证书图片模板）
            wx.showToast({ title: '证书图片生成中', icon: 'none' })
          }
        }
      })
    } catch (err) {
      console.error('查看证书失败：', err)
    }
  },

  /**
   * 去公益捐赠
   */
  goDonate() {
    wx.switchTab({ url: '/pages/donate/donate' })
  },

  /**
   * 查看溯源大屏
   */
  goTrace() {
    wx.switchTab({ url: '/pages/trace/trace' })
  }
})
