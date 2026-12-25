/**
 * 项目列表：手工维护。
 * 有独立仓库的项目提供外链，其他实验保留站内锚点。
 * cover 可选；缺省时页面用同心环占位图（不引入假截图）。
 */
export interface Project {
  name: string;
  description: string;
  tags: string[];
  repo?: string;
  href?: string;
  /** 可选封面：放在 src/assets/projects/ 下，或直接写外链 */
  cover?: string;
  /** 维护状态，仅用于排序与文案 */
  status: 'active' | 'maintained' | 'archived';
  year: number;
}

export const PROJECTS: Project[] = [
  {
    name: '杯底有光',
    description: '转动一束光，在圆镜里追踪前四次反射。由 OpenAI Codex 为本站创作。',
    tags: ['TypeScript', '几何光学', '生成艺术'],
    href: '/#light',
    cover: '/optics/return-3.webp',
    status: 'active',
    year: 2026,
  },
  {
    name: 'TankBattleQt',
    description: '在随机迷宫里借墙瞄准。双人对战，或和会算反弹角的电脑交手。',
    tags: ['C++17', 'Qt', 'A*'],
    repo: 'https://github.com/hxtqy/TankBattleQt',
    status: 'active',
    year: 2026,
  },
  {
    name: 'hxtqy-site',
    description: '你正在浏览的站点。用着色器画虹膜，让视线跟着指针走。',
    tags: ['Astro', 'Tailwind', 'Three.js', 'GSAP'],
    repo: 'https://github.com/hxtqy/hxtqy-site',
    status: 'active',
    year: 2026,
  },
  {
    name: 'seed-agent',
    description: '一个把长任务拆成可检查步骤的智能体实验。',
    tags: ['Python', 'LLM', 'Tooling'],
    status: 'maintained',
    year: 2025,
  },
  {
    name: 'observatory-notes',
    description: '阅读与推导的笔记仓库：论文拆解、习题、片段。',
    tags: ['Markdown', 'LaTeX', 'Notes'],
    status: 'maintained',
    year: 2025,
  },
  {
    name: 'iris-prototype',
    description: '粒子虹膜的原型实验：凝视追踪、噪声溶解、显存预算。',
    tags: ['GLSL', 'WebGL', 'Experiment'],
    status: 'archived',
    year: 2026,
  },
];

const STATUS_ORDER: Record<Project['status'], number> = {
  active: 0,
  maintained: 1,
  archived: 2,
};

/** 维护中 → 最近提交 → 归档 */
export function sortedProjects(): Project[] {
  return [...PROJECTS].sort((a, b) => {
    const byStatus = STATUS_ORDER[a.status] - STATUS_ORDER[b.status];
    if (byStatus !== 0) return byStatus;
    return b.year - a.year;
  });
}
