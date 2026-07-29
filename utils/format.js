/**
 * 数据格式化工具
 * 统一处理时间、金额、重量等格式化显示
 */

/**
 * 格式化金额（分→元，或元→元保留2位）
 * @param {number} amount 金额
 * @returns {string} 格式化后的金额字符串
 */
function formatMoney(amount) {
  if (amount == null || isNaN(amount)) return '0.00'
  return Number(amount).toFixed(2)
}

/**
 * 格式化时间
 * @param {Date|string|number} time 时间对象/字符串/时间戳
 * @param {string} fmt 格式（默认 YYYY-MM-DD HH:mm）
 * @returns {string} 格式化后的时间字符串
 */
function formatTime(time, fmt = 'YYYY-MM-DD HH:mm') {
  if (!time) return ''
  const date = new Date(time)
  if (isNaN(date.getTime())) return ''

  const pad = (n) => (n < 10 ? '0' + n : '' + n)
  const map = {
    YYYY: date.getFullYear(),
    MM: pad(date.getMonth() + 1),
    DD: pad(date.getDate()),
    HH: pad(date.getHours()),
    mm: pad(date.getMinutes()),
    ss: pad(date.getSeconds())
  }
  return fmt.replace(/YYYY|MM|DD|HH|mm|ss/g, (m) => map[m])
}

/**
 * 相对时间显示（如"3分钟前"、"2小时前"、"昨天"）
 * @param {Date|string|number} time 时间
 * @returns {string} 相对时间字符串
 */
function formatRelativeTime(time) {
  if (!time) return ''
  const date = new Date(time)
  const now = new Date()
  const diff = now - date
  const minute = 60 * 1000
  const hour = 60 * minute
  const day = 24 * hour

  if (diff < minute) return '刚刚'
  if (diff < hour) return Math.floor(diff / minute) + '分钟前'
  if (diff < day) return Math.floor(diff / hour) + '小时前'
  if (diff < 7 * day) return Math.floor(diff / day) + '天前'
  return formatTime(time, 'YYYY-MM-DD')
}

/**
 * 格式化重量
 * @param {number} weight 重量(kg)
 * @returns {string}
 */
function formatWeight(weight) {
  if (!weight) return '0'
  if (weight < 1) return (weight * 1000).toFixed(0) + 'g'
  return weight.toFixed(1) + 'kg'
}

/**
 * 商品状态转中文
 */
function productStatusText(status) {
  const map = {
    on_sale: '在售',
    sold: '已售出',
    off_shelf: '已下架'
  }
  return map[status] || '未知'
}

/**
 * 订单状态转中文
 */
function orderStatusText(status) {
  const map = {
    pending: '待付款',
    paid: '待自提',
    received: '已完成',
    cancelled: '已取消'
  }
  return map[status] || '未知'
}

/**
 * 捐赠状态转中文
 */
function donationStatusText(status) {
  const map = {
    pending: '待收纳',
    received: '已收纳',
    sorted: '分拣中',
    shipped: '运输中',
    arrived: '已抵达',
    distributed: '已发放'
  }
  return map[status] || '未知'
}

/**
 * 物品分类转中文
 */
function categoryText(category) {
  const map = {
    // 床品类
    bedding: '被褥床品', bedding_quilt: '被子', bedding_pad: '床垫',
    bedding_sheet: '床单', bedding_pillow: '枕头',
    // 书籍类
    book: '教材书籍', book_textbook: '教材', book_novel: '小说', book_exam: '考研/四六级',
    // 代步类
    bike: '自行车', bike_bicycle: '自行车', bike_ebike: '电瓶车', bike_skateboard: '滑板',
    // 小电子类
    electronic: '电子设备',
    elec_mouse: '鼠标', elec_keyboard: '键盘', elec_earphone: '耳机',
    elec_upan: 'U盘/硬盘', elec_powerbank: '充电宝', elec_charger: '充电器/数据线',
    elec_lamp: '台灯', elec_fan: '风扇', elec_shaver: '剃须刀', elec_toothbrush: '电动牙刷',
    // 大电子类
    elec_phone: '手机', elec_tablet: '平板', elec_laptop: '笔记本', elec_monitor: '显示器',
    // 日用品类
    daily: '宿舍日用',
    daily_hualushui: '花露水', daily_washing: '洗衣液', daily_hanger: '衣架',
    daily_kettle: '水壶', daily_mirror: '镜子', daily_storage: '收纳',
    // 衣物（保留兼容）
    clothes: '衣物',
    // 其他
    other: '其他'
  }
  return map[category] || '其他'
}

/**
 * 新旧程度转中文
 */
function conditionText(condition) {
  const map = {
    new: '全新',
    nine: '九成新',
    old: '有使用痕迹'
  }
  return map[condition] || '未知'
}

module.exports = {
  formatMoney,
  formatTime,
  formatRelativeTime,
  formatWeight,
  productStatusText,
  orderStatusText,
  donationStatusText,
  categoryText,
  conditionText
}
