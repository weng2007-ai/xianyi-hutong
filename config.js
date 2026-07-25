/**
 * 全局配置文件
 * 集中管理云环境ID、AI模型参数等关键配置，便于零基础部署时修改
 */

module.exports = {
  // ========== 云开发环境配置 ==========
  // 部署时请替换为你的云环境ID（微信开发者工具→云开发→设置→环境ID）
  // ★ 必填：下方占位符必须替换为真实环境ID，否则会报错 errCode -601034
  cloudEnvId: 'cloudbase-d6g4xafji2665cd6b', // ← 把引号内的内容改成你的真实环境ID

  // ========== 业务参数配置 ==========
  business: {
    // 手续费最低收取金额（元）
    minFee: 0.1,
    // 手续费费率（交易金额的百分比）
    feeRate: 0.01,
    // 单笔发布闲置最多上传图片数
    maxPublishImages: 9,
    // 单页列表数据条数
    pageSize: 10
  },

  // ========== AI能力配置 ==========
  ai: {
    // AI智能体云函数名（前端通过 callFn 调用）
    agentFnName: 'agentFn',
    // 大模型API地址（OpenAI兼容协议，可替换为火山引擎豆包/DeepSeek/通义千问等）
    // 火山引擎豆包：https://ark.cn-beijing.volces.com/api/v3/chat/completions
    // DeepSeek：https://api.deepseek.com/chat/completions
    modelApiUrl: 'https://ark.cn-beijing.volces.com/api/v3/chat/completions',
    // 大模型API Key（部署时填入，云函数读取，不暴露在前端）
    // 注：实际部署时应通过云函数环境变量注入，此处仅作占位
    modelApiKey: 'YOUR_MODEL_API_KEY',
    // 使用的模型ID（火山引擎豆包 doubao-pro-32k；DeepSeek: deepseek-chat）
    modelName: 'doubao-pro-32k',
    // 视觉模型ID（用于图片识别物资类型，如 doubao-vision-pro）
    visionModelName: 'doubao-vision-pro',
    // 对话上下文保留轮数
    maxContextRounds: 10,
    // 是否启用思维链展示
    enableCoT: true,
    // RAG 检索返回的最大知识条数
    ragTopK: 3
  },

  // ========== 学校信息配置 ==========
  school: {
    name: '深圳信息职业技术学院',
    // 默认自提地点
    defaultLocations: ['学生宿舍A区', '学生宿舍B区', '教学楼一楼大厅', '食堂门口']
  },

  // ========== 帮扶地区配置（地图可视化用） ==========
  helpAreas: [
    { province: '云南', city: '怒江', school: '福贡县第一中学', longitude: 98.85, latitude: 26.90 },
    { province: '贵州', city: '毕节', school: '大方县实验高级中学', longitude: 105.61, latitude: 27.15 },
    { province: '甘肃', city: '定西', school: '通渭县第一中学', longitude: 105.24, latitude: 35.21 }
  ]
}
