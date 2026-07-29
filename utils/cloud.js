/**
 * 云函数调用统一封装
 * 提供统一的调用接口、错误处理、loading管理
 */

/**
 * 调用云函数（统一入口）
 * @param {string} fnName 云函数名（如 tradeFn）
 * @param {string} action 方法名（如 listItems）
 * @param {Object} data 业务参数
 * @param {Object} options 选项 { showLoading, loadingText, showError }
 * @returns {Promise<Object>} 云函数返回的数据 data 字段
 */
function callFn(fnName, action, data = {}, options = {}) {
  const { showLoading = false, loadingText = '加载中', showError = true, timeout = 0 } = options

  // 显示加载状态
  if (showLoading) {
    wx.showLoading({ title: loadingText, mask: true })
  }

  return new Promise((resolve, reject) => {
    // 可选超时控制（仅用于AI等长耗时调用，普通调用走云函数默认超时）
    let timer = null
    if (timeout > 0) {
      timer = setTimeout(() => {
        reject(new Error(`请求超时（${timeout / 1000}秒）`))
      }, timeout)
    }

    wx.cloud.callFunction({
      name: fnName,
      data: { action, data },
      success(res) {
        if (timer) clearTimeout(timer)
        if (showLoading) wx.hideLoading()
        // 云函数返回结构：{ code, message, data }
        const result = res.result || {}
        if (result.code === 0) {
          resolve(result.data)
        } else {
          // 业务错误
          if (showError) {
            wx.showToast({
              title: result.message || '操作失败，请稍后重试',
              icon: 'none'
            })
          }
          reject(result)
        }
      },
      fail(err) {
        if (timer) clearTimeout(timer)
        if (showLoading) wx.hideLoading()
        console.error(`[云函数调用失败] ${fnName}.${action}:`, err)
        if (showError) {
          wx.showToast({
            title: '网络开小差了，请稍后再试',
            icon: 'none'
          })
        }
        reject(err)
      }
    })
  })
}

/**
 * 上传文件到云存储
 * @param {string} filePath 本地文件路径
 * @param {string} cloudPath 云存储路径
 * @returns {Promise<string>} 文件ID
 */
function uploadFile(filePath, cloudPath) {
  return new Promise((resolve, reject) => {
    wx.cloud.uploadFile({
      cloudPath,
      filePath,
      success(res) {
        resolve(res.fileID)
      },
      fail(err) {
        console.error('[上传文件失败]:', err)
        reject(err)
      }
    })
  })
}

/**
 * 批量上传图片
 * @param {Array<string>} filePaths 本地图片路径数组
 * @param {string} folder 云存储目录（如 products/）
 * @returns {Promise<Array<string>>} 文件ID数组
 */
async function uploadImages(filePaths, folder = 'images/') {
  const fileIDs = []
  const timestamp = Date.now()
  for (let i = 0; i < filePaths.length; i++) {
    const ext = filePaths[i].split('.').pop() || 'png'
    const cloudPath = `${folder}${timestamp}_${i}.${ext}`
    const fileID = await uploadFile(filePaths[i], cloudPath)
    fileIDs.push(fileID)
  }
  return fileIDs
}

module.exports = {
  callFn,
  uploadFile,
  uploadImages
}
