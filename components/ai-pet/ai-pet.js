/**
 * components/ai-pet/ai-pet.js
 * 全局悬浮桌宠 - 星拾
 */
const { callFn, uploadImages } = require('../../utils/cloud.js')

let msgId = 0

Component({
  properties: {},
  data: {
    petX: 0,
    petY: 0,
    panelOpen: false,
    petState: 'idle',
    showBubble: false,
    bubbleText: '',
    inputText: '',
    messages: [],
    thinking: false,
    scrollTo: '',
    sessionId: ''
  },

  lifetimes: {
    attached() {
      try {
        const sys = wx.getSystemInfoSync()
        const sw = sys.windowWidth || 375
        const sh = sys.windowHeight || 667
        const safeBottom = sys.safeArea ? (sys.screenHeight - sys.safeArea.bottom) : 0
        const petW = 60
        const petH = 80
        this.setData({
          petX: sw - petW - 16,
          petY: sh - safeBottom - petH - 100,
          sessionId: 'pet_' + Date.now() + '_' + Math.floor(Math.random() * 1000)
        })
        this._sw = sw
        this._sh = sh
        this._startBubble()
      } catch (e) {
        this.setData({ petX: 300, petY: 500, sessionId: 'pet_default' })
      }
    },
    detached() {
      if (this._bubbleTimer) clearInterval(this._bubbleTimer)
      if (this._bubbleHide) clearTimeout(this._bubbleHide)
    }
  },

  methods: {
    _moved: false,
    _startX: 0, _startY: 0,
    _origX: 0, _origY: 0,

    noop() {},

    _startBubble() {
      const tips = ['点我问问题～', '我是星拾⭐', '有问题找我哦！', '拖我可以换位置']
      let i = 0
      this._bubbleTimer = setInterval(() => {
        if (!this.data.panelOpen) {
          i = (i + 1) % tips.length
          this.setData({ showBubble: true, bubbleText: tips[i] })
          this._bubbleHide = setTimeout(() => {
            this.setData({ showBubble: false })
          }, 2500)
        }
      }, 15000)
      setTimeout(() => {
        this.setData({ showBubble: true, bubbleText: tips[0] })
        this._bubbleHide = setTimeout(() => {
          this.setData({ showBubble: false })
        }, 2500)
      }, 1500)
    },

    onTouchStart(e) {
      this._moved = false
      const t = e.touches[0]
      this._startX = t.clientX
      this._startY = t.clientY
      this._origX = this.data.petX
      this._origY = this.data.petY
    },

    onTouchMove(e) {
      const t = e.touches[0]
      const dx = t.clientX - this._startX
      const dy = t.clientY - this._startY
      if (Math.abs(dx) > 5 || Math.abs(dy) > 5) this._moved = true
      if (!this._moved) return
      let nx = this._origX + dx
      let ny = this._origY + dy
      nx = Math.max(0, Math.min(this._sw - 60, nx))
      ny = Math.max(10, Math.min(this._sh - 90, ny))
      this.setData({ petX: nx, petY: ny })
    },

    onTap() {
      if (this._moved) { this._moved = false; return }
      this.setData({ panelOpen: true, showBubble: false })
    },

    closePanel() {
      this.setData({ panelOpen: false })
    },

    onInput(e) {
      this.setData({ inputText: e.detail.value })
    },

    onSugTap(e) {
      this.setData({ inputText: e.currentTarget.dataset.text })
      this.onSend()
    },

    _scrollBottom() {
      setTimeout(() => {
        this.setData({ scrollTo: 'msg-' + msgId })
      }, 100)
    },

    async onSend() {
      const { inputText, thinking } = this.data
      if (!inputText.trim() || thinking) return
      const txt = inputText.trim()
      msgId++
      this.setData({
        messages: [...this.data.messages, { id: msgId, role: 'user', type: 'text', content: txt }],
        inputText: '',
        thinking: true,
        petState: 'thinking'
      })
      this._scrollBottom()

      try {
        const history = this.data.messages
          .filter(m => m.type === 'text').slice(-20)
          .map(m => ({ role: m.role, content: m.content }))
        const res = await callFn('agentFn', 'chat', {
          sessionId: this.data.sessionId,
          message: txt,
          messageType: 'text',
          history
        }, { showLoading: false, timeout: 60000 })
        msgId++
        this.setData({
          messages: [...this.data.messages, {
            id: msgId,
            role: 'assistant',
            type: 'text',
            content: res.content
          }],
          thinking: false,
          petState: 'happy'
        })
        this._scrollBottom()
        setTimeout(() => this.setData({ petState: 'idle' }), 1200)
      } catch (err) {
        msgId++
        this.setData({
          messages: [...this.data.messages, {
            id: msgId,
            role: 'assistant',
            type: 'text',
            content: '抱歉，星拾暂时连接不上，请稍后再试～'
          }],
          thinking: false,
          petState: 'idle'
        })
        this._scrollBottom()
      }
    },

    chooseImage() {
      wx.chooseMedia({
        count: 1,
        mediaType: ['image'],
        sourceType: ['album', 'camera'],
        sizeType: ['compressed'],
        success: (res) => {
          const path = res.tempFiles[0].tempFilePath
          wx.compressImage({
            src: path,
            quality: 80,
            compressedWidth: 800,
            success: (r) => this._sendImage(r.tempFilePath),
            fail: () => this._sendImage(path)
          })
        }
      })
    },

    async _sendImage(filePath) {
      msgId++
      this.setData({
        messages: [...this.data.messages, { id: msgId, role: 'user', type: 'image', content: filePath }],
        thinking: true,
        petState: 'thinking'
      })
      this._scrollBottom()
      try {
        const ids = await uploadImages([filePath], 'chat/')
        const res = await callFn('agentFn', 'chat', {
          sessionId: this.data.sessionId,
          message: '请识别图片中的物品并进行公益/二手估价',
          messageType: 'image',
          imageFileId: ids[0],
          history: []
        }, { showLoading: false, timeout: 60000 })
        msgId++
        this.setData({
          messages: [...this.data.messages, {
            id: msgId,
            role: 'assistant',
            type: 'text',
            content: res.content
          }],
          thinking: false,
          petState: 'happy'
        })
        this._scrollBottom()
        setTimeout(() => this.setData({ petState: 'idle' }), 1200)
      } catch (err) {
        msgId++
        this.setData({
          messages: [...this.data.messages, {
            id: msgId,
            role: 'assistant',
            type: 'text',
            content: '图片识别失败，请稍后再试～'
          }],
          thinking: false,
          petState: 'idle'
        })
        this._scrollBottom()
      }
    }
  }
})
