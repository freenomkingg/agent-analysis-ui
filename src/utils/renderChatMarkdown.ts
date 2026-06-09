import MarkdownIt from 'markdown-it'
import DOMPurify from 'dompurify'

const URI_REG =
  /^(?:(?:(?:f|ht)tps?|mailto|tel|callto|sms|cid|xmpp|file):|[^a-z]|[a-z+.\-]+(?:[^a-z+.\-:]|$))/i

const md = new MarkdownIt({
  html: false,
  linkify: true,
  breaks: true,
  typographer: true
})

const defaultLinkOpen =
  md.renderer.rules.link_open ||
  ((tokens: MarkdownIt.Token[], idx: number, options: MarkdownIt.Options, env: unknown, self: MarkdownIt.Renderer) =>
    self.renderToken(tokens, idx, options))

md.renderer.rules.link_open = (tokens, idx, options, env, self) => {
  const token = tokens[idx]
  const hrefIdx = token.attrIndex('href')
  if (hrefIdx >= 0) {
    const href = token.attrs?.[hrefIdx]?.[1] ?? ''
    if (/^(https?:|file:)/i.test(href)) {
      token.attrPush(['target', '_blank'])
      token.attrPush(['rel', 'noopener noreferrer'])
    }
  }
  return defaultLinkOpen(tokens, idx, options, env, self)
}

function escapeHtml(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
}

/** 用户气泡：纯文本 + 换行，防 XSS */
export function formatUserChatHtml(content: string): string {
  return escapeHtml(content || '').replace(/\n/g, '<br />')
}

/** 助手气泡：Markdown → 安全 HTML（保留 http(s) / file / mailto 等链接） */
export function renderAssistantChatMarkdown(content: string): string {
  const raw = md.render(content || '')
  return DOMPurify.sanitize(raw, {
    ALLOWED_URI_REGEXP: URI_REG
  })
}
