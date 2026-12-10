/**
 * 每轮工具策略：按问题类型决定是否强制先搜索，以及搜索/抓取预算。
 *
 * 规则保持保守：只拦“明显不该先搜”的附件题，并给所有题一个上限，
 * 避免模型在单题里无限搜索。真正的取舍仍由模型决定。
 *
 * @module @coridis/cli/policy
 */

import { extractImageUrls } from './image.ts'

export interface TurnPlan {
  /** `null` 表示明确不强制第一步工具；`web_search` 表示强制搜索。 */
  readonly firstStepTool: string | null
  readonly maxSearches: number
  readonly maxFetches: number
}

/** `auto` 按关键词判断；`always` 每轮强制先搜。 */
export type SearchPolicy = 'auto' | 'always'

/** 命中这些词时优先搜索实时信息；宁可漏判，也不要把代码类任务误判成搜索。 */
const TIME_SENSITIVE = [
  '最新',
  '今天',
  '今日',
  '现在',
  '最近',
  '今年',
  '明年',
  '实时',
  '新闻',
  '政策',
  '公告',
  '通报',
  '发布会',
  '官网',
  '分数线',
  '招生',
  '复试',
  '调剂',
  '股价',
  '天气',
  '比分',
  'latest',
  'today',
  'recent',
  'news',
]

/** 研究/事实类意图：需要查资料而不是凭记忆回答；避免“哪些/历史/记录”这类代码常用词。 */
const RESEARCH_INTENT = [
  '爬取',
  '抓取',
  '采集',
  '搜索',
  '查询',
  '搜一下',
  '查一下',
  '调研',
  '网页',
  '网站',
  '链接',
  '来源',
  '几次',
  '多少次',
  '何时',
  '哪年',
  '名单',
  '现状',
  '现任',
  '在世',
  '去世',
  '生前',
  '年龄',
  '身价',
  '生平',
  'how many',
  'alive',
  'net worth',
]

const URL_PATTERN = /https?:\/\/\S+/i
const IMAGE_LINK_PATTERN = /!\[[^\]]*\]\(/i

export function planTurn(prompt: string, imageCount = 0, policy: SearchPolicy = 'auto'): TurnPlan {
  if (policy === 'always') {
    return { firstStepTool: 'web_search', maxSearches: 4, maxFetches: 6 }
  }

  const text = prompt.toLowerCase()
  const hasAttachment = imageCount > 0 || IMAGE_LINK_PATTERN.test(prompt) || extractImageUrls(prompt).length > 0
  const needsResearch =
    TIME_SENSITIVE.some((word) => text.includes(word)) ||
    RESEARCH_INTENT.some((word) => text.includes(word))
  const hasUrl = URL_PATTERN.test(prompt)

  // 先读附件，再由模型决定要不要补搜；避免附件题把第一步浪费在搜索上。
  if (hasAttachment) {
    return { firstStepTool: null, maxSearches: 2, maxFetches: 3 }
  }
  if (needsResearch) {
    return { firstStepTool: 'web_search', maxSearches: 3, maxFetches: 5 }
  }
  if (hasUrl) {
    return { firstStepTool: null, maxSearches: 1, maxFetches: 3 }
  }
  return { firstStepTool: null, maxSearches: 3, maxFetches: 4 }
}
