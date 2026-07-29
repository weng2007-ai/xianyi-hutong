/**
 * AI客服对话页逻辑
 * 对接云函数 agentFn.chat
 * 实现：RAG知识库检索 + Function Calling工具调用 + CoT思维链展示 + 多模态图片识别估价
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
    cotExpanded: {}
  },

  onLoad() {
    this.setData({
      sessionId: 'session_' + Date.now()
    })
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
      const history = newList
        .filter(m => m.type === 'text')
        .slice(-20)
        .map(m => ({
          role: m.role,
          content: m.content
        }))

      const result = await callFn('agentFn', 'chat', {
        sessionId: this.data.sessionId,
        message: userContent,
        messageType: 'text',
        history
      }, { showLoading: false, timeout: 60000 })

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
   * 自动压缩到合理大小，避免视觉模型因图片过大识别失败
   */
  onChooseImage() {
    wx.chooseMedia({
      count: 1,
      mediaType: ['image'],
      sourceType: ['album', 'camera'],
      sizeType: ['compressed'],
      success: (res) => {
        const tempFilePath = res.tempFiles[0].tempFilePath
        const fileSize = res.tempFiles[0].size
        // 压缩图片（限制宽度800px，质量80%），大幅减小体积
        wx.compressImage({
          src: tempFilePath,
          quality: 80,
          compressedWidth: 800,
          success: (compressRes) => {
            const compressedPath = compressRes.tempFilePath
            const imgMsg = {
              id: ++msgIdCounter,
              role: 'user',
              type: 'image',
              content: compressedPath
            }
            this.setData({ messageList: [...this.data.messageList, imgMsg] })
            this.scrollToBottom()
            this.sendImageToAI(compressedPath)
          },
          fail: () => {
            // 压缩失败用原图
            const imgMsg = {
              id: ++msgIdCounter,
              role: 'user',
              type: 'image',
              content: tempFilePath
            }
            this.setData({ messageList: [...this.data.messageList, imgMsg] })
            this.scrollToBottom()
            this.sendImageToAI(tempFilePath)
          }
        })
      }
    })
  },

  /**
   * 发送图片给AI识别估价
   * 对接云函数 agentFn.chat（messageType: 'image'）
   * 流程：1.上传图片到云存储 → 2.视觉模型识别 → 3.精确估价算法 → 4.AI生成自然语言回复
   */
  async sendImageToAI(filePath) {
    this.setData({ aiThinking: true })

    try {
      const fileIDs = await uploadImages([filePath], 'chat/')
      const imageFileId = fileIDs[0]

      const result = await callFn('agentFn', 'chat', {
        sessionId: this.data.sessionId,
        message: '请识别图片中物品并估价',
        messageType: 'image',
        imageFileId,
        history: []
      }, { showLoading: false, timeout: 60000 })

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
