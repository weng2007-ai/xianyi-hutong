/**
 * donateFn - 捐赠与物资溯源云函数
 * 职责：捐赠提交、我的捐赠列表、捐赠详情、状态流转、证书生成、物资流转节点更新
 * 调用约定：event = { action, data }，返回 { code, message, data }
 *
 * 捐赠状态流转：pending(待收纳) → received(已收纳) → shipped(运输中) → arrived(已到达) → distributed(已发放)
 * 物资流转表 material_flows 记录批次全节点，捐赠表 donations 记录单条捐赠进度
 */
const cloud = require('wx-server-sdk')
cloud.init({ env: cloud.DYNAMIC_CURRENT_ENV })
const db = cloud.database()
const _ = db.command

// ========== 工具函数 ==========
function ok(data, message = '操作成功') {
  return { code: 0, message, data }
}
function fail(message, code = -1) {
  return { code, message, data: null }
}

/** 生成证书编号：CERT + yyyyMMdd + 3位随机 */
function genCertNo() {
  const d = new Date()
  const pad = n => (n < 10 ? '0' + n : '' + n)
  const date = `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}`
  const rand = Math.floor(Math.random() * 1000).toString().padStart(3, '0')
  return `CERT${date}${rand}`
}

/** 生成批次号：BATCH + yyyyMMdd + 4位随机 */
function genBatchNo() {
  const d = new Date()
  const pad = n => (n < 10 ? '0' + n : '' + n)
  const date = `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}`
  const rand = Math.floor(Math.random() * 10000).toString().padStart(4, '0')
  return `BATCH${date}${rand}`
}

/** 物资类型中文名映射 */
const ITEM_TYPE_TEXT = {
  bedding: '被褥床品',
  book: '教材书籍',
  clothes: '衣物',
  other: '其他物资'
}

/** 捐赠状态中文映射 */
const STATUS_TEXT = {
  pending: '待收纳',
  received: '已收纳',
  shipped: '运输中',
  arrived: '已到达',
  distributed: '已发放'
}

/** 根据openid获取用户 */
async function getUserByOpenid(openid) {
  const res = await db.collection('users').where({ _openid: openid }).get()
  return res.data[0] || null
}

/**
 * 为单条捐赠构造5节点溯源时间线（根据当前状态填充已完成节点）
 */
function buildTimeline(donation, flowNodes = []) {
  const baseNodes = [
    { nodeType: 'submitted', nodeText: '提交捐赠申请' },
    { nodeType: 'received', nodeText: '物资已收纳' },
    { nodeType: 'shipped', nodeText: '物资运输中' },
    { nodeType: 'arrived', nodeText: '物资到达帮扶地区' },
    { nodeType: 'distributed', nodeText: '物资已发放给受助人' }
  ]
  const statusOrder = ['pending', 'received', 'shipped', 'arrived', 'distributed']
  const currentIdx = statusOrder.indexOf(donation.status)
  return baseNodes.map((node, idx) => {
    const done = idx <= currentIdx
    // 从物资流转节点中匹配时间（若已归批）
    const flowNode = flowNodes.find(fn => fn.nodeType === node.nodeType)
    return {
      text: node.nodeText,
      done,
      time: flowNode ? formatTime(flowNode.timestamp) : (done ? formatTime(donation.updateTime) : '')
    }
  })
}

/** 格式化时间为 yyyy-MM-dd HH:mm */
function formatTime(date) {
  if (!date) return ''
  const d = new Date(date)
  const pad = n => (n < 10 ? '0' + n : '' + n)
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`
}

// ========== 业务方法 ==========

/**
 * 获取可用收纳点列表
 */
async function listPoints() {
  const res = await db.collection('collection_points')
    .where({ status: _.in(['active', 'full']) })
    .get()
  return ok({ list: res.data })
}

/**
 * 提交捐赠申请
 * data: { itemType, itemDesc, quantity, weight, images, remark, pointId, appointDate }
 */
async function submitDonation(data, openid) {
  if (!openid) return fail('未登录')
  const user = await getUserByOpenid(openid)
  if (!user) return fail('用户不存在，请重新登录')

  const { itemType, itemDesc, quantity, weight, images = [], remark, pointId, appointDate } = data
  if (!itemType) return fail('请选择物资类型')
  if (!itemDesc) return fail('请填写物资描述')
  if (!quantity || quantity < 1) return fail('请填写正确的数量')
  if (!weight) return fail('请填写估算重量')
  if (!pointId) return fail('请选择收纳点')
  if (!appointDate) return fail('请选择预约日期')

  // 校验收纳点
  const pointRes = await db.collection('collection_points').doc(pointId).get()
  const point = pointRes.data
  if (!point) return fail('收纳点不存在')
  if (point.status === 'closed') return fail('该收纳点已关闭')
  if (point.currentLoad + Number(weight) > point.capacity) return fail('该收纳点容量不足')

  const now = new Date()
  const donation = {
    _openid: openid,
    donorId: user.studentId,
    donorName: user.name,
    donorOpenid: openid,
    itemType,
    itemTypeText: ITEM_TYPE_TEXT[itemType] || '其他物资',
    itemDesc,
    quantity: Number(quantity),
    weight: Number(weight),
    images,
    remark: remark || '',
    pointId,
    pointName: point.name,
    appointTime: new Date(appointDate),
    status: 'pending',
    certId: '',
    flowId: '',
    createTime: now,
    updateTime: now
  }
  const addRes = await db.collection('donations').add({ data: donation })

  // 通知用户：捐赠申请已提交
  await db.collection('messages').add({
    data: {
      _openid: openid,
      type: 'donation',
      title: '捐赠申请已提交',
      content: `您的${ITEM_TYPE_TEXT[itemType]}捐赠申请已提交，请于${appointDate}送达${point.name}。`,
      refId: addRes._id,
      isRead: false,
      createTime: now
    }
  })

  return ok({ _id: addRes._id }, '捐赠提交成功')
}

/**
 * 我的捐赠列表
 * data: { status?, page=1, pageSize=10 }
 */
async function listMyDonations(data, openid) {
  if (!openid) return fail('未登录')
  const user = await getUserByOpenid(openid)
  if (!user) return fail('用户不存在')
  const page = data.page || 1
  const pageSize = data.pageSize || 10
  const where = { donorId: user.studentId }
  if (data.status && data.status !== 'all') where.status = data.status

  const countRes = await db.collection('donations').where(where).count()
  const listRes = await db.collection('donations')
    .where(where)
    .orderBy('createTime', 'desc')
    .skip((page - 1) * pageSize)
    .limit(pageSize)
    .get()

  // 为每条捐赠补充溯源时间线和证书信息
  const list = []
  for (const d of listRes.data) {
    let flowNodes = []
    if (d.flowId) {
      const flowRes = await db.collection('material_flows').doc(d.flowId).get()
      if (flowRes.data) flowNodes = flowRes.data.nodes || []
    }
    let certificate = null
    if (d.certId) {
      const certRes = await db.collection('certificates').doc(d.certId).get()
      certificate = certRes.data || null
    }
    list.push({
      ...d,
      statusText: STATUS_TEXT[d.status],
      timeline: buildTimeline(d, flowNodes),
      certificate
    })
  }

  // 汇总数据
  const allRes = await db.collection('donations').where({ donorId: user.studentId }).get()
  const summary = {
    totalCount: allRes.data.length,
    totalWeight: allRes.data.reduce((s, x) => s + (x.weight || 0), 0).toFixed(1),
    certificateCount: allRes.data.filter(x => x.certId).length
  }
  return ok({ list, summary, total: countRes.total, page, pageSize, hasMore: page * pageSize < countRes.total })
}

/**
 * 捐赠详情
 * data: { donationId }
 */
async function getDonationDetail(data, openid) {
  if (!openid) return fail('未登录')
  if (!data.donationId) return fail('捐赠ID不能为空')
  const res = await db.collection('donations').doc(data.donationId).get()
  const donation = res.data
  if (!donation) return fail('捐赠记录不存在')
  const user = await getUserByOpenid(openid)
  if (!user || donation.donorId !== user.studentId) return fail('无权查看')

  let flow = null
  if (donation.flowId) {
    const flowRes = await db.collection('material_flows').doc(donation.flowId).get()
    flow = flowRes.data
  }
  let certificate = null
  if (donation.certId) {
    const certRes = await db.collection('certificates').doc(donation.certId).get()
    certificate = certRes.data
  }
  return ok({
    donation: {
      ...donation,
      statusText: STATUS_TEXT[donation.status],
      timeline: buildTimeline(donation, flow ? flow.nodes : [])
    },
    flow,
    certificate
  })
}

/**
 * 工作人员确认收纳物资（pending → received）
 * data: { donationId, operator }
 * 同时更新收纳点当前载量
 */
async function confirmReceived(data, openid) {
  if (!data.donationId) return fail('捐赠ID不能为空')
  const res = await db.collection('donations').doc(data.donationId).get()
  const donation = res.data
  if (!donation) return fail('捐赠记录不存在')
  if (donation.status !== 'pending') return fail('当前状态不允许确认收纳')

  const now = new Date()
  await db.collection('donations').doc(data.donationId).update({
    data: { status: 'received', updateTime: now }
  })
  // 收纳点载量+weight
  if (donation.pointId) {
    await db.collection('collection_points').doc(donation.pointId).update({
      data: { currentLoad: _.inc(donation.weight) }
    })
  }
  // 通知捐赠者
  await db.collection('messages').add({
    data: {
      _openid: donation.donorOpenid,
      type: 'donation',
      title: '物资已收纳',
      content: `您捐赠的${donation.itemTypeText}已在${donation.pointName}完成收纳，等待归批运输。`,
      refId: donation._id,
      isRead: false,
      createTime: now
    }
  })
  return ok({}, '已确认收纳')
}

/**
 * 管理员归批运输（将多条 received 状态的捐赠合并为一个批次，状态 → shipped）
 * data: { donationIds: [], destProvince, destCity, destSchool, company, trackingNo, cost }
 * 创建 material_flows 和 logistics 记录
 */
async function shipBatch(data, openid) {
  const { donationIds, destProvince, destCity, destSchool, company, trackingNo, cost } = data
  if (!donationIds || !donationIds.length) return fail('请选择要发运的捐赠')
  if (!destProvince || !destSchool) return fail('请填写目的地')
  if (!company || !trackingNo) return fail('请填写物流信息')

  // 查询所有捐赠
  const donations = []
  for (const id of donationIds) {
    const r = await db.collection('donations').doc(id).get()
    if (r.data && r.data.status === 'received') donations.push(r.data)
  }
  if (donations.length === 0) return fail('没有可发运的捐赠（需为已收纳状态）')

  const now = new Date()
  const batchNo = genBatchNo()
  const totalWeight = donations.reduce((s, d) => s + (d.weight || 0), 0)

  // 创建物资流转记录
  const flowRes = await db.collection('material_flows').add({
    data: {
      batchNo,
      donationIds,
      totalWeight,
      nodes: [
        { nodeType: 'submitted', nodeText: '提交捐赠申请', operator: 'system', timestamp: donations[0].createTime, location: '线上' },
        { nodeType: 'received', nodeText: '物资已收纳', operator: data.operator || '工作人员', timestamp: now, location: donations[0].pointName },
        { nodeType: 'shipped', nodeText: '物资运输中', operator: data.operator || '工作人员', timestamp: now, location: '发出地' }
      ],
      destArea: `${destProvince}${destCity || ''}`,
      destProvince,
      destSchool,
      status: 'transporting',
      createTime: now
    }
  })

  // 创建物流记录
  await db.collection('logistics').add({
    data: {
      batchNo,
      company,
      trackingNo,
      origin: '深圳信息职业技术学院',
      destination: `${destProvince}${destCity || ''}${destSchool}`,
      destProvince,
      cost: Number(cost) || 0,
      weight: totalWeight,
      status: 'in_transit',
      timeline: [{ status: '已揽收', time: now }],
      createTime: now,
      deliveredTime: null
    }
  })

  // 物流支出记入公益资金池（type=expense, source=logistics_cost）
  if (Number(cost) > 0) {
    const lastFlowRes = await db.collection('fund_flows').orderBy('createTime', 'desc').limit(1).get()
    const balanceAfter = lastFlowRes.data.length > 0
      ? lastFlowRes.data[0].balanceAfter - Number(cost)
      : -Number(cost)
    await db.collection('fund_flows').add({
      data: {
        flowNo: `FLOW${Date.now()}${Math.floor(Math.random() * 10000).toString().padStart(4, '0')}`,
        type: 'expense',
        source: 'logistics_cost',
        logisticsId: batchNo,
        amount: Number(cost),
        balanceAfter,
        description: `批次${batchNo}运往${destSchool}物流支出`,
        operator: data.operator || 'admin',
        createTime: now
      }
    })
  }

  // 更新每条捐赠状态并关联flowId
  for (const d of donations) {
    await db.collection('donations').doc(d._id).update({
      data: { status: 'shipped', flowId: flowRes._id, updateTime: now }
    })
    // 通知捐赠者
    await db.collection('messages').add({
      data: {
        _openid: d.donorOpenid,
        type: 'donation',
        title: '物资运输进度',
        content: `您捐赠的${d.itemTypeText}已发出，正在运往${destSchool}，物流单号${trackingNo}。`,
        refId: d._id,
        isRead: false,
        createTime: now
      }
    })
  }

  return ok({ batchNo, count: donations.length, totalWeight }, '批次发运成功')
}

/**
 * 管理员确认物资到达帮扶地区（shipped → arrived）
 * data: { donationIds: [] }
 */
async function confirmArrived(data) {
  const { donationIds } = data
  if (!donationIds || !donationIds.length) return fail('请选择捐赠记录')
  const now = new Date()
  for (const id of donationIds) {
    const r = await db.collection('donations').doc(id).get()
    const d = r.data
    if (!d || d.status !== 'shipped') continue
    await db.collection('donations').doc(id).update({
      data: { status: 'arrived', updateTime: now }
    })
    // 物资流转表增加到达节点
    if (d.flowId) {
      await db.collection('material_flows').doc(d.flowId).update({
        data: {
          nodes: _.push({
            nodeType: 'arrived',
            nodeText: '物资到达帮扶地区',
            operator: data.operator || '工作人员',
            timestamp: now,
            location: d._destSchool || '帮扶地区'
          }),
          status: 'arrived'
        }
      })
    }
    // 通知捐赠者
    await db.collection('messages').add({
      data: {
        _openid: d.donorOpenid,
        type: 'donation',
        title: '物资已到达',
        content: `您捐赠的${d.itemTypeText}已到达帮扶地区，即将发放给受助人。`,
        refId: d._id,
        isRead: false,
        createTime: now
      }
    })
  }
  return ok({}, '已确认到达')
}

/**
 * 管理员确认发放给受助人（arrived → distributed），并自动颁发电子证书
 * data: { donationIds: [] }
 */
async function confirmDistributed(data) {
  const { donationIds } = data
  if (!donationIds || !donationIds.length) return fail('请选择捐赠记录')
  const now = new Date()
  const certCount = 0
  for (const id of donationIds) {
    const r = await db.collection('donations').doc(id).get()
    const d = r.data
    if (!d || d.status !== 'arrived') continue

    // 颁发电子证书
    const certNo = genCertNo()
    const certRes = await db.collection('certificates').add({
      data: {
        certNo,
        donationId: d._id,
        donorId: d.donorId,
        donorName: d.donorName,
        itemType: d.itemType,
        itemTypeText: d.itemTypeText,
        quantity: d.quantity,
        weight: d.weight,
        honorText: `感谢${d.donorName}同学为公益事业的爱心捐赠，您的${d.itemTypeText}${d.quantity}件已送达受助人手中。`,
        certImage: '',
        issueTime: now
      }
    })
    // 更新捐赠状态并关联证书
    await db.collection('donations').doc(id).update({
      data: { status: 'distributed', certId: certRes._id, updateTime: now }
    })
    // 物资流转表增加发放节点
    if (d.flowId) {
      await db.collection('material_flows').doc(d.flowId).update({
        data: {
          nodes: _.push({
            nodeType: 'distributed',
            nodeText: '物资已发放给受助人',
            operator: data.operator || '工作人员',
            timestamp: now,
            location: '帮扶地区'
          }),
          status: 'completed'
        }
      })
    }
    // 通知捐赠者：证书已颁发
    await db.collection('messages').add({
      data: {
        _openid: d.donorOpenid,
        type: 'donation',
        title: '电子证书已颁发',
        content: `您捐赠的${d.itemTypeText}已发放给受助人，电子公益证书已生成，证书编号${certNo}。`,
        refId: d._id,
        isRead: false,
        createTime: now
      }
    })
  }
  return ok({ count: donationIds.length }, '已确认发放并颁发证书')
}

/**
 * 获取电子证书详情
 * data: { certNo }
 */
async function getCertificate(data) {
  if (!data.certNo) return fail('证书编号不能为空')
  const res = await db.collection('certificates').where({ certNo: data.certNo }).get()
  if (res.data.length === 0) return fail('证书不存在')
  return ok({ certificate: res.data[0] })
}

// ========== 主入口 ==========
exports.main = async (event, context) => {
  const { action, data = {} } = event
  const openid = cloud.getWXContext().OPENID

  try {
    switch (action) {
      case 'listPoints': return await listPoints()
      case 'submitDonation': return await submitDonation(data, openid)
      case 'listMyDonations': return await listMyDonations(data, openid)
      case 'getDonationDetail': return await getDonationDetail(data, openid)
      case 'confirmReceived': return await confirmReceived(data, openid)
      case 'shipBatch': return await shipBatch(data, openid)
      case 'confirmArrived': return await confirmArrived(data)
      case 'confirmDistributed': return await confirmDistributed(data)
      case 'getCertificate': return await getCertificate(data)
      default: return fail(`未知action: ${action}`)
    }
  } catch (err) {
    console.error('[donateFn] error:', err)
    return fail(err.errMsg || err.message || '操作失败')
  }
}
