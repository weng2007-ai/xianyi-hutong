/**
 * AI客服对话页逻辑
 * 对接云函数 agentFn.chat
 * 实现：RAG知识库检索 + Function Calling工具调用 + CoT思维链展示 + 多模态图片识别估价 + 语音输入
 */
const { callFn, uploadImages } = require('../../utils/cloud.js')

let msgIdCounter = 0

Page({
  data: {
    inputText: '',
    messageList: [],
    aiThinking: false,
    scrollToView: '',
    sessionId: '',
    // 录音状态
    recording: false,
    // 思维链展开状态（按消息ID控制）
    cotExpanded: {}
  },

  onLoad() {
    // 生成会话ID（多轮对话标识）
    this.setData({
      sessionId: 'session_' + Date.now()
    })
    this.recorderManager = null
  },

  onInput(e) {
    this.setData({ inputText: e.detail.value })
  },

  /**
   * 点击快捷建议
   */
  onSuggestionTap(e) {
    const text = e.currentTarget.dataset.text
    this.setData({ inputText: text })
    this.onSend()
  },

  /**
   * 发送消息
   * 对接云函数 agentFn.chat
   * 流程：构造历史上下文 → 调用AI → 解析思维链 → 渲染回复
   */
  async onSend() {
    const { inputText, aiThinking } = this.data
    if (!inputText.trim() || aiThinking) return

    const userContent = inputText
    // 添加用户消息
    const userMsg = {
      id: ++msgIdCounter,
      role: 'user',
      type: 'text',
      content: userContent
    }
    const newList = [...this.data.messageList, userMsg]
    this.setData({
      messageList: newList,
      inputText: '',
      aiThinking: true
    })
    this.scrollToBottom()

    try {
      // 构造历史上下文（最多保留10轮）
      const history = newList
        .filter(m => m.type === 'text')
        .slice(-20)
        .map(m => ({
          role: m.role,
          content: m.content
        }))

      // 调用AI智能体云函数
      const result = await callFn('agentFn', 'chat', {
        sessionId: this.data.sessionId,
        message: userContent,
        messageType: 'text',
        history
      }, { showLoading: false })

      // 渲染AI回复（含思维链、工具调用标记）
      const aiMsg = {
        id: ++msgIdCounter,
        role: 'assistant',
        type: 'text',
        content: result.content,
        cotSteps: result.cotSteps || [],
        toolCalled: result.toolCalled || [],
        ragUsed: result.ragUsed || false,
        ragSources: result.ragSources || [],
        fallback: result.fallback || false
      }

      this.setData({
        messageList: [...this.data.messageList, aiMsg],
        aiThinking: false
      })
      this.scrollToBottom()
    } catch (err) {
      console.error('AI回复失败：', err)
      this.setData({ aiThinking: false })
      // 失败时给出友好提示
      const errMsg = {
        id: ++msgIdCounter,
        role: 'assistant',
        type: 'text',
        content: '抱歉，AI助手暂时无法响应，请稍后再试。您也可以直接使用首页的各功能入口。',
        cotSteps: [],
        fallback: true
      }
      this.setData({
        messageList: [...this.data.messageList, errMsg]
      })
      this.scrollToBottom()
    }
  },

  /**
   * 选择图片（多模态：图片识别 + 估价入口）
   */
  onChooseImage() {
    wx.chooseMedia({
      count: 1,
      mediaType: ['image'],
      sourceType: ['album', 'camera'],
      success: (res) => {
        const tempFilePath = res.tempFiles[0].tempFilePath
        const imgMsg = {
          id: ++msgIdCounter,
          role: 'user',
          type: 'image',
          content: tempFilePath
        }
        this.setData({ messageList: [...this.data.messageList, imgMsg] })
        this.scrollToBottom()
        // 上传图片并调用AI多模态识别估价
        this.sendImageToAI(tempFilePath)
      }
    })
  },

  /**
   * 发送图片给AI识别估价
   * 对接云函数 agentFn.chat（messageType: 'image'）
   * 流程：1.上传图片到云存储 → 2.调用多模态AI识别物品类型+新旧+估价
   */
  async sendImageToAI(filePath) {
    this.setData({ aiThinking: true })

    try {
      // 1. 上传图片到云存储
      const fileIDs = await uploadImages([filePath], 'chat/')
      const imageFileId = fileIDs[0]

      // 2. 调用多模态AI识别估价
      const result = await callFn('agentFn', 'chat', {
        sessionId: this.data.sessionId,
        message: '请识别图片中物品的类型和新旧程度，并给出二手估价建议。',
        messageType: 'image',
        imageFileId,
        history: []
      }, { showLoading: false })

      const aiMsg = {
        id: ++msgIdCounter,
        role: 'assistant',
        type: 'text',
        content: result.content,
        cotSteps: result.cotSteps || [],
        toolCalled: result.toolCalled || [],
        ragUsed: result.ragUsed || false,
        ragSources: result.ragSources || [],
        fallback: result.fallback || false
      }

      this.setData({
        messageList: [...this.data.messageList, aiMsg],
        aiThinking: false
      })
      this.scrollToBottom()
    } catch (err) {
      console.error('图片识别失败：', err)
      this.setData({ aiThinking: false })
      const errMsg = {
        id: ++msgIdCounter,
        role: 'assistant',
        type: 'text',
        content: '图片识别失败，请稍后再试。您也可以直接描述物品信息让我帮您估价。',
        cotSteps: [],
        fallback: true
      }
      this.setData({
        messageList: [...this.data.messageList, errMsg]
      })
      this.scrollToBottom()
    }
  },

  /**
   * 语音输入（多模态）
   * 使用 wx.getRecorderManager 录音 → 上传 → 调用 agentFn.voiceToText
   */
  onVoiceInput() {
    if (this.data.recording) {
      // 停止录音
      this.recorderManager && this.recorderManager.stop()
      return
    }

    // 初始化录音管理器
    if (!this.recorderManager) {
      this.recorderManager = wx.getRecorderManager()
      this.recorderManager.onStop(async (res) => {
        this.setData({ recording: false })
        const { tempFilePath } = res
        if (!tempFilePath) return

        wx.showLoading({ title: '识别中...', mask: true })
        try {
          // 上传语音文件到云存储
          const fileIDs = await uploadImages([tempFilePath], 'voice/')
          const fileId = fileIDs[0]

          // 调用语音转文字云函数
          const result = await callFn('agentFn', 'voiceToText', { fileId }, { showLoading: false })
          wx.hideLoading()

          if (result.text) {
            // 识别成功，自动填入输入框并发送
            this.setData({ inputText: result.text })
            this.onSend()
          } else {
            wx.showToast({ title: result.note || '语音识别失败', icon: 'none' })
          }
        } catch (err) {
          wx.hideLoading()
          console.error('语音识别失败：', err)
          wx.showToast({ title: '语音识别失败', icon: 'none' })
        }
      })
      this.recorderManager.onError((err) => {
        console.error('录音错误：', err)
        this.setData({ recording: false })
        wx.showToast({ title: '录音失败', icon: 'none' })
      })
    }

    // 申请录音权限并开始录音
    wx.authorize({
      scope: 'scope.record',
      success: () => {
        this.recorderManager.start({
          duration: 60000,
          format: 'mp3',
          sampleRate: 16000,
          numberOfChannels: 1
        })
        this.setData({ recording: true })
        wx.showToast({ title: '录音中，再次点击结束', icon: 'none', duration: 1500 })
      },
      fail: () => {
        wx.showToast({ title: '请授权录音权限', icon: 'none' })
      }
    })
  },

  /**
   * 切换思维链展开/收起
   */
  onToggleCoT(e) {
    const id = e.currentTarget.dataset.id
    const cotExpanded = { ...this.data.cotExpanded }
    cotExpanded[id] = !cotExpanded[id]
    this.setData({ cotExpanded })
  },

  /**
   * 滚动到底部
   */
  scrollToBottom() {
    setTimeout(() => {
      const lastId = `msg-${msgIdCounter}`
      this.setData({ scrollToView: lastId })
    }, 100)
  }
})
