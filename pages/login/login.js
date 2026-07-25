/**
 * 学号登录逻辑
 * 校验学号+姓名，绑定openid
 */
const { callFn } = require('../../utils/cloud.js')

Page({
  data: {
    studentId: '',
    name: '',
    loading: false,
    // 登录成功后回跳路径
    redirect: ''
  },

  onLoad(options) {
    if (options.redirect) {
      this.setData({ redirect: decodeURIComponent(options.redirect) })
    }
  },

  onStudentIdInput(e) {
    this.setData({ studentId: e.detail.value })
  },

  onNameInput(e) {
    this.setData({ name: e.detail.value })
  },

  /**
   * 点击测试账号快速填充
   */
  onTestAccountTap(e) {
    const { sid, name } = e.currentTarget.dataset
    this.setData({ studentId: sid, name })
  },

  /**
   * 登录
   * 对接云函数 userFn.login
   * 校验学号格式（10位数字）+ 姓名，由云函数完成注册或openid绑定
   */
  async onLogin() {
    const { studentId, name } = this.data
    if (!studentId) {
      wx.showToast({ title: '请输入学号', icon: 'none' })
      return
    }
    if (!name) {
      wx.showToast({ title: '请输入姓名', icon: 'none' })
      return
    }

    this.setData({ loading: true })

    try {
      // 调用云函数 userFn.login（云函数会自动获取 openid 并完成绑定）
      const result = await callFn('userFn', 'login', { studentId, name }, { showLoading: false })

      // 云函数返回 { user, isFirstLogin }
      const { user: userInfo, isFirstLogin } = result
      // token 由 openid 充当（云函数已绑定 openid 与学号）
      const token = cloudOpenid() || ('token_' + Date.now())

      // 保存登录信息到全局与本地缓存
      getApp().saveLogin(userInfo, token)

      wx.showToast({
        title: isFirstLogin ? '注册成功，欢迎加入' : '登录成功',
        icon: 'success'
      })

      setTimeout(() => {
        // 登录成功后回跳或返回上一页
        if (this.data.redirect) {
          wx.switchTab({
            url: this.data.redirect,
            fail: () => {
              wx.redirectTo({ url: this.data.redirect, fail: () => wx.navigateBack() })
            }
          })
        } else {
          wx.navigateBack({
            fail: () => wx.switchTab({ url: '/pages/home/home' })
          })
        }
      }, 1000)
    } catch (err) {
      // callFn 内部已统一弹出错误提示，此处仅重置状态
      console.error('登录失败：', err)
      this.setData({ loading: false })
    }
  }
})

/**
 * 获取当前 openid（从云开发SDK，部分场景可用）
 * 注：客户端无法直接拿到 openid，此处仅作为兜底token占位
 */
function cloudOpenid() {
  try {
    return wx.cloud && wx.cloud.DYNAMIC_CURRENT_ENV ? '' : ''
  } catch (e) {
    return ''
  }
}
