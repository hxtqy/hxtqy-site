/**
 * 个人档案：全部为可替换的占位内容（placeholder: true 的条目会在页面上标注）。
 * 替换本文件即可更新 About 页，不需要动模板。
 */

export interface ProfileLink {
  label: string;
  href: string;
  external?: boolean;
  /** true = 占位，需要替换 */
  placeholder?: boolean;
}

export interface TimelineItem {
  year: string;
  text: string;
  now?: boolean;
  placeholder?: boolean;
}

export const PROFILE = {
  name: 'hxtqy',
  /** 首页大标题 */
  title: '千面之眼',
  tagline: '白天推公式，夜里写代码。偶尔，写诗。',
  intro: [
    '你好，我是 hxtqy。首页那只眼睛，是我试着用代码回答的一个问题：怎样让一张网页也能回望你？',
    '我喜欢把看似不同的东西放在一起。矩阵里的注意力、迷宫中折返的光，还有防波堤上忽明忽暗的船灯，都在这里留下了一点记录。',
  ],
  lede: '写作是唯一的凝视。',
  /** 现在 */
  now: [
    { label: '在读', value: '留出位置：最近在读的书或论文。', placeholder: true },
    { label: '在写', value: '留出位置：正在推进的稿子。', placeholder: true },
    { label: '在做', value: '给这只眼睛添一些细节，也让长文在手机上更好读。', placeholder: false },
  ],
  interests: ['光学仪器与几何', '类型系统', '优化与推导', '诗歌翻译', '暗房与银盐'],
  timeline: [
    {
      year: '现在',
      text: '把工程里的小故障、读论文时的疑问和纸上的推导，慢慢整理成文章。',
      now: true,
    },
    { year: '2025', text: '留出位置：一条经历或研究方向的转变。', placeholder: true },
    { year: '2024', text: '留出位置：一条经历。', placeholder: true },
    { year: '更早', text: '留出位置：起点。', placeholder: true },
  ] satisfies TimelineItem[],
  contacts: [
    { label: 'GitHub', href: 'https://github.com/hxtqy', external: true },
    { label: 'RSS', href: '/rss.xml' },
    {
      label: 'Email',
      href: '{{EMAIL_m4x2pifd}}',
      placeholder: true,
    },
  ] satisfies ProfileLink[],
  /** 页面底部的一行说明：哪些内容还是占位 */
  hasPlaceholders: true,
} as const;

export function hasAnyPlaceholder(): boolean {
  return (
    PROFILE.now.some((item) => item.placeholder) ||
    PROFILE.timeline.some((item) => item.placeholder) ||
    PROFILE.contacts.some((item) => item.placeholder)
  );
}
